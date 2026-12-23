import { type ErrorCode, OUTCOME, type Outcome, TRIGGER } from "../constants";
import { AppError } from "../errors";
import type { FunctionRow } from "../store/functions";
import { meteredBody } from "../streams/metered-body";
import type { FunctionRuntime } from "./function-runtime";
import type { RunRecorder } from "./run-recorder";
import type { TargetOf } from "./target";

const SERVER_ERROR = 500;
const PATH_MAX_LENGTH = 2_048;

export interface CallsDeps {
  readonly runtime: FunctionRuntime;
  readonly targetOf: TargetOf;
  readonly recorder: RunRecorder;
  readonly timeoutMs: number;
}

export interface CallInput {
  readonly row: FunctionRow;
  readonly runId: string;
  /** What the function gets: its own path, its own headers. */
  readonly request: Request;
  /** Aborted when the caller leaves. */
  readonly callerSignal: AbortSignal;
  /** The call is over, whether or not the caller has read all of the answer. */
  onEnd(): void;
}

function outcomeOf(error: unknown, isLate: boolean, status: number): Outcome {
  if (isLate) return OUTCOME.timeout;
  if (error === null) {
    return status >= SERVER_ERROR ? OUTCOME.error : OUTCOME.ok;
  }
  if (error instanceof AppError) return OUTCOME.stopped;
  return OUTCOME.canceled;
}

/** The server is full: nothing ran, so there is no run to record. */
const NOT_STARTED: ReadonlySet<ErrorCode> = new Set([
  "too_many_calls",
  "server_busy",
]);

const isNotStarted = (error: unknown) =>
  error instanceof AppError && NOT_STARTED.has(error.code);

export function createCalls(deps: CallsDeps) {
  return {
    /** The deadline covers the whole answer, its last byte included. */
    async call(input: CallInput): Promise<Response> {
      const { row, runId, request } = input;
      const { version } = row;
      if (version === null) throw new AppError("not_deployed");
      if (!row.handlers?.fetch) throw new AppError("no_fetch_handler");
      const startedAt = new Date();
      const late = new AbortController();
      const timer = setTimeout(() => late.abort(), deps.timeoutMs);
      const signal = AbortSignal.any([late.signal, input.callerSignal]);

      const end = (error: unknown, status: number | null) => {
        clearTimeout(timer);
        input.onEnd();
        deps.recorder.ended({
          id: runId,
          functionId: row.id,
          version,
          trigger: TRIGGER.http,
          method: request.method,
          path: new URL(request.url).pathname.slice(0, PATH_MAX_LENGTH),
          status,
          outcome: outcomeOf(error, late.signal.aborted, status ?? 0),
          startedAt,
          durationMs: Date.now() - startedAt.getTime(),
        });
      };

      try {
        const target = deps.targetOf({ ...row, version });
        const response = await deps.runtime.call(target, { request, signal });
        if (response.body === null) {
          end(null, response.status);
          return response;
        }
        const body = meteredBody(response.body, {
          maxBytes: Number.POSITIVE_INFINITY,
          signal,
          onEnd: (error) => end(error, response.status),
        });
        return new Response(body, response);
      } catch (error) {
        if (isNotStarted(error)) {
          clearTimeout(timer);
          throw error;
        }
        end(error, null);
        if (late.signal.aborted) throw new AppError("function_timeout");
        throw error;
      }
    },
  };
}

export type Calls = ReturnType<typeof createCalls>;
