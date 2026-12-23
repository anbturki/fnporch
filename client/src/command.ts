#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { bundled } from "./bundle.js";
import { createFunctionsAdmin } from "./client.js";
import { ACCESSES, type Access } from "./closed-sets.js";
import { FnporchError } from "./fnporch-error.js";
import type { FunctionDetail, NewSchedule } from "./types.js";

const URL_VARIABLE = "FUNCTIONS_URL";
const KEY_VARIABLE = "FUNCTIONS_ADMIN_KEY";
const HTTP_VARIABLE = "FUNCTIONS_ALLOW_HTTP";
const EXIT = { failed: 1, usage: 2 } as const;
const RUNS_SHOWN = 20;
const EXTENSION = /\.[cm]?[jt]sx?$/;

const USAGE = `Usage:
  fnporch deploy FILE [--name NAME] [--access ${ACCESSES.join("|")}]
                      [--cron "0 9 * * *" [--time-zone Asia/Dubai] | --no-cron]
      Bundles the file with what it imports and puts it in place.
      The name is the file's own when left out.

  fnporch list
  fnporch logs NAME [--limit N]     The last runs, with what they printed.
  fnporch run NAME                  Runs the scheduled handler now.
  fnporch set NAME VALUE_NAME [--plain]
      Reads the value from standard input. It is a secret unless --plain.
  fnporch unset NAME VALUE_NAME
  fnporch rollback NAME VERSION
  fnporch delete NAME

All read ${URL_VARIABLE} and ${KEY_VARIABLE} (the admin key) from the environment.
`;

class UsageError extends Error {}

// biome-ignore lint/suspicious/noControlCharactersInRegex: these are what a terminal would obey
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/** Logs hold what strangers sent: shown, never obeyed by the terminal. */
const shown = (text: string) =>
  text.replace(
    CONTROL,
    (one) => `\\x${one.charCodeAt(0).toString(16).padStart(2, "0")}`,
  );
const say = (line: string) => process.stderr.write(`${shown(line)}\n`);
const print = (line: string) => process.stdout.write(`${shown(line)}\n`);

function connected() {
  const url = process.env[URL_VARIABLE];
  const key = process.env[KEY_VARIABLE];
  if (!url || !key) {
    throw new UsageError(`Set ${URL_VARIABLE} and ${KEY_VARIABLE}.`);
  }
  const allowHttp = process.env[HTTP_VARIABLE] === "true";
  return { url, admin: createFunctionsAdmin({ url, key, allowHttp }) };
}

function exactly(positionals: readonly string[], count: number): string[] {
  if (positionals.length !== count) {
    throw new UsageError("This command takes other arguments.");
  }
  return [...positionals];
}

function accessOf(given: string | undefined): Access | undefined {
  if (given === undefined) return undefined;
  const access = ACCESSES.find((known) => known === given);
  if (access === undefined) {
    throw new UsageError(`--access takes one of: ${ACCESSES.join(", ")}.`);
  }
  return access;
}

interface CronOptions {
  readonly cron?: string;
  readonly "time-zone"?: string;
  readonly "no-cron"?: boolean;
}

function scheduleOf(options: CronOptions): NewSchedule | null | undefined {
  const { cron, "time-zone": timeZone, "no-cron": isRemoved } = options;
  if (isRemoved && cron !== undefined) {
    throw new UsageError("Give --cron or --no-cron, not both.");
  }
  if (isRemoved) return null;
  if (cron !== undefined) return { cron, timeZone };
  if (timeZone === undefined) return undefined;
  throw new UsageError("--time-zone goes with --cron.");
}

function describe({ name, version, access, schedule }: FunctionDetail) {
  print(`${name} version ${version ?? "-"}, access ${access}`);
  if (schedule !== null) {
    print(
      `Runs at ${schedule.cron} (${schedule.timeZone}), next ${schedule.nextAt}`,
    );
  }
}

async function deploy(args: string[]): Promise<void> {
  const { values: options, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      name: { type: "string" },
      access: { type: "string" },
      cron: { type: "string" },
      "time-zone": { type: "string" },
      "no-cron": { type: "boolean" },
    },
  });
  const [file = ""] = exactly(positionals, 1);
  const access = accessOf(options.access);
  const schedule = scheduleOf(options);
  await readFile(file);
  const { url, admin } = connected();
  const name = options.name ?? basename(file).replace(EXTENSION, "");
  const code = await bundled(file);
  const deployed = await admin.deploy(name, { code, access, schedule });
  describe(deployed);
  print(`${url.replace(/\/+$/, "")}/f/${deployed.name}`);
}

async function list(args: string[]): Promise<void> {
  exactly(parseArgs({ args, allowPositionals: true }).positionals, 0);
  for (const {
    name,
    version,
    access,
    schedule,
  } of await connected().admin.list()) {
    const when =
      schedule === null ? "" : `  ${schedule.cron} (${schedule.timeZone})`;
    print(`${name}  version ${version ?? "-"}  ${access}${when}`);
  }
}

async function logs(args: string[]): Promise<void> {
  const { values: options, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { limit: { type: "string" } },
  });
  const [name = ""] = exactly(positionals, 1);
  const limit = Number(options.limit ?? RUNS_SHOWN);
  if (!Number.isInteger(limit)) {
    throw new UsageError("--limit takes a whole number.");
  }
  const { admin } = connected();
  await admin.get(name);
  const { data } = await admin.runs({ function: name, limit });
  for (const { id } of [...data].reverse()) {
    const run = await admin.getRun(id);
    const what =
      run.method === null
        ? run.trigger
        : `${run.method} ${run.path} ${run.status ?? "-"}`;
    print(
      `${run.startedAt}  ${what}  ${run.outcome}  ${run.durationMs ?? "-"} ms`,
    );
    for (const line of run.lines) print(`    ${line.level}  ${line.text}`);
  }
}

async function run(args: string[]): Promise<void> {
  const { positionals } = parseArgs({ args, allowPositionals: true });
  const [name = ""] = exactly(positionals, 1);
  print(await connected().admin.run(name));
}

async function set(args: string[]): Promise<void> {
  const { values: options, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { plain: { type: "boolean" } },
  });
  const [name = "", valueName = ""] = exactly(positionals, 2);
  const { admin } = connected();
  if (process.stdin.isTTY) say("Type the value, then Enter and Ctrl-D.");
  const value = (await text(process.stdin)).replace(/\r?\n$/, "");
  await admin.setValue(name, valueName, { value, isSecret: !options.plain });
}

async function unset(args: string[]): Promise<void> {
  const { positionals } = parseArgs({ args, allowPositionals: true });
  const [name = "", valueName = ""] = exactly(positionals, 2);
  await connected().admin.deleteValue(name, valueName);
}

async function rollBack(args: string[]): Promise<void> {
  const { positionals } = parseArgs({ args, allowPositionals: true });
  const [name = "", version = ""] = exactly(positionals, 2);
  if (!/^\d+$/.test(version)) {
    throw new UsageError("VERSION is a whole number.");
  }
  describe(await connected().admin.rollBack(name, Number(version)));
}

async function remove(args: string[]): Promise<void> {
  const { positionals } = parseArgs({ args, allowPositionals: true });
  const [name = ""] = exactly(positionals, 1);
  await connected().admin.delete(name);
}

const COMMANDS: ReadonlyMap<string, (args: string[]) => Promise<void>> =
  new Map([
    ["deploy", deploy],
    ["list", list],
    ["logs", logs],
    ["run", run],
    ["set", set],
    ["unset", unset],
    ["rollback", rollBack],
    ["delete", remove],
  ]);

async function main([command = "", ...args]: string[]): Promise<number> {
  if (command === "--help" || command === "-h") {
    process.stdout.write(USAGE);
    return 0;
  }
  const perform = COMMANDS.get(command);
  if (perform === undefined) throw new UsageError("Name a command.");
  await perform(args);
  return 0;
}

function isUsageProblem(error: unknown): boolean {
  if (error instanceof UsageError) return true;
  const code = error instanceof Error && "code" in error ? error.code : "";
  return String(code).startsWith("ERR_PARSE_ARGS");
}

function messageOf(error: unknown): string {
  if (error instanceof FnporchError) {
    const reason = error.reason === null ? "" : `\n${error.reason}`;
    return `${error.message} (${error.code ?? error.status})${reason}`;
  }
  if (!(error instanceof Error)) return "Something went wrong.";
  const cause = error.cause instanceof Error ? `: ${error.cause.message}` : "";
  return `${error.message}${cause}`;
}

process.exitCode = await main(process.argv.slice(2)).catch((error: unknown) => {
  say(messageOf(error));
  if (!isUsageProblem(error)) return EXIT.failed;
  say(`\n${USAGE}`);
  return EXIT.usage;
});
