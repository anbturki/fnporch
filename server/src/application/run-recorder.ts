import { LIMITS } from "../constants";
import type { Database } from "../store/database";
import { type EndedRun, insertLines, insertRuns } from "../store/runs";
import type { RunReport } from "./function-runtime";

const FLUSH_INTERVAL_MS = 250;
const BATCH_SIZE = 200;

export interface RecorderDeps {
  readonly database: Database;
  onError(error: unknown): void;
  /** Runs or reports left out because Postgres could not keep up. */
  onDropped(count: number): void;
}

/** Writes runs behind the answers, in groups: a call never waits for its own record. */
export function createRunRecorder(deps: RecorderDeps) {
  const runs: EndedRun[] = [];
  const reports: RunReport[] = [];
  let dropped = 0;
  let isFlushing = false;

  function keep<Item>(queue: Item[], item: Item): void {
    if (queue.length >= LIMITS.queuedRuns) dropped += 1;
    else queue.push(item);
  }

  /** Runs before their lines: a report changes the outcome of a run that is already there. */
  async function flush(): Promise<void> {
    if (isFlushing) return;
    isFlushing = true;
    try {
      while (runs.length || reports.length) {
        const someReports = reports.splice(0, BATCH_SIZE);
        const someRuns = runs.splice(0, LIMITS.queuedRuns);
        await deps.database.transaction(async (sql) => {
          if (someRuns.length) await insertRuns(sql, someRuns);
          if (someReports.length) await insertLines(sql, someReports);
        });
      }
    } catch (error) {
      deps.onError(error);
    } finally {
      isFlushing = false;
    }
    if (dropped > 0) deps.onDropped(dropped);
    dropped = 0;
  }
  const timer = setInterval(flush, FLUSH_INTERVAL_MS);

  return {
    ended: (run: EndedRun) => keep(runs, run),
    reported(report: RunReport): void {
      const lines = report.lines.slice(0, LIMITS.linesPerRun);
      keep(reports, { ...report, lines });
    },
    async close(): Promise<void> {
      clearInterval(timer);
      await flush();
    },
  };
}

export type RunRecorder = ReturnType<typeof createRunRecorder>;
