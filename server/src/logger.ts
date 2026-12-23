import pino from "pino";
import type { LogLevel } from "./constants";

export function createLogger(level: LogLevel) {
  return pino({
    level,
    redact: ["*.authorization", "*.cookie", "*.token", "*.value", "*.key"],
  });
}

export type Logger = ReturnType<typeof createLogger>;
