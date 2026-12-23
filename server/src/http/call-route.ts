import type { Calls } from "../application/calls";
import {
  ACCESS,
  type Access,
  CALL_PATH,
  FUNCTION_NAME,
  HEADER_PREFIX,
  RUN_ID_HEADER,
  USER_HEADER,
} from "../constants";
import { AppError } from "../errors";
import type { Logger } from "../logger";
import type { Database } from "../store/database";
import { findFunction } from "../store/functions";
import type { Authentication, Caller } from "./authenticate";
import type { Cors } from "./cors";
import { problemResponse } from "./problem";

/** The connection a call came on, which closes when nothing passes for a while. */
export interface Connection {
  /** An admitted call may be silent up to its own deadline. */
  hold(): void;
  release(): void;
}

export interface CallRouteDeps {
  readonly database: Database;
  readonly calls: Calls;
  readonly authentication: Authentication;
  readonly cors: Cors;
  readonly logger: Logger;
  readonly requestMaxBytes: number;
}

const BODILESS_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD"]);
/** They belong to one connection (RFC 9110 section 7.6.1), and this server makes its own. */
const CONNECTION_HEADERS = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
] as const;

interface Place {
  readonly name: string;
  readonly rest: string;
}

/** The path is cut as it was written: decoding it here could turn it into another one. */
function placeOf(url: URL): Place {
  const path = url.pathname.slice(CALL_PATH.length);
  const slash = path.indexOf("/");
  const name = slash === -1 ? path : path.slice(0, slash);
  if (!FUNCTION_NAME.test(name)) throw new AppError("function_not_found");
  return { name, rest: slash === -1 ? "/" : path.slice(slash) };
}

function functionHeadersOf(request: Request, runId: string, caller: Caller) {
  const headers = new Headers(request.headers);
  for (const name of [...headers.keys()]) {
    if (name.startsWith(HEADER_PREFIX)) headers.delete(name);
  }
  for (const name of CONNECTION_HEADERS) headers.delete(name);
  if (caller.carriesServerKey) headers.delete("authorization");
  headers.set(RUN_ID_HEADER, runId);
  if (caller.userId !== null) headers.set(USER_HEADER, caller.userId);
  return headers;
}

/** The body is counted as it passes: its length header is only a claim. */
function boundedBody(
  request: Request,
  maxBytes: number,
  onTooLarge: () => void,
) {
  if (request.body === null || BODILESS_METHODS.has(request.method))
    return null;
  const claimed = Number(request.headers.get("content-length") ?? 0);
  if (claimed > maxBytes) throw new AppError("body_too_large");
  let total = 0;
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      total += chunk.byteLength;
      if (total <= maxBytes) {
        controller.enqueue(chunk);
        return;
      }
      onTooLarge();
      controller.error(new AppError("body_too_large"));
    },
  });
  return request.body.pipeThrough(counter);
}

export function createCallRoute(deps: CallRouteDeps) {
  async function answer(
    request: Request,
    runId: string,
    connection: Connection,
    learn: (access: Access) => void,
  ): Promise<Response> {
    const url = new URL(request.url);
    const { name, rest } = placeOf(url);
    const row = await deps.database.transaction((sql) =>
      findFunction(sql, name),
    );
    if (row === null) throw new AppError("function_not_found");
    learn(row.access);
    const isOurs = row.access !== ACCESS.public;
    if (isOurs && deps.cors.isPreflight(request)) {
      return deps.cors.preflight(request);
    }
    const caller = await deps.authentication.callerOf(request, row.access);
    const target = new URL(url);
    target.pathname = rest;
    let isTooLarge = false;
    const forwarded = new Request(target.href, {
      method: request.method,
      headers: functionHeadersOf(request, runId, caller),
      body: boundedBody(request, deps.requestMaxBytes, () => {
        isTooLarge = true;
      }),
    });
    connection.hold();
    try {
      return await deps.calls.call({
        row,
        runId,
        request: forwarded,
        callerSignal: request.signal,
        onEnd: connection.release,
      });
    } catch (error) {
      connection.release();
      throw isTooLarge ? new AppError("body_too_large") : error;
    }
  }

  return async (
    request: Request,
    connection: Connection,
  ): Promise<Response> => {
    const startedAt = performance.now();
    const runId = Bun.randomUUIDv7();
    const log = deps.logger.child({ requestId: runId });
    let access: Access | null = null;
    let response: Response;
    try {
      response = await answer(request, runId, connection, (found) => {
        access = found;
      });
    } catch (error) {
      response = problemResponse(log, error);
    }
    const headers = new Headers(response.headers);
    for (const name of CONNECTION_HEADERS) headers.delete(name);
    if (access !== null && access !== ACCESS.public) {
      deps.cors.allow(request, headers);
    }
    headers.set("x-request-id", runId);
    const { status, statusText } = response;
    const durationMs = Math.round(performance.now() - startedAt);
    log.info({ method: request.method, status, durationMs }, "called");
    return new Response(response.body, { status, statusText, headers });
  };
}
