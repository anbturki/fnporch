export interface BodyMeter {
  readonly maxBytes: number;
  /** Ends the body at once, even while nobody reads it. */
  readonly signal: AbortSignal;
  onEnd(error: unknown): void;
}

const TOO_LARGE = "the answer is larger than the server allows";

/** Passes the bytes on as they come, and says once when the last one is through, or why it never came. */
export function meteredBody(
  body: ReadableStream<Uint8Array>,
  { maxBytes, signal, onEnd }: BodyMeter,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let total = 0;
  let isEnded = false;
  let onAbort = () => {};

  function end(error: unknown): void {
    if (isEnded) return;
    isEnded = true;
    signal.removeEventListener("abort", onAbort);
    onEnd(error);
  }
  function fail(
    controller: ReadableStreamDefaultController<Uint8Array>,
    error: unknown,
  ): void {
    if (isEnded) return;
    end(error);
    controller.error(error);
    reader.cancel(error).catch(() => undefined);
  }

  return new ReadableStream<Uint8Array>({
    start(controller) {
      onAbort = () => fail(controller, signal.reason);
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (isEnded) return;
        if (done) {
          controller.close();
          end(null);
          return;
        }
        total += value.byteLength;
        if (total > maxBytes) throw new Error(TOO_LARGE);
        controller.enqueue(value);
      } catch (error) {
        fail(controller, error);
      }
    },
    async cancel(reason) {
      end(reason ?? new Error("the caller left"));
      await reader.cancel(reason).catch(() => undefined);
    },
  });
}
