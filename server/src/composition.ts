import { createCalls } from "./application/calls";
import type { FunctionRuntime } from "./application/function-runtime";
import { createFunctions } from "./application/functions";
import { createRunRecorder } from "./application/run-recorder";
import { createRuns } from "./application/runs";
import { createSchedules } from "./application/schedules";
import { createTargets } from "./application/target";
import { createVault } from "./application/vault";
import { ADMIN_BODY_MAX_BYTES, CALL_PATH } from "./constants";
import type { Config } from "./env";
import { AppError } from "./errors";
import { createApi } from "./http/api";
import { createAuthentication } from "./http/authenticate";
import { createCallRoute } from "./http/call-route";
import { createCors } from "./http/cors";
import { handlersOf } from "./http/endpoint";
import { failureOf, problemResponse } from "./http/problem";
import { createUserTokens } from "./http/user-tokens";
import type { Logger } from "./logger";
import { createWorkerdRuntime } from "./runtime/workerd-runtime";
import { createDatabase, type Database } from "./store/database";
import { deleteLostLines, deleteOldRuns, markLostRuns } from "./store/runs";
import { setUp } from "./store/schema";

const CLEAN_UP_INTERVAL_MS = 60_000;
/** On top of the longest a run can wait and last: its start and its record. */
const LOST_AFTER_EXTRA_SECONDS = 60;
/** Bun refuses a body over its own limit with an empty answer, so ours comes first. */
const BODY_MARGIN = 2;
/** Docker waits 10 seconds before it kills. */
const DRAIN_MS = 8_000;
const IDLE_SECONDS = 10;
const NO_IDLE_LIMIT = 0;

function startCleanUp(database: Database, config: Config, logger: Logger) {
  const lostAfter =
    config.SCHEDULE_WAIT_SECONDS +
    config.TIMEOUT_SECONDS +
    LOST_AFTER_EXTRA_SECONDS;
  const cleanUp = () =>
    database
      .transaction(async (sql) => {
        await markLostRuns(sql, lostAfter);
        await deleteLostLines(sql);
        await deleteOldRuns(sql, config.RUN_DAYS);
      })
      .catch((error: unknown) =>
        logger.warn(failureOf(error), "clean-up failed"),
      );
  void cleanUp();
  const timer = setInterval(cleanUp, CLEAN_UP_INTERVAL_MS);
  return () => clearInterval(timer);
}

function assemble(config: Config, database: Database, logger: Logger) {
  const { timeoutMs } = config;
  const vault = createVault(config.ENCRYPTION_KEY);
  const recorder = createRunRecorder({
    database,
    onError: (error) => logger.warn(failureOf(error), "runs not recorded"),
    onDropped: (count) => logger.warn({ count }, "runs dropped"),
  });
  const runtime: FunctionRuntime = createWorkerdRuntime({
    binary: config.WORKERD,
    folder: config.FOLDER,
    memoryMb: config.MEMORY_MB,
    outbound: { allow: config.OUTBOUND_ALLOW, deny: config.OUTBOUND_DENY },
    timeoutMs,
    idleMs: config.idleMs,
    maxProcesses: config.MAX_PROCESSES,
    maxCallsPerFunction: config.MAX_CALLS,
    maxAnswerBytes: config.answerMaxBytes,
    onReport: recorder.reported,
  });
  const targetOf = createTargets(database, vault);
  const userTokens = createUserTokens({
    secret: config.JWT_SECRET,
    jwksUrl: config.JWKS_URL,
    issuer: config.JWT_ISSUER,
    audience: config.JWT_AUDIENCE,
  });
  const authentication = createAuthentication({
    adminKey: config.ADMIN_KEY,
    callKey: config.CALL_KEY,
    userTokens,
  });
  let notStarted = 0;
  const schedules = createSchedules({
    database,
    runtime,
    targetOf,
    waitMs: config.scheduleWaitMs,
    onNotStarted(runId, reason) {
      notStarted += 1;
      logger.warn({ runId, notStarted }, "scheduled run not started");
      const line = {
        at: new Date(),
        level: "exception",
        text: reason,
      } as const;
      recorder.reported({ runId, isFailed: true, lines: [line] });
    },
    onError: (error) => logger.warn(failureOf(error), "schedules failed"),
  });
  const api = createApi({
    functions: createFunctions({
      database,
      runtime,
      vault,
      hasUserTokens: userTokens !== null,
    }),
    runs: createRuns(database),
    schedules,
  });
  const callRoute = createCallRoute({
    database,
    calls: createCalls({ runtime, targetOf, recorder, timeoutMs }),
    authentication,
    cors: createCors(config.CORS_ORIGINS),
    logger,
    requestMaxBytes: config.requestMaxBytes,
  });
  return {
    vault,
    recorder,
    runtime,
    schedules,
    callRoute,
    apiRoutes: handlersOf(
      { logger, authorize: authentication.requireAdmin },
      api,
    ),
  };
}

export async function startServer(config: Config, logger: Logger) {
  const database = createDatabase({
    url: config.DATABASE_URL,
    poolSize: config.POOL_SIZE,
    onError: (error) => logger.warn(failureOf(error), "connection lost"),
  });
  const parts = assemble(config, database, logger);
  await setUp(database);
  await parts.vault.requireRightKey(database);
  const stopCleanUp = startCleanUp(database, config, logger);

  async function readiness(): Promise<Response> {
    try {
      await database.transaction((sql) => sql.rows("select 1"));
      return Response.json({ status: "ok" });
    } catch {
      return Response.json({ status: "unavailable" }, { status: 503 });
    }
  }

  const server = Bun.serve({
    port: config.HTTP_PORT,
    idleTimeout: IDLE_SECONDS,
    maxRequestBodySize:
      BODY_MARGIN * Math.max(ADMIN_BODY_MAX_BYTES, config.requestMaxBytes),
    routes: {
      ...parts.apiRoutes,
      "/healthz": () => Response.json({ status: "ok" }),
      "/readyz": readiness,
    },
    fetch(request, self) {
      const url = URL.parse(request.url);
      if (url === null) {
        return problemResponse(logger, new AppError("bad_request"));
      }
      if (!url.pathname.startsWith(CALL_PATH)) {
        return problemResponse(logger, new AppError("not_found"));
      }
      return parts.callRoute(request, {
        hold: () => self.timeout(request, NO_IDLE_LIMIT),
        release: () => self.timeout(request, IDLE_SECONDS),
      });
    },
    error: (error) => problemResponse(logger, error),
  });
  parts.schedules.start();

  return {
    port: server.port,
    async close() {
      stopCleanUp();
      const drained = Promise.all([server.stop(), parts.schedules.close()]);
      await Promise.race([drained, Bun.sleep(DRAIN_MS)]);
      await parts.runtime.close();
      await parts.recorder.close();
      await database.close();
    },
  };
}
