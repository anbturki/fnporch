import { open, seal } from "../sealing/cipher";
import type { Database } from "../store/database";
import { anySealed, type StoredValue } from "../store/values";
import type { FunctionValue } from "./function-runtime";

const VALUE = "value";

/** A sealed value opens only for the function and the name it was given to. */
export function createVault(key: Buffer) {
  const boundTo = (functionId: string, name: string) => [
    VALUE,
    functionId,
    name,
  ];
  return {
    seal: (functionId: string, name: string, value: string): Buffer =>
      seal(key, Buffer.from(value), boundTo(functionId, name)),

    valueOf(functionId: string, stored: StoredValue): FunctionValue {
      const { name, plain, sealed } = stored;
      if (sealed === null) return { name, value: plain ?? "", isSecret: false };
      const value = open(key, sealed, boundTo(functionId, name));
      return { name, value: value.toString("utf8"), isSecret: true };
    },

    /** Refuses a wrong key before a function is started with no secrets, or a new one is sealed with it. */
    requireRightKey(database: Database): Promise<void> {
      return database.transaction(async (sql) => {
        const found = await anySealed(sql);
        if (found === null) return;
        try {
          open(key, found.sealed, boundTo(found.function_id, found.name));
        } catch {
          throw new Error(
            "FUNCTIONS_ENCRYPTION_KEY is not the key the stored secrets were sealed with",
          );
        }
      });
    },
  };
}

export type Vault = ReturnType<typeof createVault>;
