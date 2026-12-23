import { Pool, type PoolClient, type QueryResultRow } from "pg";

/**
 * Every transaction starts here, set-up included. Naming the search path in
 * the same message as `begin` leaves no statement that could reach a function
 * or operator another login planted in `public`.
 */
const BEGIN =
  "begin; set local search_path to pg_catalog, pg_temp; set local statement_timeout to '30s'";

export interface Sql {
  rows<Row extends QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<Row[]>;
}

export interface Database {
  transaction<Result>(work: (sql: Sql) => Promise<Result>): Promise<Result>;
  close(): Promise<void>;
}

export interface DatabaseSettings {
  readonly url: string;
  readonly poolSize: number;
  onError(error: Error): void;
}

function sqlOf(client: PoolClient): Sql {
  return {
    async rows<Row extends QueryResultRow>(
      text: string,
      values: readonly unknown[] = [],
    ) {
      const result = await client.query<Row>(text, [...values]);
      return result.rows;
    },
  };
}

export function createDatabase(settings: DatabaseSettings): Database {
  const pool = new Pool({
    connectionString: settings.url,
    max: settings.poolSize,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    application_name: "functions",
  });
  pool.on("error", settings.onError);
  // The pool stops listening while a client is in use, and an unheard error ends the process.
  pool.on("connect", (client) => client.on("error", settings.onError));

  return {
    async transaction(work) {
      const client = await pool.connect();
      let broken: Error | undefined;
      try {
        await client.query(BEGIN);
        const result = await work(sqlOf(client));
        await client.query("commit");
        return result;
      } catch (error) {
        await client.query("rollback").catch((failed: Error) => {
          broken = failed;
        });
        throw error;
      } finally {
        client.release(broken);
      }
    },
    close: () => pool.end(),
  };
}
