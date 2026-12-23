import { ACCESSES, OUTCOMES, SCHEMA, TRIGGERS } from "../constants";
import type { Database, Sql } from "./database";

const oneOf = (values: readonly string[]) =>
  `in (${values.map((value) => `'${value}'`).join(", ")})`;

/** Forward only: a change is a new step, never an edit of one a database has run. */
const STEPS: readonly (readonly string[])[] = [
  [
    `create table ${SCHEMA}.functions (
      id uuid primary key,
      name text not null unique,
      access text not null check (access ${oneOf(ACCESSES)}),
      revision uuid not null,
      version int,
      cron text,
      time_zone text,
      next_at timestamptz,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      check ((cron is null) = (next_at is null) and (cron is null) = (time_zone is null))
    )`,
    `create index functions_next on ${SCHEMA}.functions (next_at) where next_at is not null`,
    `create table ${SCHEMA}.versions (
      function_id uuid not null references ${SCHEMA}.functions on delete cascade,
      version int not null check (version > 0),
      code text not null,
      sha256 text not null,
      bytes int not null,
      has_fetch boolean not null,
      has_scheduled boolean not null,
      compatibility_date text not null,
      created_at timestamptz not null default now(),
      primary key (function_id, version)
    )`,
    `create table ${SCHEMA}.function_values (
      function_id uuid not null references ${SCHEMA}.functions on delete cascade,
      name text not null,
      plain text,
      sealed bytea,
      updated_at timestamptz not null default now(),
      primary key (function_id, name),
      check ((plain is null) <> (sealed is null))
    )`,
    `create table ${SCHEMA}.runs (
      id uuid primary key,
      function_id uuid not null references ${SCHEMA}.functions on delete cascade,
      version int not null,
      trigger text not null check (trigger ${oneOf(TRIGGERS)}),
      method text,
      path text,
      status int,
      outcome text not null check (outcome ${oneOf(OUTCOMES)}),
      scheduled_for timestamptz,
      started_at timestamptz not null,
      duration_ms int,
      unique (function_id, scheduled_for)
    )`,
    `create index runs_function on ${SCHEMA}.runs (function_id, id)`,
    `create index runs_started on ${SCHEMA}.runs (started_at)`,
    `create table ${SCHEMA}.run_lines (
      run_id uuid not null,
      position int not null,
      at timestamptz not null,
      level text not null,
      text text not null,
      primary key (run_id, position)
    )`,
    `create index run_lines_at on ${SCHEMA}.run_lines (at)`,
  ],
];

async function ownSchema(sql: Sql): Promise<void> {
  const [found] = await sql.rows<{ mine: boolean }>(
    `select bool_and(owner = (select oid from pg_roles where rolname = current_user)) as mine
     from (
       select nspowner as owner from pg_namespace where nspname = $1
       union all
       select c.relowner from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1
     ) owners having count(*) > 0`,
    [SCHEMA],
  );
  if (found === undefined) {
    await sql.rows(`create schema ${SCHEMA}`);
    return;
  }
  if (!found.mine) {
    throw new Error(
      `the schema "${SCHEMA}" was not made by this login, or holds something that was not. Whoever made it could change the code this server runs. Give the server a database of its own, or drop that schema if nothing in it is needed`,
    );
  }
}

/** Safe to run at every start, and from several servers at once. */
export function setUp(database: Database): Promise<void> {
  return database.transaction(async (sql) => {
    await sql.rows("select pg_advisory_xact_lock(hashtext($1))", [
      `${SCHEMA}.set-up`,
    ]);
    await ownSchema(sql);
    await sql.rows(
      `create table if not exists ${SCHEMA}.steps (step int primary key, ran_at timestamptz not null default now())`,
    );
    const [last] = await sql.rows<{ step: number }>(
      `select coalesce(max(step), 0) as step from ${SCHEMA}.steps`,
    );
    const done = last?.step ?? 0;
    if (done > STEPS.length) {
      throw new Error("the database was set up by a newer version");
    }
    for (const [index, statements] of STEPS.entries()) {
      const step = index + 1;
      if (step <= done) continue;
      for (const statement of statements) await sql.rows(statement);
      await sql.rows(`insert into ${SCHEMA}.steps (step) values ($1)`, [step]);
    }
  });
}
