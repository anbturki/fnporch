import { AppError } from "../errors";

const ANY_ORIGIN = "*";
const PREFLIGHT_METHOD = "OPTIONS";
const ASKED_METHOD = "access-control-request-method";
const ASKED_HEADERS = "access-control-request-headers";
const MAX_AGE_SECONDS = "600";

/**
 * For functions that need a key or a user: a browser asks first without either,
 * so the function itself never sees the question. A public function answers its
 * own.
 */
export function createCors(allowedOrigins: readonly string[]) {
  function allowedOriginOf(request: Request): string | null {
    const origin = request.headers.get("origin");
    if (origin === null) return null;
    const isAllowed =
      allowedOrigins.includes(ANY_ORIGIN) || allowedOrigins.includes(origin);
    return isAllowed ? origin : null;
  }

  function allow(request: Request, headers: Headers): void {
    const origin = allowedOriginOf(request);
    if (origin === null) return;
    headers.append("vary", "Origin");
    headers.set("access-control-allow-origin", origin);
    headers.set("access-control-expose-headers", "x-request-id");
  }

  return {
    allow,

    isPreflight: ({ method, headers }: Request) =>
      method === PREFLIGHT_METHOD && headers.has(ASKED_METHOD),

    preflight(request: Request): Response {
      if (allowedOriginOf(request) === null) {
        throw new AppError("origin_not_allowed");
      }
      const headers = new Headers({
        "access-control-max-age": MAX_AGE_SECONDS,
      });
      const method = request.headers.get(ASKED_METHOD) ?? "";
      headers.set("access-control-allow-methods", method);
      const asked = request.headers.get(ASKED_HEADERS);
      if (asked !== null) headers.set("access-control-allow-headers", asked);
      allow(request, headers);
      return new Response(null, { status: 204, headers });
    },
  };
}

export type Cors = ReturnType<typeof createCors>;
