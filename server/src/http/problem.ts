import { STATUS_CODES } from "node:http";
import { AppError } from "../errors";
import type { Logger } from "../logger";

/** Postgres stopped or refused for now: shutdown, too many connections, deadlock, a statement or lock timeout. */
const PASSING_SQLSTATES = /^(08|53|57|40|55P03)/;
const PASSING_SOCKET_ERRORS: ReadonlySet<string> = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "ETIMEDOUT",
]);

function codeOf(error: unknown): string {
  if (!(error instanceof Error) || !("code" in error)) return "";
  return String(error.code);
}

/** A driver's message may quote a value, so only its name, code and frames are logged. */
export function failureOf(error: unknown) {
  if (!(error instanceof Error)) return { type: typeof error };
  const lines = (error.stack ?? "").split("\n").map((line) => line.trim());
  return {
    type: error.name,
    code: codeOf(error),
    frames: lines.filter((line) => line.startsWith("at ")).slice(0, 5),
  };
}

function refusalOf(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const code = codeOf(error);
  const isPassing =
    PASSING_SQLSTATES.test(code) || PASSING_SOCKET_ERRORS.has(code);
  return new AppError(isPassing ? "unavailable" : "internal");
}

/** RFC 9457. `code` is the stable name a program reads. */
export function problemResponse(logger: Logger, error: unknown): Response {
  const refusal = refusalOf(error);
  if (refusal !== error) logger.error(failureOf(error), "request failed");
  const headers = new Headers({ "content-type": "application/problem+json" });
  if (refusal.status === 401) headers.set("www-authenticate", "Bearer");
  const body = {
    type: "about:blank",
    title: STATUS_CODES[refusal.status],
    status: refusal.status,
    detail: refusal.message,
    code: refusal.code,
    pointer: refusal.pointer,
    reason: refusal.reason,
  };
  return new Response(JSON.stringify(body), {
    status: refusal.status,
    headers,
  });
}
