/** What a function gets beside the request. */
export interface FunctionContext {
  /** Work that may go on after the answer was sent. */
  waitUntil(promise: Promise<unknown>): void;
}

export interface ScheduledEvent {
  /** `null` when it was run by hand and has no schedule. */
  readonly cron: string | null;
  /** When it was due, in milliseconds since 1970. */
  readonly scheduledTime: number;
}

/** The default export of a function: `export default { ... } satisfies FunctionModule`. */
export interface FunctionModule<
  Env extends Readonly<Record<string, string>> = Record<string, string>,
> {
  fetch?(
    request: Request,
    env: Env,
    context: FunctionContext,
  ): Response | Promise<Response>;
  scheduled?(
    event: ScheduledEvent,
    env: Env,
    context: FunctionContext,
  ): void | Promise<void>;
}
