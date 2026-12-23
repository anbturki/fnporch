import { AppError } from "../errors";
import type { Database } from "../store/database";
import { getVersion } from "../store/functions";
import { listValues } from "../store/values";
import type { FunctionTarget } from "./function-runtime";
import type { Vault } from "./vault";

export type TargetOf = (row: {
  id: string;
  revision: string;
  version: number;
}) => FunctionTarget;

/** Reads the code and opens the secrets only when a process has to be started. */
export function createTargets(database: Database, vault: Vault): TargetOf {
  return ({ id, revision, version }) => ({
    id,
    revision,
    load: () =>
      database.transaction(async (sql) => {
        const stored = await getVersion(sql, id, version);
        if (stored === null) throw new AppError("function_not_found");
        const values = await listValues(sql, id);
        return {
          code: stored.code,
          compatibilityDate: stored.compatibilityDate,
          values: values.map((value) => vault.valueOf(id, value)),
        };
      }),
  });
}
