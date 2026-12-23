import type { Page, Run, RunDetail } from "../../../client/src/types";
import { AppError } from "../errors";
import type { Database } from "../store/database";
import { getRun, linesOf, listRuns, type RunFilter } from "../store/runs";

export function createRuns(database: Database) {
  return {
    list({ limit, ...filter }: RunFilter): Promise<Page<Run>> {
      return database.transaction(async (sql) => {
        const found = await listRuns(sql, { ...filter, limit: limit + 1 });
        const data = found.slice(0, limit);
        const isMore = found.length > limit;
        return { data, nextCursor: isMore ? (data.at(-1)?.id ?? null) : null };
      });
    },

    get(id: string): Promise<RunDetail> {
      return database.transaction(async (sql) => {
        const run = await getRun(sql, id);
        if (run === null) throw new AppError("run_not_found");
        return { ...run, lines: await linesOf(sql, id) };
      });
    },
  };
}

export type Runs = ReturnType<typeof createRuns>;
