import { OUTCOME, type Outcome, TRIGGER, type Trigger } from "../constants";
import { AppError, isNoPlace } from "../errors";
import type { Database, Sql } from "../store/database";
import { findFunction } from "../store/functions";
import { endRun, restartRun, startRun } from "../store/runs";
import { type DueFunction, holdDue, setNext } from "../store/schedules";
import { nextTimeOf } from "./cron";
import type { FunctionRuntime } from "./function-runtime";
import type { TargetOf } from "./target";

const MS_PER_SECOND = 1_000;
const TICK_MS = 1_000;
const BATCH_SIZE = 20;
/** Time zone rules change with the runtime: a schedule it cannot read now is tried again later. */
const UNREADABLE_RETRY_MS = 3_600_000;

export interface SchedulesDeps {
  readonly database: Database;
  readonly runtime: FunctionRuntime;
  readonly targetOf: TargetOf;
  /** How long a run may wait for a free process. */
  readonly waitMs: number;
  /** A run ended before anything of its function ran. */
  onNotStarted(runId: string, reason: string): void;
  onError(error: unknown): void;
}

interface Started {
  readonly runId: string;
  readonly row: { id: string; revision: string; version: number };
  readonly cron: string | null;
  readonly scheduledTime: Date;
}

function failureOutcome(error: unknown): Outcome {
  if (!(error instanceof AppError)) return OUTCOME.error;
  const isLate = error.code === "function_timeout";
  return isLate ? OUTCOME.timeout : OUTCOME.stopped;
}

const isNotStarted = (error: unknown): error is AppError =>
  isNoPlace(error) ||
  (error instanceof AppError && error.code === "no_scheduled_handler");

function nextOf({ cron, timeZone }: DueFunction): Date | null {
  try {
    return nextTimeOf(cron, timeZone, new Date());
  } catch {
    return null;
  }
}

export function createSchedules(deps: SchedulesDeps) {
  const { database, runtime } = deps;
  const running = new Set<Promise<void>>();
  const closing = new AbortController();

  function reasonOf({ code }: AppError): string {
    if (code === "no_scheduled_handler") {
      return "This run did not start: while it waited for a free process, its function was changed and has no scheduled handler now.";
    }
    if (closing.signal.aborted) {
      return "This run did not start: the server was stopped while it waited for a free process.";
    }
    const full =
      code === "too_many_calls"
        ? "its function was answering as many calls as it may"
        : "every function process was in use";
    return `This run did not start: ${full} for ${deps.waitMs / MS_PER_SECOND} seconds.`;
  }

  /**
   * The time is moved on and the run is written in one transaction, before
   * anything runs: a crash can lose a run, and never repeats one.
   */
  async function claim(sql: Sql, due: DueFunction): Promise<Started | null> {
    const next = nextOf(due);
    if (next === null) {
      deps.onError(new Error("a stored schedule could not be read"));
      await setNext(sql, due.id, new Date(Date.now() + UNREADABLE_RETRY_MS));
      return null;
    }
    await setNext(sql, due.id, next);
    const runId = Bun.randomUUIDv7();
    const isOurs = await startRun(sql, {
      id: runId,
      functionId: due.id,
      version: due.version,
      trigger: TRIGGER.schedule,
      scheduledFor: due.dueAt,
    });
    if (!isOurs) return null;
    return { runId, row: due, cron: due.cron, scheduledTime: due.dueAt };
  }

  async function perform(started: Started): Promise<void> {
    const giveUp = AbortSignal.any([
      closing.signal,
      AbortSignal.timeout(deps.waitMs),
    ]);
    let outcome: Outcome = OUTCOME.ok;
    try {
      const { runId, cron, scheduledTime } = started;
      const refreshed = async () => {
        const row = await database.transaction((sql) => restartRun(sql, runId));
        if (row === null) throw new AppError("no_scheduled_handler");
        return deps.targetOf(row);
      };
      const tick = { runId, cron, scheduledTime, giveUp, refreshed };
      await runtime.tick(deps.targetOf(started.row), tick);
    } catch (error) {
      outcome = failureOutcome(error);
      if (isNotStarted(error)) {
        deps.onNotStarted(started.runId, reasonOf(error));
      }
    }
    await database.transaction((sql) => endRun(sql, started.runId, outcome));
  }

  function begin(started: Started): void {
    const run = perform(started)
      .catch(deps.onError)
      .finally(() => running.delete(run));
    running.add(run);
  }

  async function runDue(): Promise<void> {
    const claimed = await database.transaction(async (sql) => {
      const due = await holdDue(sql, BATCH_SIZE);
      const all: (Started | null)[] = [];
      for (const one of due) all.push(await claim(sql, one));
      return all;
    });
    for (const started of claimed) if (started !== null) begin(started);
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let claiming = Promise.resolve();
  async function loop(): Promise<void> {
    claiming = runDue().catch(deps.onError);
    await claiming;
    if (!closing.signal.aborted) timer = setTimeout(loop, TICK_MS);
  }

  return {
    start: () => void loop(),

    /** Runs the scheduled handler now. */
    async runNow(name: string): Promise<string> {
      const runId = Bun.randomUUIDv7();
      const started = await database.transaction(async (sql) => {
        const row = await findFunction(sql, name);
        if (row === null) throw new AppError("function_not_found");
        const { id, revision, version, cron, handlers } = row;
        if (version === null) throw new AppError("not_deployed");
        if (!handlers?.scheduled) throw new AppError("no_scheduled_handler");
        const trigger: Trigger = TRIGGER.manual;
        await startRun(sql, {
          id: runId,
          functionId: id,
          version,
          trigger,
          scheduledFor: null,
        });
        const scheduledTime = new Date();
        return { runId, row: { id, revision, version }, cron, scheduledTime };
      });
      begin(started);
      return runId;
    },

    async close(): Promise<void> {
      closing.abort();
      clearTimeout(timer);
      await claiming;
      await Promise.allSettled(running);
    },
  };
}

export type Schedules = ReturnType<typeof createSchedules>;
