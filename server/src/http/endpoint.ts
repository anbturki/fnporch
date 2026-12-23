import type { Logger } from "../logger";
import { problemResponse } from "./problem";

export interface Call {
  readonly request: Request;
  readonly url: URL;
  param(name: string): string;
}

type Answer = (call: Call) => Promise<Response>;
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
type Method = (typeof METHODS)[number];
export type Endpoints = Readonly<
  Record<string, Partial<Record<Method, Answer>>>
>;

type Handler = (request: Bun.BunRequest) => Promise<Response>;

const API_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
} as const;

function paramOf(params: Readonly<Record<string, string>>) {
  return (name: string): string => {
    const value = params[name];
    if (value === undefined) throw new Error(`no path parameter ${name}`);
    return value;
  };
}

export interface HandlerDeps {
  readonly logger: Logger;
  /** Throws unless the request may use this API. It runs before anything is read. */
  authorize(request: Request): void;
}

/** `path` is the route's pattern: a request's own path and query never reach the log. */
function handlerOf(deps: HandlerDeps, path: string, answer: Answer): Handler {
  return async (request) => {
    const startedAt = performance.now();
    const requestId = crypto.randomUUID();
    const log = deps.logger.child({ requestId });
    let response: Response;
    try {
      deps.authorize(request);
      const url = new URL(request.url);
      response = await answer({ request, url, param: paramOf(request.params) });
    } catch (error) {
      response = problemResponse(log, error);
    }
    for (const [name, value] of Object.entries(API_HEADERS)) {
      response.headers.set(name, value);
    }
    response.headers.set("x-request-id", requestId);
    const { method } = request;
    const { status } = response;
    const durationMs = Math.round(performance.now() - startedAt);
    log.info({ method, path, status, durationMs }, "answered");
    return response;
  };
}

export function handlersOf(deps: HandlerDeps, endpoints: Endpoints) {
  const routes: Record<string, Partial<Record<Method, Handler>>> = {};
  for (const [path, methods] of Object.entries(endpoints)) {
    const handlers: Partial<Record<Method, Handler>> = {};
    for (const method of METHODS) {
      const answer = methods[method];
      if (answer) handlers[method] = handlerOf(deps, path, answer);
    }
    routes[path] = handlers;
  }
  return routes;
}

export const noContent = () => new Response(null, { status: 204 });
