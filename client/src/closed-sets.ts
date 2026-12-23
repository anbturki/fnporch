/** Who may call a function. */
export const ACCESSES = ["key", "user", "public"] as const;
export type Access = (typeof ACCESSES)[number];
export const ACCESS = {
  key: "key",
  user: "user",
  public: "public",
} as const satisfies Record<Access, Access>;

/** What started a run. */
export const TRIGGERS = ["http", "schedule", "manual"] as const;
export type Trigger = (typeof TRIGGERS)[number];
export const TRIGGER = {
  http: "http",
  schedule: "schedule",
  manual: "manual",
} as const satisfies Record<Trigger, Trigger>;

/** `stopped`: its process did not start or ended first. `lost`: the server went away during it. */
export const OUTCOMES = [
  "running",
  "ok",
  "error",
  "timeout",
  "stopped",
  "canceled",
  "lost",
] as const;
export type Outcome = (typeof OUTCOMES)[number];
export const OUTCOME = {
  running: "running",
  ok: "ok",
  error: "error",
  timeout: "timeout",
  stopped: "stopped",
  canceled: "canceled",
  lost: "lost",
} as const satisfies Record<Outcome, Outcome>;

export const LINE_LEVELS = [
  "debug",
  "info",
  "log",
  "warn",
  "error",
  "exception",
] as const;
export type LineLevel = (typeof LINE_LEVELS)[number];

export const ERROR_CODES = [
  "bad_request",
  "unauthorized",
  "origin_not_allowed",
  "not_found",
  "function_not_found",
  "version_not_found",
  "value_not_found",
  "run_not_found",
  "not_deployed",
  "no_fetch_handler",
  "no_scheduled_handler",
  "body_too_large",
  "unprocessable",
  "code_invalid",
  "cron_invalid",
  "user_tokens_off",
  "limit_reached",
  "too_many_calls",
  "function_stopped",
  "function_timeout",
  "server_busy",
  "unavailable",
  "internal",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
