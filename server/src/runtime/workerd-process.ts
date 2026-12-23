import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FunctionCode, RunReport } from "../application/function-runtime";
import { RUN_ID_HEADER } from "../constants";
import { AppError } from "../errors";
import { keptLine, redactorOf, reportsModel } from "./log-lines";
import entrySource from "./worker/entry.js" with { type: "text" };
import watchSource from "./worker/watch.js" with { type: "text" };
import { FILE, type Outbound, SOCKET, workerdConfigOf } from "./workerd-config";

const START_TIMEOUT_MS = 10_000;
const START_POLL_MS = 5;
const REPORTS_MAX_BYTES = 32 * 1_048_576;
const COMPLAINT_MAX_LENGTH = 4_000;
/** V8 sets aside about 300 MB of address space it never touches, and may pass its own limit for a moment. */
const DATA_LIMIT_BASE_MB = 512;
const DATA_LIMIT_FACTOR = 4;
const KB_PER_MB = 1_024;
const OK_OUTCOME = "ok";

/** The kernel's own limits, for what V8 does not count. `exec` leaves no shell behind. */
const LIMITED = 'ulimit -d "$1" && ulimit -c 0 && exec "$2" serve "$3"';

type SocketName = (typeof SOCKET)[keyof typeof SOCKET];

export interface WorkerdSettings {
  readonly binary: string;
  readonly folder: string;
  readonly memoryMb: number;
  readonly outbound: Outbound;
}

export interface WorkerdProcess {
  /** Settles when the process has ended, for any reason. */
  readonly ended: Promise<void>;
  send(
    socket: SocketName,
    request: Request,
    signal?: AbortSignal,
  ): Promise<Response>;
  /** Ends the process when its one JavaScript thread does not answer in time. */
  requireAnswer(withinMs: number): Promise<void>;
  stop(): Promise<void>;
}

function dataLimitKb(memoryMb: number): number {
  return (DATA_LIMIT_BASE_MB + DATA_LIMIT_FACTOR * memoryMb) * KB_PER_MB;
}

const STARTED_TOO_SLOWLY = "It was still starting after 10 seconds.";
/** workerd names the function as a service of its own, and follows with complaints about our file. */
const ABOUT_THE_FUNCTION =
  /^(service function: |\s+at file:\/\/\/bundle\/function\.js)/;

async function complaintOf(stream: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of stream) {
    if (text.length < COMPLAINT_MAX_LENGTH) {
      text += decoder.decode(chunk, { stream: true });
    }
  }
  const about = text
    .split("\n")
    .filter((line) => ABOUT_THE_FUNCTION.test(line))
    .map((line) => line.replace(/^service function: /, ""));
  return about.join("\n").slice(0, COMPLAINT_MAX_LENGTH);
}

/** Runs a process was given and has not reported. It may drop some: the oldest are forgotten. */
const AWAITED_REPORTS = 10_000;

function createAwaitedRuns() {
  const ids = new Set<string>();
  return {
    add(id: string): void {
      ids.add(id);
      const [oldest] = ids;
      if (ids.size > AWAITED_REPORTS && oldest) ids.delete(oldest);
    },
    /** Once for each run: a function can put any id on a request to itself. */
    take: (id: string) => ids.delete(id),
  };
}

type AwaitedRuns = ReturnType<typeof createAwaitedRuns>;

async function drained(stream: ReadableStream<Uint8Array>): Promise<void> {
  for await (const _ of stream);
}

function reportServer(
  path: string,
  code: FunctionCode,
  awaited: AwaitedRuns,
  onReport: (report: RunReport) => void,
) {
  const redact = redactorOf(code.values);
  return Bun.serve({
    unix: path,
    maxRequestBodySize: REPORTS_MAX_BYTES,
    async fetch(request) {
      const reports = reportsModel.safeParse(await request.json());
      for (const { runId, outcome, lines } of reports.data ?? []) {
        if (runId === null || !awaited.take(runId)) continue;
        onReport({
          runId,
          isFailed: outcome !== OK_OUTCOME,
          lines: lines.map((line) => keptLine(line, redact)),
        });
      }
      return new Response(null, { status: 204 });
    },
    error: () => new Response(null, { status: 400 }),
  });
}

/** Values and code are on disk only until workerd has read them. */
async function writeFiles(
  folder: string,
  code: FunctionCode,
  settings: WorkerdSettings,
): Promise<void> {
  const config = workerdConfigOf({
    folder,
    compatibilityDate: code.compatibilityDate,
    memoryMb: settings.memoryMb,
    values: code.values,
    outbound: settings.outbound,
  });
  const files = {
    [FILE.config]: config,
    [FILE.function]: code.code,
    [FILE.entry]: entrySource as unknown as string,
    [FILE.watch]: watchSource as unknown as string,
  };
  for (const [name, text] of Object.entries(files)) {
    await writeFile(join(folder, name), text, { mode: 0o600 });
  }
}

const removeFiles = (folder: string) =>
  Promise.all(Object.values(FILE).map((name) => rm(join(folder, name))));

function spawned(
  { binary, memoryMb }: WorkerdSettings,
  folder: string,
  onFailure: () => void,
) {
  const config = join(folder, FILE.config);
  const limit = String(dataLimitKb(memoryMb));
  try {
    return Bun.spawn(["/bin/sh", "-c", LIMITED, "sh", limit, binary, config], {
      cwd: folder,
      env: {},
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (error) {
    onFailure();
    throw error;
  }
}

/** Whatever fails on the way, nothing of the function stays on disk. */
export async function startWorkerd(
  code: FunctionCode,
  settings: WorkerdSettings,
  onReport: (report: RunReport) => void,
): Promise<WorkerdProcess> {
  const folder = await mkdtemp(join(settings.folder, "fn-"));
  try {
    return await startIn(folder, code, settings, onReport);
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
}

async function startIn(
  folder: string,
  code: FunctionCode,
  settings: WorkerdSettings,
  onReport: (report: RunReport) => void,
): Promise<WorkerdProcess> {
  await chmod(folder, 0o700);
  await writeFiles(folder, code, settings);
  const awaited = createAwaitedRuns();
  const reports = reportServer(
    join(folder, SOCKET.reports),
    code,
    awaited,
    onReport,
  );
  const child = spawned(settings, folder, () => reports.stop(true));
  void drained(child.stdout);
  const complaint = complaintOf(child.stderr);
  const isRunning = () => child.exitCode === null && child.signalCode === null;

  async function clear(): Promise<void> {
    await reports.stop(true);
    await rm(folder, { recursive: true, force: true });
  }
  const ended = child.exited.then(clear);

  const send = (socket: SocketName, request: Request, signal?: AbortSignal) => {
    const runId = request.headers.get(RUN_ID_HEADER);
    if (runId !== null) awaited.add(runId);
    return fetch(request, {
      unix: join(folder, socket),
      signal,
      redirect: "manual",
      decompress: false,
    });
  };

  const probe = (signal: AbortSignal) =>
    send(SOCKET.probe, new Request("http://probe/"), signal);

  async function stop(): Promise<void> {
    child.kill("SIGKILL");
    await ended;
  }

  async function isAnswering(withinMs: number): Promise<boolean> {
    try {
      await probe(AbortSignal.timeout(withinMs));
      return true;
    } catch {
      return false;
    }
  }

  const deadline = performance.now() + START_TIMEOUT_MS;
  while (!(await isAnswering(START_TIMEOUT_MS))) {
    const isSlow = performance.now() > deadline;
    if (isRunning() && !isSlow) {
      await Bun.sleep(START_POLL_MS);
      continue;
    }
    await stop();
    const reason = isSlow
      ? STARTED_TOO_SLOWLY
      : redactorOf(code.values)(await complaint);
    throw new AppError("code_invalid", { reason });
  }
  await removeFiles(folder);

  return {
    ended,
    send,
    async requireAnswer(withinMs) {
      if (isRunning() && !(await isAnswering(withinMs))) await stop();
    },
    stop,
  };
}
