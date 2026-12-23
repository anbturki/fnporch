import type { Access, LineLevel, Outcome, Trigger } from "./closed-sets.js";

export interface Schedule {
  readonly cron: string;
  readonly timeZone: string;
  readonly nextAt: string;
}

export interface FunctionSummary {
  readonly name: string;
  readonly access: Access;
  /** `null` when the function has values but no code yet. */
  readonly version: number | null;
  readonly schedule: Schedule | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface Version {
  readonly version: number;
  readonly sha256: string;
  readonly bytes: number;
  readonly createdAt: string;
}

export interface ValueEntry {
  readonly name: string;
  readonly isSecret: boolean;
  /** `null` for a secret: it is never given back. */
  readonly value: string | null;
}

export interface FunctionDetail extends FunctionSummary {
  readonly versions: readonly Version[];
  readonly values: readonly ValueEntry[];
}

export interface NewSchedule {
  /** Five fields, such as `0 9 * * 1-5`. */
  readonly cron: string;
  /** Such as `Asia/Dubai`. `UTC` when left out. */
  readonly timeZone?: string;
}

export interface Deployment {
  /** One JavaScript module, with everything it needs inside. */
  readonly code: string;
  /** Kept when left out; `key` for a new function. */
  readonly access?: Access;
  /** Kept when left out; `null` removes it. */
  readonly schedule?: NewSchedule | null;
}

export interface NewValue {
  readonly value: string;
  /** `true` when left out. A secret is sealed at rest and never given back. */
  readonly isSecret?: boolean;
}

export interface Run {
  readonly id: string;
  readonly function: string;
  readonly version: number;
  readonly trigger: Trigger;
  readonly method: string | null;
  readonly path: string | null;
  readonly status: number | null;
  readonly outcome: Outcome;
  readonly scheduledFor: string | null;
  readonly startedAt: string;
  readonly durationMs: number | null;
}

export interface RunLine {
  readonly at: string;
  readonly level: LineLevel;
  readonly text: string;
}

export interface RunDetail extends Run {
  readonly lines: readonly RunLine[];
}

export interface Page<Item> {
  readonly data: readonly Item[];
  readonly nextCursor: string | null;
}
