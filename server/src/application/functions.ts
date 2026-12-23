import type {
  Deployment,
  FunctionDetail,
  NewSchedule,
  NewValue,
} from "../../../client/src/types";
import { ACCESS, type Access, COMPATIBILITY_DATE, LIMITS } from "../constants";
import { AppError } from "../errors";
import type { Database, Sql } from "../store/database";
import {
  countFunctions,
  deleteFunction,
  deleteOldVersions,
  detailOf,
  type FunctionChange,
  type FunctionRow,
  findFunction,
  getVersion,
  insertFunction,
  insertVersion,
  listFunctions,
  lockFunction,
  updateFunction,
} from "../store/functions";
import { deleteLinesOf } from "../store/runs";
import { deleteValue, listValues, putValue } from "../store/values";
import { plannedSchedule } from "./cron";
import type { FunctionRuntime, Handlers } from "./function-runtime";
import type { Vault } from "./vault";

export interface FunctionsDeps {
  readonly database: Database;
  readonly runtime: FunctionRuntime;
  readonly vault: Vault;
  readonly hasUserTokens: boolean;
}

const newRevision = () => Bun.randomUUIDv7();

function unchanged(row: FunctionRow): FunctionChange {
  const { access, version, cron, timeZone, nextAt } = row;
  return { access, version, cron, timeZone, nextAt, revision: newRevision() };
}

const UNSCHEDULED = { cron: null, timeZone: null, nextAt: null } as const;

function scheduleChange(schedule: NewSchedule | null | undefined) {
  if (schedule === undefined) return {};
  return schedule === null ? UNSCHEDULED : plannedSchedule(schedule);
}

function requireHandlers(handlers: Handlers, change: FunctionChange): void {
  if (change.cron !== null && !handlers.scheduled) {
    throw new AppError("no_scheduled_handler", { pointer: "#/code" });
  }
}

export function createFunctions(deps: FunctionsDeps) {
  const { database, runtime, vault } = deps;

  function requireAccess(access: Access | undefined): void {
    if (access === ACCESS.user && !deps.hasUserTokens) {
      throw new AppError("user_tokens_off", { pointer: "#/access" });
    }
  }

  async function locked(sql: Sql, name: string): Promise<FunctionRow> {
    const row = await lockFunction(sql, name);
    if (row === null) throw new AppError("function_not_found");
    return row;
  }

  /** The row a deployment or a first value makes when there is none. */
  async function lockedOrNew(sql: Sql, name: string): Promise<FunctionRow> {
    const found = await lockFunction(sql, name);
    if (found !== null) return found;
    if ((await countFunctions(sql)) >= LIMITS.functions) {
      throw new AppError("limit_reached");
    }
    const id = Bun.randomUUIDv7();
    await insertFunction(sql, {
      id,
      name,
      access: ACCESS.key,
      revision: newRevision(),
    });
    return locked(sql, name);
  }

  async function detail(sql: Sql, name: string): Promise<FunctionDetail> {
    const found = await detailOf(sql, name);
    if (found === null) throw new AppError("function_not_found");
    return found;
  }

  async function valuesOf(sql: Sql, name: string) {
    const row = await findFunction(sql, name);
    if (row === null) return [];
    const stored = await listValues(sql, row.id);
    return stored.map((value) => vault.valueOf(row.id, value));
  }

  return {
    list: () => database.transaction(listFunctions),

    get: (name: string) => database.transaction((sql) => detail(sql, name)),

    async deploy(name: string, input: Deployment): Promise<FunctionDetail> {
      requireAccess(input.access);
      const schedule = scheduleChange(input.schedule);
      const values = await database.transaction((sql) => valuesOf(sql, name));
      const handlers = await runtime.inspect({
        code: input.code,
        compatibilityDate: COMPATIBILITY_DATE,
        values,
      });
      if (!handlers.fetch && !handlers.scheduled) {
        throw new AppError("code_invalid", {
          reason:
            "The default export has neither a fetch nor a scheduled handler.",
        });
      }
      return database.transaction(async (sql) => {
        const row = await lockedOrNew(sql, name);
        const version = await insertVersion(sql, {
          functionId: row.id,
          code: input.code,
          sha256: new Bun.CryptoHasher("sha256")
            .update(input.code)
            .digest("hex"),
          bytes: Buffer.byteLength(input.code),
          handlers,
          compatibilityDate: COMPATIBILITY_DATE,
        });
        const change = {
          ...unchanged(row),
          ...schedule,
          access: input.access ?? row.access,
          version,
        };
        requireHandlers(handlers, change);
        await updateFunction(sql, row.id, change);
        await deleteOldVersions(sql, row.id, LIMITS.versionsKept);
        return detail(sql, name);
      });
    },

    change(
      name: string,
      input: Pick<Deployment, "access" | "schedule">,
    ): Promise<FunctionDetail> {
      requireAccess(input.access);
      const schedule = scheduleChange(input.schedule);
      return database.transaction(async (sql) => {
        const row = await locked(sql, name);
        const change = {
          ...unchanged(row),
          ...schedule,
          access: input.access ?? row.access,
          revision: row.revision,
        };
        if (change.cron !== null && row.handlers === null) {
          throw new AppError("not_deployed");
        }
        if (row.handlers !== null) requireHandlers(row.handlers, change);
        await updateFunction(sql, row.id, change);
        return detail(sql, name);
      });
    },

    rollBack(name: string, version: number): Promise<FunctionDetail> {
      return database.transaction(async (sql) => {
        const row = await locked(sql, name);
        const target = await getVersion(sql, row.id, version);
        if (target === null) throw new AppError("version_not_found");
        const change = { ...unchanged(row), version };
        requireHandlers(target.handlers, change);
        await updateFunction(sql, row.id, change);
        return detail(sql, name);
      });
    },

    async delete(name: string): Promise<void> {
      const id = await database.transaction(async (sql) => {
        await deleteLinesOf(sql, name);
        return deleteFunction(sql, name);
      });
      if (id === null) throw new AppError("function_not_found");
      runtime.retire(id);
    },

    setValue(
      place: { function: string; name: string },
      { value, isSecret = true }: NewValue,
    ): Promise<void> {
      return database.transaction(async (sql) => {
        const row = await lockedOrNew(sql, place.function);
        const { name } = place;
        const existing = await listValues(sql, row.id);
        const isNew = !existing.some((stored) => stored.name === name);
        if (isNew && existing.length >= LIMITS.valuesPerFunction) {
          throw new AppError("limit_reached");
        }
        await putValue(sql, row.id, {
          name,
          plain: isSecret ? null : value,
          sealed: isSecret ? vault.seal(row.id, name, value) : null,
        });
        await updateFunction(sql, row.id, unchanged(row));
      });
    },

    deleteValue(place: { function: string; name: string }): Promise<void> {
      return database.transaction(async (sql) => {
        const row = await locked(sql, place.function);
        const isDeleted = await deleteValue(sql, row.id, place.name);
        if (!isDeleted) throw new AppError("value_not_found");
        await updateFunction(sql, row.id, unchanged(row));
      });
    },
  };
}

export type Functions = ReturnType<typeof createFunctions>;
