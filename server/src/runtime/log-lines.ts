import { z } from "zod";
import type { FunctionValue, LogLine } from "../application/function-runtime";
import { LIMITS, LINE_LEVELS } from "../constants";

const REDACTED = "[redacted]";
const CUT = " [cut]";
/** A shorter secret would blank out ordinary words. */
const SECRET_MIN_LENGTH = 4;

export const reportsModel = z.array(
  z.object({
    runId: z.uuid().nullable(),
    outcome: z.string(),
    lines: z.array(
      z.object({
        at: z.number(),
        level: z.enum(LINE_LEVELS).catch("log"),
        text: z.string(),
      }),
    ),
  }),
);

export type Redact = (text: string) => string;

/** A secret as a log may hold it: as written, inside JSON, in JSON inside JSON, and as each part of a URL writes it. */
function formsOf(secret: string): string[] {
  const inJson = JSON.stringify(secret).slice(1, -1);
  const url = new URL("http://url/");
  url.search = secret;
  url.pathname = secret;
  url.password = secret;
  return [
    secret,
    inJson,
    JSON.stringify(inJson).slice(1, -1),
    encodeURIComponent(secret.toWellFormed()),
    new URLSearchParams([["", secret]]).toString().slice(1),
    url.search.slice(1),
    url.pathname.slice(1),
    url.password,
  ].filter((form) => form.length >= SECRET_MIN_LENGTH);
}

/** Longest first, so no shorter secret splits a longer one before it is replaced. */
export function redactorOf(values: readonly FunctionValue[]): Redact {
  const secrets = values
    .filter(
      ({ isSecret, value }) => isSecret && value.length >= SECRET_MIN_LENGTH,
    )
    .flatMap(({ value }) => formsOf(value));
  const forms = [...new Set(secrets)].sort((a, b) => b.length - a.length);
  return (text) =>
    forms.reduce((kept, form) => kept.replaceAll(form, REDACTED), text);
}

function shortened(text: string): string {
  const bytes = Buffer.from(text);
  if (bytes.length <= LIMITS.lineBytes) return text;
  return bytes.subarray(0, LIMITS.lineBytes).toString("utf8") + CUT;
}

/** Postgres text holds no null character. */
export function keptLine(
  line: { at: number; level: LogLine["level"]; text: string },
  redact: Redact,
): LogLine {
  const redacted = redact(line.text).toWellFormed();
  const text = shortened(redacted).replaceAll("\0", "\uFFFD");
  return { at: new Date(line.at), level: line.level, text };
}
