import { ERROR_CODES, type ErrorCode } from "./closed-sets.js";

export interface ProblemDetails {
  readonly status: number;
  /** `null` when the answer did not come from the server, but from a proxy for example. */
  readonly code: ErrorCode | null;
  /** What the runtime said about code that did not start. */
  readonly reason: string | null;
  readonly requestId: string | null;
}

/** A refusal. `code` is stable; the message is for people and may change. */
export class FnporchError extends Error {
  override readonly name = "FnporchError";
  readonly status: number;
  readonly code: ErrorCode | null;
  readonly reason: string | null;
  readonly requestId: string | null;

  constructor(message: string, details: ProblemDetails) {
    super(message);
    this.status = details.status;
    this.code = details.code;
    this.reason = details.reason;
    this.requestId = details.requestId;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const textOf = (value: unknown) => (typeof value === "string" ? value : null);

export async function errorOf(response: Response): Promise<FnporchError> {
  const body: unknown = await response.json().catch(() => null);
  const problem = isRecord(body) ? body : {};
  const message =
    textOf(problem.detail) ?? `The server answered ${response.status}.`;
  return new FnporchError(message, {
    status: response.status,
    code: ERROR_CODES.find((known) => known === problem.code) ?? null,
    reason: textOf(problem.reason),
    requestId: response.headers.get("x-request-id"),
  });
}
