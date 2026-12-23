import type { ErrorCode } from "./constants";

interface Refusal {
  readonly status: number;
  readonly message: string;
}

const REFUSALS = {
  bad_request: { status: 400, message: "This request could not be read." },
  unauthorized: {
    status: 401,
    message:
      "This call needs a key or a token. It is missing, wrong or expired.",
  },
  origin_not_allowed: {
    status: 403,
    message: "This origin is not one the server allows.",
  },
  not_found: { status: 404, message: "There is nothing at this path." },
  function_not_found: {
    status: 404,
    message: "There is no function with this name.",
  },
  version_not_found: {
    status: 404,
    message: "This function has no such version, or it is no longer kept.",
  },
  value_not_found: {
    status: 404,
    message: "This function has no value with this name.",
  },
  run_not_found: { status: 404, message: "There is no run with this id." },
  not_deployed: {
    status: 409,
    message: "This function has values but no code yet. Deploy it first.",
  },
  no_fetch_handler: {
    status: 404,
    message: "This function runs on a schedule only and answers no calls.",
  },
  no_scheduled_handler: {
    status: 422,
    message: "The code exports no scheduled handler.",
  },
  body_too_large: { status: 413, message: "The request body is too large." },
  unprocessable: {
    status: 422,
    message: "A value in this request is missing or not one it takes.",
  },
  code_invalid: { status: 422, message: "The code did not start." },
  cron_invalid: {
    status: 422,
    message: "The cron expression or the time zone could not be read.",
  },
  user_tokens_off: {
    status: 422,
    message:
      "User tokens are off. Set FUNCTIONS_JWT_SECRET or FUNCTIONS_JWKS_URL first.",
  },
  limit_reached: {
    status: 409,
    message: "This server holds as many of these as it may. Remove one first.",
  },
  too_many_calls: {
    status: 429,
    message: "This function is answering as many calls as it may at once.",
  },
  function_stopped: {
    status: 502,
    message: "The function's process ended before it answered.",
  },
  function_timeout: {
    status: 504,
    message: "The function did not answer in time.",
  },
  server_busy: {
    status: 503,
    message: "Every function process is in use. Try again shortly.",
  },
  unavailable: {
    status: 503,
    message: "The server cannot answer right now. Try again shortly.",
  },
  internal: { status: 500, message: "Something went wrong on the server." },
} as const satisfies Record<ErrorCode, Refusal>;

export interface RefusalDetails {
  /** A JSON Pointer (RFC 6901) to the field at fault. */
  readonly pointer?: string;
  /** What the runtime said about the code, for the administrator who sent it. */
  readonly reason?: string;
}

export class AppError extends Error {
  readonly status: number;
  readonly pointer: string | undefined;
  readonly reason: string | undefined;

  constructor(
    readonly code: ErrorCode,
    details: RefusalDetails = {},
  ) {
    super(REFUSALS[code].message);
    this.name = "AppError";
    this.status = REFUSALS[code].status;
    this.pointer = details.pointer;
    this.reason = details.reason;
  }
}

const NO_PLACE: ReadonlySet<ErrorCode> = new Set([
  "too_many_calls",
  "server_busy",
]);

/** The server is full: nothing of the function ran. */
export const isNoPlace = (error: unknown): error is AppError =>
  error instanceof AppError && NO_PLACE.has(error.code);
