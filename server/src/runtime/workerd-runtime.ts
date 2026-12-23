import type {
  FunctionCode,
  FunctionRuntime,
  FunctionTarget,
  Handlers,
  RunReport,
  ScheduledTick,
} from "../application/function-runtime";
import { RUN_ID_HEADER } from "../constants";
import { AppError, isNoPlace } from "../errors";
import { meteredBody } from "../streams/metered-body";
import { SOCKET } from "./workerd-config";
import {
  startWorkerd,
  type WorkerdProcess,
  type WorkerdSettings,
} from "./workerd-process";

const WATCH_INTERVAL_MS = 1_000;
/** For what a function still does after its last answer, once a newer revision took over. */
const RETIRED_IDLE_MS = 10_000;
const INSPECT_TIMEOUT_MS = 5_000;

export interface WorkerdRuntimeSettings extends WorkerdSettings {
  readonly timeoutMs: number;
  readonly idleMs: number;
  readonly maxProcesses: number;
  readonly maxCallsPerFunction: number;
  readonly maxAnswerBytes: number;
  onReport(report: RunReport): void;
}

interface Slot {
  readonly id: string;
  readonly revision: string;
  readonly process: Promise<WorkerdProcess>;
  calls: number;
  lastUsedAt: number;
  /** Until then its process cannot be stopped, so it keeps its place. */
  isStarted: boolean;
  isRetired: boolean;
  isWatched: boolean;
}

async function handlersOf(process: WorkerdProcess): Promise<Handlers> {
  const signal = AbortSignal.timeout(INSPECT_TIMEOUT_MS);
  const request = new Request("http://inspect/");
  const response = await process.send(SOCKET.inspect, request, signal);
  if (!response.ok) throw new Error("the code did not load");
  return (await response.json()) as Handlers;
}

/** Waits no longer than the signal lets it. */
function unlessAborted<Result>(
  work: Promise<Result>,
  signal: AbortSignal,
): Promise<Result> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    signal.addEventListener("abort", abort, { once: true });
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

/** Does one piece of work after the other. */
function createTurns() {
  let last: Promise<unknown> = Promise.resolve();
  return <Result>(work: () => Promise<Result>): Promise<Result> => {
    const own = last.then(work);
    last = own.catch(() => undefined);
    return own;
  };
}

/** Why a deployed function did not start is for its log, never for whoever called it. */
const failedStart = (runId: string, reason: string): RunReport => ({
  runId,
  isFailed: true,
  lines: [{ at: new Date(), level: "exception", text: reason }],
});

export function createWorkerdRuntime(
  settings: WorkerdRuntimeSettings,
): FunctionRuntime {
  const slots = new Set<Slot>();
  /** One reads its function again at a time, not all of them for the same free place. */
  const waitingRuns = createTurns();
  let isClosed = false;
  let change = Promise.withResolvers<void>();

  /** Wakes the scheduled runs that wait for a place. */
  function changed(): void {
    change.resolve();
    change = Promise.withResolvers();
  }

  function drop(slot: Slot): void {
    slots.delete(slot);
    changed();
    slot.process.then(
      (process) => process.stop(),
      () => undefined,
    );
  }

  function oldestIdle(): Slot | undefined {
    const idle = [...slots]
      .filter(({ calls, isStarted }) => isStarted && calls === 0)
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
    return idle[0];
  }

  function makeRoom(): void {
    if (slots.size < settings.maxProcesses) return;
    const oldest = oldestIdle();
    if (oldest === undefined) throw new AppError("server_busy");
    drop(oldest);
  }

  function open(target: FunctionTarget): Slot {
    makeRoom();
    const slot: Slot = {
      id: target.id,
      revision: target.revision,
      process: target
        .load()
        .then((code) => startWorkerd(code, settings, settings.onReport)),
      calls: 0,
      lastUsedAt: performance.now(),
      isStarted: false,
      isRetired: false,
      isWatched: false,
    };
    slots.add(slot);
    slot.process
      .then(({ ended }) => {
        slot.isStarted = true;
        changed();
        return ended;
      })
      .catch(() => undefined)
      .then(() => {
        slots.delete(slot);
        changed();
      });
    return slot;
  }

  const slotsOf = (id: string) => [...slots].filter((slot) => slot.id === id);

  const isAtItsLimit = (own: readonly Slot[]) =>
    own.reduce((total, { calls }) => total + calls, 0) >=
    settings.maxCallsPerFunction;

  /** Counts the call before anything is awaited, so no two calls take the same place. */
  function take(target: FunctionTarget): Slot {
    if (isClosed) throw new AppError("server_busy");
    const own = slotsOf(target.id);
    if (isAtItsLimit(own)) throw new AppError("too_many_calls");
    let slot = own.find(({ revision }) => revision === target.revision);
    if (slot === undefined) {
      slot = open(target);
      for (const older of own) older.isRetired = true;
    }
    slot.calls += 1;
    return slot;
  }

  /** A newer revision than the known one may be running: revisions sort by time. */
  function mayHavePlace({ id, revision }: FunctionTarget): boolean {
    const own = slotsOf(id);
    if (isAtItsLimit(own)) return false;
    const isRunning = own.some((slot) => slot.revision >= revision);
    const hasRoom = slots.size < settings.maxProcesses;
    return isRunning || hasRoom || oldestIdle() !== undefined;
  }

  /** What was deployed or deleted during the wait counts: the function is read again before it takes a place. */
  async function takeWhenFree(
    first: FunctionTarget,
    { giveUp, refreshed }: ScheduledTick,
  ): Promise<Slot> {
    let target = first;
    let refusal = new AppError("server_busy");
    const attempt = (): Slot | null => {
      try {
        return take(target);
      } catch (error) {
        if (!isNoPlace(error)) throw error;
        refusal = error;
        return null;
      }
    };
    const attemptAgain = async (): Promise<Slot | null> => {
      if (giveUp.aborted || !mayHavePlace(target)) return null;
      target = await refreshed();
      return giveUp.aborted ? null : attempt();
    };
    let slot = giveUp.aborted ? null : attempt();
    while (slot === null) {
      if (giveUp.aborted) throw refusal;
      const nextChange = change.promise;
      if (mayHavePlace(target)) slot = await waitingRuns(attemptAgain);
      if (slot === null) {
        await unlessAborted(nextChange, giveUp).catch(() => undefined);
      }
    }
    return slot;
  }

  function release(slot: Slot): void {
    slot.calls -= 1;
    slot.lastUsedAt = performance.now();
    changed();
  }

  /** One probe at a time, from before a function got stuck until the time a call may take has passed. */
  async function watch(slot: Slot): Promise<void> {
    if (slot.isWatched) return;
    slot.isWatched = true;
    try {
      const process = await slot.process;
      await process.requireAnswer(settings.timeoutMs);
    } catch {
      // It never started: the call that opened it was told, and `open` drops it.
    } finally {
      slot.isWatched = false;
    }
  }

  function sweep(): void {
    const now = performance.now();
    for (const slot of slots) {
      const idleMs = slot.isRetired
        ? Math.min(RETIRED_IDLE_MS, settings.idleMs)
        : settings.idleMs;
      const isIdle =
        slot.isStarted && slot.calls === 0 && now - slot.lastUsedAt > idleMs;
      if (isIdle) drop(slot);
      else void watch(slot);
    }
  }
  const timer = setInterval(sweep, WATCH_INTERVAL_MS);

  async function sent(
    slot: Slot,
    socket: typeof SOCKET.call | typeof SOCKET.schedule,
    { request, signal }: { request: Request; signal: AbortSignal },
  ): Promise<Response> {
    const fail = (error: unknown): never => {
      release(slot);
      const runId = request.headers.get(RUN_ID_HEADER);
      if (error instanceof AppError && error.reason && runId !== null) {
        settings.onReport(failedStart(runId, error.reason));
        throw new AppError("function_stopped");
      }
      if (error instanceof AppError || signal.aborted) throw error;
      throw new AppError("function_stopped");
    };
    try {
      const process = await unlessAborted(slot.process, signal);
      const response = await process.send(socket, request, signal);
      if (response.body === null) {
        release(slot);
        return response;
      }
      const body = meteredBody(response.body, {
        maxBytes: settings.maxAnswerBytes,
        signal,
        onEnd: () => release(slot),
      });
      return new Response(body, response);
    } catch (error) {
      return fail(error);
    }
  }

  async function inspected(code: FunctionCode): Promise<Handlers> {
    const process = await startWorkerd(code, settings, () => undefined);
    try {
      return await handlersOf(process);
    } catch {
      throw new AppError("code_invalid");
    } finally {
      await process.stop();
    }
  }
  const inspections = createTurns();

  return {
    /** One at a time: these processes come on top of the ones that answer calls. */
    inspect: (code) => inspections(() => inspected(code)),

    call: async (target, call) => sent(take(target), SOCKET.call, call),

    async tick(target, tick) {
      const { runId, cron, scheduledTime } = tick;
      const request = new Request("http://schedule/", {
        method: "POST",
        headers: { [RUN_ID_HEADER]: runId },
        body: JSON.stringify({ cron, scheduledTime: scheduledTime.getTime() }),
      });
      const slot = await takeWhenFree(target, tick);
      const signal = AbortSignal.timeout(settings.timeoutMs);
      const answer = sent(slot, SOCKET.schedule, { request, signal });
      const response = await answer.catch((error: unknown) => {
        throw signal.aborted ? new AppError("function_timeout") : error;
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error("the scheduled handler failed");
    },

    retire(id) {
      for (const slot of slots) if (slot.id === id) slot.isRetired = true;
    },

    async close() {
      isClosed = true;
      clearInterval(timer);
      const running = [...slots];
      slots.clear();
      const stopped = running.map(async ({ process }) =>
        (await process).stop(),
      );
      await Promise.allSettled(stopped);
    },
  };
}
