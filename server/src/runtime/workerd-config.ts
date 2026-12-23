import type { FunctionValue } from "../application/function-runtime";
import { RUN_ID_HEADER } from "../constants";

export const SOCKET = {
  call: "call.sock",
  schedule: "schedule.sock",
  inspect: "inspect.sock",
  probe: "probe.sock",
  reports: "reports.sock",
} as const;

export const FILE = {
  config: "config.capnp",
  function: "function.js",
  entry: "entry.js",
  watch: "watch.js",
} as const;

const WATCH_MEMORY_MB = 64;

/**
 * Reached by nobody, whatever the settings allow: cloud metadata services
 * (AWS, ECS, EKS, Google, Oracle, Alibaba and Azure's 168.63.129.16, which is
 * a public address), and ranges that carry an IPv4 address inside an IPv6 one.
 * workerd lets the narrower range decide, and a denied one when both are equal.
 */
const NEVER_REACHED = [
  "169.254.169.254/32",
  "169.254.169.253/32",
  "169.254.169.123/32",
  "169.254.170.2/32",
  "169.254.170.23/32",
  "192.0.0.192/32",
  "100.100.100.200/32",
  "168.63.129.16/32",
  "fd00:ec2::/32",
  "fd00:ec2::23/128",
  "fd00:ec2::254/128",
  "fd20:ce::254/128",
  "64:ff9b::/96",
  "64:ff9b:1::/48",
  "2002::/16",
] as const;
const RESERVED = ["198.18.0.0/15", "192.88.99.0/24"] as const;

export interface Outbound {
  readonly allow: readonly string[];
  readonly deny: readonly string[];
}

export interface WorkerdConfig {
  readonly folder: string;
  readonly compatibilityDate: string;
  readonly memoryMb: number;
  readonly values: readonly FunctionValue[];
  readonly outbound: Outbound;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: these are what must be escaped
const NEEDS_ESCAPE = /[\u0000-\u001f\u007f"\\]/g;

/** A Cap'n Proto text literal: every byte that could end it is written as `\xHH`. */
function literal(text: string): string {
  const escaped = text.replace(
    NEEDS_ESCAPE,
    (character) =>
      `\\x${character.charCodeAt(0).toString(16).padStart(2, "0")}`,
  );
  return `"${escaped}"`;
}

const list = (items: readonly string[]) => `[${items.join(", ")}]`;

function socket(folder: string, file: string, service: string): string {
  return `(name = ${literal(file)}, address = ${literal(`unix:${folder}/${file}`)}, http = (), service = ${service})`;
}

const entrypoint = (name: string) =>
  `(name = "function", entrypoint = ${literal(name)})`;

/**
 * One function and the Worker that watches it, in one process. The function is
 * given its values and the `internet` network, and nothing else: no disk, no
 * way to name the reports service, no other function.
 */
export function workerdConfigOf(config: WorkerdConfig): string {
  const { folder, outbound } = config;
  const bindings = config.values.map(
    ({ name, value }) => `(name = ${literal(name)}, text = ${literal(value)})`,
  );
  const allowed = ["public", ...outbound.allow].map(literal);
  const denied = [...NEVER_REACHED, ...RESERVED, ...outbound.deny].map(literal);
  return `using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "function", worker = (
      modules = [
        (name = "entry.js", esModule = embed "${FILE.entry}"),
        (name = "function.js", esModule = embed "${FILE.function}"),
      ],
      compatibilityDate = ${literal(config.compatibilityDate)},
      bindings = ${list(bindings)},
      globalOutbound = "internet",
      tails = ["watch"],
      limits = (memoryMb = ${config.memoryMb}),
    )),
    (name = "watch", worker = (
      modules = [(name = "watch.js", esModule = embed "${FILE.watch}")],
      compatibilityDate = ${literal(config.compatibilityDate)},
      bindings = [
        (name = "REPORTS", service = "reports"),
        (name = "RUN_ID_HEADER", text = ${literal(RUN_ID_HEADER)}),
      ],
      globalOutbound = "nowhere",
      limits = (memoryMb = ${WATCH_MEMORY_MB}),
    )),
    (name = "reports", external = (address = ${literal(`unix:${folder}/${SOCKET.reports}`)}, http = ())),
    (name = "nowhere", network = (allow = [])),
    (name = "internet", network = (
      allow = ${list(allowed)},
      deny = ${list(denied)},
      tlsOptions = (trustBrowserCas = true),
    )),
  ],
  sockets = [
    ${socket(folder, SOCKET.call, `"function"`)},
    ${socket(folder, SOCKET.schedule, entrypoint("schedule"))},
    ${socket(folder, SOCKET.inspect, entrypoint("inspect"))},
    ${socket(folder, SOCKET.probe, `"watch"`)},
  ],
);
`;
}
