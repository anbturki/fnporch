import type { Sql } from "./database";

export interface DueFunction {
  readonly id: string;
  readonly name: string;
  readonly revision: string;
  readonly version: number;
  readonly cron: string;
  readonly timeZone: string;
  readonly dueAt: Date;
}

/** Due functions no other server holds, each held until the transaction ends. */
export async function holdDue(sql: Sql, limit: number): Promise<DueFunction[]> {
  const rows = await sql.rows<{
    id: string;
    name: string;
    revision: string;
    version: number;
    cron: string;
    time_zone: string;
    next_at: Date;
  }>(
    `select id, name, revision, version, cron, time_zone, next_at from functions.functions
     where next_at <= now() and version is not null
     order by next_at limit $1 for no key update skip locked`,
    [limit],
  );
  return rows.map(({ time_zone, next_at, ...row }) => ({
    ...row,
    timeZone: time_zone,
    dueAt: next_at,
  }));
}

export async function setNext(sql: Sql, id: string, nextAt: Date) {
  await sql.rows("update functions.functions set next_at = $2 where id = $1", [
    id,
    nextAt,
  ]);
}
