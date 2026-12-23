import { startServer } from "./composition";
import { loadConfig } from "./env";
import { failureOf } from "./http/problem";
import { createLogger } from "./logger";

function start() {
  const config = loadConfig(process.env);
  return startServer(config, createLogger(config.LOG_LEVEL));
}

const logger = createLogger("info");
const server = await start().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : undefined;
  logger.fatal({ ...failureOf(error), message }, "could not start");
  process.exit(1);
});
logger.info({ port: server.port }, "listening");

async function shutDown(): Promise<void> {
  await server.close();
  process.exit(0);
}

process.on("SIGTERM", shutDown);
process.on("SIGINT", shutDown);
