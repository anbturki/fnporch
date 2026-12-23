import type { Sql } from "./database";

export interface StoredValue {
  readonly name: string;
  readonly plain: string | null;
  readonly sealed: Buffer | null;
}

export const listValues = (sql: Sql, functionId: string) =>
  sql.rows<StoredValue>(
    `select name, plain, sealed from functions.function_values where function_id = $1 order by name`,
    [functionId],
  );

export async function putValue(
  sql: Sql,
  functionId: string,
  value: StoredValue,
): Promise<void> {
  await sql.rows(
    `insert into functions.function_values (function_id, name, plain, sealed) values ($1, $2, $3, $4)
     on conflict (function_id, name) do update
       set plain = excluded.plain, sealed = excluded.sealed, updated_at = now()`,
    [functionId, value.name, value.plain, value.sealed],
  );
}

export async function deleteValue(
  sql: Sql,
  functionId: string,
  name: string,
): Promise<boolean> {
  const rows = await sql.rows(
    `delete from functions.function_values where function_id = $1 and name = $2 returning name`,
    [functionId, name],
  );
  return rows.length > 0;
}

/** Any one sealed value, to check the encryption key against. */
export async function anySealed(sql: Sql) {
  const [row] = await sql.rows<{
    function_id: string;
    name: string;
    sealed: Buffer;
  }>(
    `select function_id, name, sealed from functions.function_values where sealed is not null limit 1`,
  );
  return row ?? null;
}
