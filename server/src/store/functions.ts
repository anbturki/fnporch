import type {
  FunctionDetail,
  FunctionSummary,
  Version,
} from "../../../client/src/types";
import type { Handlers } from "../application/function-runtime";
import type { Access } from "../constants";
import type { Sql } from "./database";

export interface FunctionRow {
  readonly id: string;
  readonly name: string;
  readonly access: Access;
  readonly revision: string;
  readonly version: number | null;
  readonly cron: string | null;
  readonly timeZone: string | null;
  readonly nextAt: Date | null;
  readonly handlers: Handlers | null;
}

interface RawFunction {
  id: string;
  name: string;
  access: Access;
  revision: string;
  version: number | null;
  cron: string | null;
  time_zone: string | null;
  next_at: Date | null;
  created_at: Date;
  updated_at: Date;
  has_fetch: boolean | null;
  has_scheduled: boolean | null;
}

const SELECT = `select f.id, f.name, f.access, f.revision, f.version, f.cron, f.time_zone, f.next_at,
    f.created_at, f.updated_at, v.has_fetch, v.has_scheduled
  from functions.functions f
  left join functions.versions v on v.function_id = f.id and v.version = f.version`;

function rowOf(raw: RawFunction): FunctionRow {
  return {
    id: raw.id,
    name: raw.name,
    access: raw.access,
    revision: raw.revision,
    version: raw.version,
    cron: raw.cron,
    timeZone: raw.time_zone,
    nextAt: raw.next_at,
    handlers:
      raw.has_fetch === null || raw.has_scheduled === null
        ? null
        : { fetch: raw.has_fetch, scheduled: raw.has_scheduled },
  };
}

function summaryOf(raw: RawFunction): FunctionSummary {
  const schedule =
    raw.cron === null || raw.time_zone === null || raw.next_at === null
      ? null
      : {
          cron: raw.cron,
          timeZone: raw.time_zone,
          nextAt: raw.next_at.toISOString(),
        };
  return {
    name: raw.name,
    access: raw.access,
    version: raw.version,
    schedule,
    createdAt: raw.created_at.toISOString(),
    updatedAt: raw.updated_at.toISOString(),
  };
}

export async function findFunction(
  sql: Sql,
  name: string,
): Promise<FunctionRow | null> {
  const [raw] = await sql.rows<RawFunction>(`${SELECT} where f.name = $1`, [
    name,
  ]);
  return raw === undefined ? null : rowOf(raw);
}

/** Holds the function until the transaction ends, so two changes follow each other. */
export async function lockFunction(
  sql: Sql,
  name: string,
): Promise<FunctionRow | null> {
  const [raw] = await sql.rows<RawFunction>(
    `${SELECT} where f.name = $1 for no key update of f`,
    [name],
  );
  return raw === undefined ? null : rowOf(raw);
}

/** Every name in order: a server holds at most a few hundred. */
export async function listFunctions(sql: Sql): Promise<FunctionSummary[]> {
  const rows = await sql.rows<RawFunction>(`${SELECT} order by f.name`);
  return rows.map(summaryOf);
}

export async function detailOf(
  sql: Sql,
  name: string,
): Promise<FunctionDetail | null> {
  const [raw] = await sql.rows<RawFunction>(`${SELECT} where f.name = $1`, [
    name,
  ]);
  if (raw === undefined) return null;
  const versions = await sql.rows<{
    version: number;
    sha256: string;
    bytes: number;
    created_at: Date;
  }>(
    `select version, sha256, bytes, created_at from functions.versions
     where function_id = $1 order by version desc`,
    [raw.id],
  );
  const values = await sql.rows<{ name: string; plain: string | null }>(
    `select name, plain from functions.function_values where function_id = $1 order by name`,
    [raw.id],
  );
  return {
    ...summaryOf(raw),
    versions: versions.map(
      ({ created_at, ...version }): Version => ({
        ...version,
        createdAt: created_at.toISOString(),
      }),
    ),
    values: values.map((value) => ({
      name: value.name,
      isSecret: value.plain === null,
      value: value.plain,
    })),
  };
}

export async function countFunctions(sql: Sql): Promise<number> {
  const [row] = await sql.rows<{ count: number }>(
    "select count(*)::int as count from functions.functions",
  );
  return row?.count ?? 0;
}

export async function insertFunction(
  sql: Sql,
  input: { id: string; name: string; access: Access; revision: string },
): Promise<void> {
  await sql.rows(
    `insert into functions.functions (id, name, access, revision) values ($1, $2, $3, $4)
     on conflict (name) do nothing`,
    [input.id, input.name, input.access, input.revision],
  );
}

export interface FunctionChange {
  readonly access: Access;
  readonly version: number | null;
  readonly revision: string;
  readonly cron: string | null;
  readonly timeZone: string | null;
  readonly nextAt: Date | null;
}

export async function updateFunction(
  sql: Sql,
  id: string,
  change: FunctionChange,
): Promise<void> {
  await sql.rows(
    `update functions.functions set access = $2, version = $3, revision = $4, cron = $5,
       time_zone = $6, next_at = $7, updated_at = now() where id = $1`,
    [
      id,
      change.access,
      change.version,
      change.revision,
      change.cron,
      change.timeZone,
      change.nextAt,
    ],
  );
}

export async function deleteFunction(
  sql: Sql,
  name: string,
): Promise<string | null> {
  const [row] = await sql.rows<{ id: string }>(
    `delete from functions.functions where name = $1 returning id`,
    [name],
  );
  return row?.id ?? null;
}

export interface NewVersion {
  readonly functionId: string;
  readonly code: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly handlers: Handlers;
  readonly compatibilityDate: string;
}

export async function insertVersion(
  sql: Sql,
  input: NewVersion,
): Promise<number> {
  const [row] = await sql.rows<{ version: number }>(
    `insert into functions.versions
       (function_id, version, code, sha256, bytes, has_fetch, has_scheduled, compatibility_date)
     select $1, coalesce(max(version), 0) + 1, $2, $3, $4, $5, $6, $7
     from functions.versions where function_id = $1
     returning version`,
    [
      input.functionId,
      input.code,
      input.sha256,
      input.bytes,
      input.handlers.fetch,
      input.handlers.scheduled,
      input.compatibilityDate,
    ],
  );
  if (row === undefined) throw new Error("no version was written");
  return row.version;
}

export async function deleteOldVersions(
  sql: Sql,
  functionId: string,
  keep: number,
): Promise<void> {
  await sql.rows(
    `delete from functions.versions v using functions.functions f
     where f.id = $1 and v.function_id = f.id and v.version <> f.version
       and v.version <= (select max(version) from functions.versions where function_id = $1) - $2`,
    [functionId, keep],
  );
}

export interface StoredVersion {
  readonly code: string;
  readonly handlers: Handlers;
  readonly compatibilityDate: string;
}

export async function getVersion(
  sql: Sql,
  functionId: string,
  version: number,
): Promise<StoredVersion | null> {
  const [row] = await sql.rows<{
    code: string;
    has_fetch: boolean;
    has_scheduled: boolean;
    compatibility_date: string;
  }>(
    `select code, has_fetch, has_scheduled, compatibility_date from functions.versions
     where function_id = $1 and version = $2`,
    [functionId, version],
  );
  if (row === undefined) return null;
  return {
    code: row.code,
    handlers: { fetch: row.has_fetch, scheduled: row.has_scheduled },
    compatibilityDate: row.compatibility_date,
  };
}
