export * from "../../client/src/closed-sets";

export const SCHEMA = "functions";
export const ENV_PREFIX = "FUNCTIONS_";
export const DEFAULT_PORT = 3991;

export const KEY_BYTES = 32;
export const KEY_MIN_LENGTH = 32;

/** Moves with the pinned workerd, and is kept with each version so an upgrade changes no deployed function. */
export const COMPATIBILITY_DATE = "2026-12-01";

export const CODE_MAX_BYTES = 5 * 1_048_576;
export const VALUE_MAX_BYTES = 16_384;
/** JSON may write one byte as six. */
export const ADMIN_BODY_MAX_BYTES = 2 * CODE_MAX_BYTES;

export const LIMITS = {
  functions: 500,
  valuesPerFunction: 100,
  versionsKept: 10,
  linesPerRun: 1_000,
  lineBytes: 8_192,
  queuedRuns: 10_000,
} as const;
export const PAGE_SIZE = { default: 50, max: 200 } as const;

export const FUNCTION_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const VALUE_NAME = /^(?!__)[A-Za-z_][A-Za-z0-9_]{0,127}$/;

export const CALL_PATH = "/f/";
/** Only this server sets headers with this prefix: a caller's own are dropped. */
export const HEADER_PREFIX = "x-fnporch-";
export const RUN_ID_HEADER = `${HEADER_PREFIX}run-id`;
export const USER_HEADER = `${HEADER_PREFIX}user`;

export const LOG_LEVELS = [
  "trace",
  "debug",
  "info",
  "warn",
  "error",
  "fatal",
  "silent",
] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
