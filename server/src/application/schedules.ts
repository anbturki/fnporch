import { OUTCOME, type Outcome, TRIGGER, type Trigger } from "../constants";
import { AppError } from "../errors";
import type { Database, Sql } from "../store/database";
import { findFunction } from "../store/functions";
import { endRun, startRun } from "../store/runs";
import { type DueFunction, holdDue, setNext } from "../store/schedules";
import { nextTimeOf } from "./cron";
import type { FunctionRuntime } from "./function-runtime";
import type { TargetOf } from "./target";

const TICK_MS = 1_000;
const BATCH_SIZE = 20;
/** Time zone rules change with the runtime: a schedule it cannot read now is tried again later. */
const UNREADABLE_RETRY_MS = 3_600_000;

export interface SchedulesDeps {
  readonly database: Database;
  readonly runtime: FunctionRuntime;
  readonly targetOf: TargetOf;
  readonly timeoutMs: number;
  onError(error: unknown): void;
}

interface Started {
  readonly runId: string;
  readonly row: { id: string; revision: string; version: number };
  readonly cron: string | null;
  readonly scheduledTime: Date;
}

function failureOutcome(error: unknown, isLate: boolean): Outcome {
  if (isLate) return OUTCOME.timeout;
  return error instanceof AppError ? OUTCOME.stopped : OUTCOME.error;
}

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
    const signal = AbortSignal.timeout(deps.timeoutMs);
    let outcome: Outcome = OUTCOME.ok;
    try {
      const { runId, cron, scheduledTime } = started;
      const tick = { runId, cron, scheduledTime, signal };
      await runtime.tick(deps.targetOf(started.row), tick);
    } catch (error) {
      outcome = failureOutcome(error, signal.aborted);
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

  let isClosed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function loop(): Promise<void> {
    await runDue().catch(deps.onError);
    if (!isClosed) timer = setTimeout(loop, TICK_MS);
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
      isClosed = true;
      clearTimeout(timer);
      await Promise.allSettled(running);
    },
  };
}

export type Schedules = ReturnType<typeof createSchedules>;
