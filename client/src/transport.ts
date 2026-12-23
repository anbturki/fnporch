import { errorOf } from "./fnporch-error.js";

export interface ConnectionOptions {
  /** Where the server is, such as `https://functions.example.com`. */
  readonly url: string;
  readonly key: string;
  /** Sends the key over plain `http` to another machine, such as inside a private network. */
  readonly allowHttp?: boolean;
  /** How long one call may take. 60 seconds when left out. */
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
}

export interface Call {
  readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly body?: object;
  readonly signal?: AbortSignal;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

function requirePrivate({ url, allowHttp }: ConnectionOptions): void {
  const { protocol, hostname } = new URL(url);
  if (protocol === "https:" || LOOPBACK_HOSTS.includes(hostname)) return;
  if (!allowHttp) {
    throw new Error(
      "The address is not https, so the key and the code could be read on the way. Set allowHttp (FUNCTIONS_ALLOW_HTTP=true for the command) if the network is private.",
    );
  }
}

export function createTransport(options: ConnectionOptions) {
  requirePrivate(options);
  const base = options.url.replace(/\/+$/, "");
  const send = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function call(path: string, { method, body, signal }: Call) {
    const headers: Record<string, string> = {
      authorization: `Bearer ${options.key}`,
    };
    if (body !== undefined) headers["content-type"] = "application/json";
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await send(`${base}${path}`, {
      method: method ?? "GET",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      // A redirect could carry the key to another address.
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) throw await errorOf(response);
    return response;
  }

  return {
    async read<Result>(path: string, options: Call = {}): Promise<Result> {
      const response = await call(path, options);
      return (await response.json()) as Result;
    },
    async change(path: string, options: Call): Promise<void> {
      const response = await call(path, options);
      await response.body?.cancel();
    },
  };
}

export type Transport = ReturnType<typeof createTransport>;
