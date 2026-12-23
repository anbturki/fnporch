import type { LineLevel } from "../constants";

export interface FunctionValue {
  readonly name: string;
  readonly value: string;
  readonly isSecret: boolean;
}

export interface FunctionCode {
  readonly code: string;
  readonly compatibilityDate: string;
  readonly values: readonly FunctionValue[];
}

/** One state of a function. Any change of code or values gives a new `revision`. */
export interface FunctionTarget {
  readonly id: string;
  readonly revision: string;
  load(): Promise<FunctionCode>;
}

export interface Handlers {
  readonly fetch: boolean;
  readonly scheduled: boolean;
}

export interface LogLine {
  readonly at: Date;
  readonly level: LineLevel;
  readonly text: string;
}

/** What the runtime reports of a run after it ended. */
export interface RunReport {
  readonly runId: string;
  readonly isFailed: boolean;
  readonly lines: readonly LogLine[];
}

export interface FunctionCall {
  readonly request: Request;
  /** Aborted at the deadline or when the caller leaves. */
  readonly signal: AbortSignal;
}

export interface ScheduledTick {
  readonly runId: string;
  readonly cron: string | null;
  readonly scheduledTime: Date;
  readonly signal: AbortSignal;
}

export interface FunctionRuntime {
  /** Starts the code once and says what it exports; refuses code that does not start. */
  inspect(code: FunctionCode): Promise<Handlers>;
  /** The answer's body must be read to its end or cancelled: until then the call counts as running. */
  call(target: FunctionTarget, call: FunctionCall): Promise<Response>;
  tick(target: FunctionTarget, tick: ScheduledTick): Promise<void>;
  /** Ends the function's processes once their calls are done. */
  retire(id: string): void;
  close(): Promise<void>;
}
