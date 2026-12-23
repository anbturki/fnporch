import type { Run, RunLine } from "../../../client/src/types";
import type { LogLine } from "../application/function-runtime";
import type { LineLevel, Outcome, Trigger } from "../constants";
import type { Sql } from "./database";

export interface EndedRun {
  readonly id: string;
  readonly functionId: string;
  readonly version: number;
  readonly trigger: Trigger;
  readonly method: string | null;
  readonly path: string | null;
  readonly status: number | null;
  readonly outcome: Outcome;
  readonly startedAt: Date;
  readonly durationMs: number;
}

/** A function deleted meanwhile keeps nothing, and does not refuse the others. */
export async function insertRuns(
  sql: Sql,
  runs: readonly EndedRun[],
): Promise<void> {
  await sql.rows(
    `insert into functions.runs
       (id, function_id, version, trigger, method, path, status, outcome, started_at, duration_ms)
     select r.id, f.id, r.version, r.trigger, r.method, r.path, r.status, r.outcome, r."startedAt", r."durationMs"
     from jsonb_to_recordset($1::jsonb) as r(id uuid, "functionId" uuid, version int, trigger text,
       method text, path text, status int, outcome text, "startedAt" timestamptz, "durationMs" int)
     join functions.functions f on f.id = r."functionId"
     for key share of f`,
    [JSON.stringify(runs)],
  );
}

export interface RunLines {
  readonly runId: string;
  readonly isFailed: boolean;
  readonly lines: readonly LogLine[];
}

export async function insertLines(
  sql: Sql,
  reports: readonly RunLines[],
): Promise<void> {
  const rows = reports.flatMap(({ runId, lines }) =>
    lines.map((line, position) => ({ runId, position, ...line })),
  );
  if (rows.length) {
    await sql.rows(
      `insert into functions.run_lines (run_id, position, at, level, text)
       select "runId", position, at, level, text
       from jsonb_to_recordset($1::jsonb) as r("runId" uuid, position int, at timestamptz, level text, text text)
       on conflict do nothing`,
      [JSON.stringify(rows)],
    );
  }
  const failed = reports.filter(({ isFailed }) => isFailed);
  if (failed.length) {
    await sql.rows(
      `update functions.runs set outcome = 'error' where id = any($1::uuid[]) and outcome = 'ok'`,
      [failed.map(({ runId }) => runId)],
    );
  }
}

/** `false` when another server already started this run. */
export async function startRun(
  sql: Sql,
  run: {
    id: string;
    functionId: string;
    version: number;
    trigger: Trigger;
    scheduledFor: Date | null;
  },
): Promise<boolean> {
  const rows = await sql.rows(
    `insert into functions.runs (id, function_id, version, trigger, outcome, scheduled_for, started_at)
     values ($1, $2, $3, $4, 'running', $5, now())
     on conflict (function_id, scheduled_for) do nothing returning id`,
    [run.id, run.functionId, run.version, run.trigger, run.scheduledFor],
  );
  return rows.length > 0;
}

/** For a run that had to wait: it starts now, with the version deployed now. `null` when that has no scheduled handler, or the function is gone. */
export async function restartRun(
  sql: Sql,
  id: string,
): Promise<{ id: string; revision: string; version: number } | null> {
  const [row] = await sql.rows<{
    id: string;
    revision: string;
    version: number;
  }>(
    `update functions.runs r set version = f.version, started_at = now()
     from functions.functions f
     join functions.versions v on v.function_id = f.id and v.version = f.version
     where r.id = $1 and r.outcome = 'running' and f.id = r.function_id and v.has_scheduled
     returning f.id, f.revision, f.version`,
    [id],
  );
  return row ?? null;
}

export async function endRun(
  sql: Sql,
  id: string,
  outcome: Outcome,
): Promise<void> {
  await sql.rows(
    `update functions.runs set outcome = $2,
       duration_ms = (extract(epoch from clock_timestamp() - started_at) * 1000)::int
     where id = $1 and outcome = 'running'`,
    [id, outcome],
  );
}

export async function markLostRuns(
  sql: Sql,
  olderThanSeconds: number,
): Promise<void> {
  await sql.rows(
    `update functions.runs set outcome = 'lost'
     where outcome = 'running' and started_at < now() - make_interval(secs => $1)`,
    [olderThanSeconds],
  );
}

export async function deleteOldRuns(sql: Sql, days: number): Promise<void> {
  await sql.rows(
    "delete from functions.runs where started_at < now() - make_interval(days => $1)",
    [days],
  );
  await sql.rows(
    "delete from functions.run_lines where at < now() - make_interval(days => $1)",
    [days],
  );
}

/** Lines that came after their function was deleted. The window is past the longest run, and short enough for each minute. */
export const deleteLostLines = (sql: Sql) =>
  sql.rows(
    `delete from functions.run_lines l
     where l.at > now() - interval '2 hours' and l.at < now() - interval '30 minutes'
       and not exists (select 1 from functions.runs r where r.id = l.run_id)`,
  );

export const deleteLinesOf = (sql: Sql, name: string) =>
  sql.rows(
    `delete from functions.run_lines l using functions.runs r, functions.functions f
     where l.run_id = r.id and r.function_id = f.id and f.name = $1`,
    [name],
  );

interface RawRun {
  id: string;
  function: string;
  version: number;
  trigger: Trigger;
  method: string | null;
  path: string | null;
  status: number | null;
  outcome: Outcome;
  scheduled_for: Date | null;
  started_at: Date;
  duration_ms: number | null;
}

const SELECT = `select r.id, f.name as function, r.version, r.trigger, r.method, r.path, r.status,
    r.outcome, r.scheduled_for, r.started_at, r.duration_ms
  from functions.runs r join functions.functions f on f.id = r.function_id`;

function runOf(raw: RawRun): Run {
  return {
    id: raw.id,
    function: raw.function,
    version: raw.version,
    trigger: raw.trigger,
    method: raw.method,
    path: raw.path,
    status: raw.status,
    outcome: raw.outcome,
    scheduledFor: raw.scheduled_for?.toISOString() ?? null,
    startedAt: raw.started_at.toISOString(),
    durationMs: raw.duration_ms,
  };
}

export interface RunFilter {
  readonly function: string | null;
  readonly outcome: Outcome | null;
  readonly before: string | null;
  readonly limit: number;
}

/** Newest first: ids are version 7 UUIDs, which sort by time. */
export async function listRuns(sql: Sql, filter: RunFilter): Promise<Run[]> {
  const rows = await sql.rows<RawRun>(
    `${SELECT} where ($1::text is null or f.name = $1::text)
       and ($2::text is null or r.outcome = $2::text)
       and ($3::uuid is null or r.id < $3::uuid)
     order by r.id desc limit $4`,
    [filter.function, filter.outcome, filter.before, filter.limit],
  );
  return rows.map(runOf);
}

export async function getRun(sql: Sql, id: string): Promise<Run | null> {
  const [row] = await sql.rows<RawRun>(`${SELECT} where r.id = $1`, [id]);
  return row === undefined ? null : runOf(row);
}

export async function linesOf(sql: Sql, id: string): Promise<RunLine[]> {
  const rows = await sql.rows<{ at: Date; level: LineLevel; text: string }>(
    "select at, level, text from functions.run_lines where run_id = $1 order by position",
    [id],
  );
  return rows.map(({ at, level, text }) => ({
    at: at.toISOString(),
    level,
    text,
  }));
}
