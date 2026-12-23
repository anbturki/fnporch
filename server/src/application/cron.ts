import { Cron } from "croner";
import type { NewSchedule } from "../../../client/src/types";
import { AppError } from "../errors";

const FIELDS = 5;
const DEFAULT_TIME_ZONE = "UTC";

export interface PlannedSchedule {
  readonly cron: string;
  readonly timeZone: string;
  readonly nextAt: Date;
}

export function nextTimeOf(cron: string, timeZone: string, after: Date) {
  return new Cron(cron, { timezone: timeZone, mode: "5-part" }).nextRun(after);
}

/** Refuses an expression that is wrong, or that never comes. */
export function plannedSchedule(schedule: NewSchedule): PlannedSchedule {
  const cron = schedule.cron.trim().replace(/\s+/g, " ");
  const timeZone = schedule.timeZone ?? DEFAULT_TIME_ZONE;
  const refusal = new AppError("cron_invalid", { pointer: "#/schedule" });
  if (cron.split(" ").length !== FIELDS) throw refusal;
  let nextAt: Date | null = null;
  try {
    nextAt = nextTimeOf(cron, timeZone, new Date());
  } catch {
    throw refusal;
  }
  if (nextAt === null) throw refusal;
  return { cron, timeZone, nextAt };
}
