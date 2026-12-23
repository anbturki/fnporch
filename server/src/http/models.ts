import { z } from "zod";
import {
  ACCESSES,
  CODE_MAX_BYTES,
  FUNCTION_NAME,
  OUTCOMES,
  PAGE_SIZE,
  VALUE_MAX_BYTES,
  VALUE_NAME,
} from "../constants";
import { AppError } from "../errors";

const functionName = z.string().regex(FUNCTION_NAME);

/** Postgres and an environment value both end at a null character. A lone surrogate would not come back as it was sent. */
const text = (maxBytes: number) =>
  z
    .string()
    .refine(
      (value) =>
        Buffer.byteLength(value) <= maxBytes &&
        !value.includes("\0") &&
        value.isWellFormed(),
    );

const access = z.enum(ACCESSES).optional();
const schedule = z
  .strictObject({
    cron: z.string().min(1).max(200),
    timeZone: z.string().min(1).max(64).optional(),
  })
  .nullable()
  .optional();

export const models = {
  functionName,
  valueName: z.string().regex(VALUE_NAME),
  deployment: z.strictObject({
    code: text(CODE_MAX_BYTES).min(1),
    access,
    schedule,
  }),
  change: z.strictObject({ access, schedule }),
  rollback: z.strictObject({ version: z.int().min(1).max(2_147_483_647) }),
  value: z.strictObject({
    value: text(VALUE_MAX_BYTES),
    isSecret: z.boolean().optional(),
  }),
  runQuery: z.object({
    function: functionName.nullable(),
    outcome: z.enum(OUTCOMES).nullable(),
    before: z.uuid().nullable(),
    limit: z.coerce.number().int().min(1).max(PAGE_SIZE.max),
  }),
  runId: z.uuid(),
};

export function parsed<Schema extends z.ZodType>(
  schema: Schema,
  input: unknown,
): z.infer<Schema> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const path = result.error.issues[0]?.path.join("/") ?? "";
  throw new AppError("unprocessable", { pointer: `#/${path}` });
}

const JSON_TYPE = /^application\/json\s*(;|$)/i;

/** Only JSON: a plain form on another site cannot send that type without asking first. */
export async function bodyOf<Schema extends z.ZodType>(
  request: Request,
  schema: Schema,
): Promise<z.infer<Schema>> {
  if (!JSON_TYPE.test(request.headers.get("content-type") ?? "")) {
    throw new AppError("bad_request");
  }
  const json: unknown = await request.json().catch(() => {
    throw new AppError("bad_request");
  });
  return parsed(schema, json);
}
