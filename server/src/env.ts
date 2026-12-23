import { BlockList, isIP } from "node:net";
import { z } from "zod";
import {
  DEFAULT_PORT,
  ENV_PREFIX,
  KEY_BYTES,
  KEY_MIN_LENGTH,
  LOG_LEVELS,
} from "./constants";

const HEX = /^[0-9a-f]{64}$/i;
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
const JWT_SECRET_MIN_LENGTH = 32;
const BYTES_PER_MB = 1_048_576;
const IPV4_BITS = 32;
const IPV6_BITS = 128;
/** A wider range would take in this machine's own addresses. */
const WIDEST = { ipv4: 8, ipv6: 16 } as const;

/** 64 hex characters, or base64 or base64url of 32 bytes. */
function encryptionKeyOf(text: string): Buffer | null {
  if (HEX.test(text)) return Buffer.from(text, "hex");
  const bytes = Buffer.from(text, "base64");
  const unpadded = text.replace(/=+$/, "");
  const isExact =
    bytes.toString("base64").replace(/=+$/, "") === unpadded ||
    bytes.toString("base64url") === unpadded;
  return isExact && bytes.length === KEY_BYTES ? bytes : null;
}

const encryptionKey = z.string().transform((text, context) => {
  const bytes = encryptionKeyOf(text);
  if (bytes !== null) return bytes;
  context.addIssue({
    code: "custom",
    message: "must be 32 random bytes, as 64 hex characters or base64",
  });
  return z.NEVER;
});

/**
 * This machine, and IPv6 ranges that carry an IPv4 address inside them. One
 * list each: a single one would find every IPv4 address inside `::/16`.
 */
const NEVER_ALLOWED = { ipv4: new BlockList(), ipv6: new BlockList() } as const;
NEVER_ALLOWED.ipv4.addSubnet("0.0.0.0", 8, "ipv4");
NEVER_ALLOWED.ipv4.addSubnet("127.0.0.0", 8, "ipv4");
NEVER_ALLOWED.ipv6.addSubnet("::", 16, "ipv6");
NEVER_ALLOWED.ipv6.addSubnet("64:ff9b::", 32, "ipv6");
NEVER_ALLOWED.ipv6.addSubnet("2002::", 16, "ipv6");

function isRange(text: string): boolean {
  const [address = "", bits = "", ...rest] = text.split("/");
  const family = isIP(address);
  const isWhole = /^\d{1,3}$/.test(bits) && !rest.length;
  if (family === 0 || !isWhole) return false;
  return Number(bits) <= (family === 4 ? IPV4_BITS : IPV6_BITS);
}

/** Never this machine itself: a function could then call this server's own ports. */
function isAllowable(text: string): boolean {
  if (!isRange(text)) return false;
  const [address = "", bits] = text.split("/");
  const family = isIP(address) === 4 ? "ipv4" : "ipv6";
  return (
    Number(bits) >= WIDEST[family] &&
    !NEVER_ALLOWED[family].check(address, family)
  );
}

const list = z
  .string()
  .default("")
  .transform((text) =>
    text
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item !== ""),
  );

const flag = z
  .enum(["true", "false"])
  .default("false")
  .transform((text) => text === "true");

function whole(fallback: number, minimum: number, maximum: number) {
  return z.coerce.number().int().min(minimum).max(maximum).default(fallback);
}

const schema = z
  .object({
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    ADMIN_KEY: z.string().min(KEY_MIN_LENGTH),
    ENCRYPTION_KEY: encryptionKey,
    CALL_KEY: z.string().min(KEY_MIN_LENGTH).optional(),

    JWT_SECRET: z.string().min(JWT_SECRET_MIN_LENGTH).optional(),
    JWKS_URL: z.url({ protocol: /^https?$/ }).optional(),
    JWKS_ALLOW_HTTP: flag,
    JWT_ISSUER: z.string().min(1).optional(),
    JWT_AUDIENCE: z.string().min(1).optional(),
    CORS_ORIGINS: list,

    HTTP_PORT: whole(DEFAULT_PORT, 1, 65_535),
    LOG_LEVEL: z.enum(LOG_LEVELS).default("info"),
    POOL_SIZE: whole(10, 1, 200),
    RUN_DAYS: whole(7, 1, 365),

    TIMEOUT_SECONDS: whole(30, 1, 900),
    MEMORY_MB: whole(128, 32, 2_048),
    MAX_CALLS: whole(50, 1, 1_000),
    MAX_PROCESSES: whole(10, 1, 200),
    SCHEDULE_WAIT_SECONDS: whole(60, 1, 900),
    IDLE_SECONDS: whole(300, 1, 86_400),
    REQUEST_MAX_MB: whole(10, 1, 100),
    ANSWER_MAX_MB: whole(50, 1, 1_024),

    OUTBOUND_ALLOW: list.refine((ranges) => ranges.every(isAllowable), {
      message:
        "must be address ranges such as 10.0.5.0/24, not this machine's own, and no wider than /8 (IPv6: /16)",
    }),
    OUTBOUND_DENY: list.refine((ranges) => ranges.every(isRange), {
      message: "must be address ranges such as 203.0.113.7/32",
    }),

    WORKERD: z.string().min(1).default("workerd"),
    FOLDER: z.string().min(1).default("/tmp"),
  })
  .superRefine((env, context) => {
    const refuse = (path: keyof typeof env, message: string) =>
      context.addIssue({ code: "custom", path: [path], message });
    if (env.CALL_KEY === env.ADMIN_KEY) {
      refuse("CALL_KEY", "must not be the admin key");
    }
    if (env.JWT_SECRET === env.ADMIN_KEY) {
      refuse("JWT_SECRET", "must not be the admin key");
    }
    if (env.JWT_SECRET !== undefined && env.JWT_SECRET === env.CALL_KEY) {
      refuse("JWT_SECRET", "must not be the call key");
    }
    if (env.JWT_SECRET !== undefined && env.JWKS_URL !== undefined) {
      refuse("JWKS_URL", "set a secret or a key set, not both");
    }
    if (env.JWKS_URL !== undefined) {
      const { protocol, hostname } = new URL(env.JWKS_URL);
      const isPlain =
        protocol === "http:" && !LOOPBACK_HOSTS.includes(hostname);
      if (isPlain && !env.JWKS_ALLOW_HTTP) {
        refuse(
          "JWKS_URL",
          "must be https, or set FUNCTIONS_JWKS_ALLOW_HTTP=true",
        );
      }
    }
  });

/** Names each bad variable and why, never its value. An empty one counts as not set. */
export function loadConfig(
  source: Readonly<Record<string, string | undefined>>,
) {
  const own: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (name.startsWith(ENV_PREFIX) && value) {
      own[name.slice(ENV_PREFIX.length)] = value;
    }
  }
  const result = schema.safeParse(own);
  if (!result.success) {
    const problems = result.error.issues.map(
      ({ path, message }) => `${ENV_PREFIX}${path.join(".")}: ${message}`,
    );
    throw new Error(`invalid configuration\n${problems.join("\n")}`);
  }
  const env = result.data;
  return {
    ...env,
    timeoutMs: env.TIMEOUT_SECONDS * 1_000,
    scheduleWaitMs: env.SCHEDULE_WAIT_SECONDS * 1_000,
    idleMs: env.IDLE_SECONDS * 1_000,
    requestMaxBytes: env.REQUEST_MAX_MB * BYTES_PER_MB,
    answerMaxBytes: env.ANSWER_MAX_MB * BYTES_PER_MB,
  };
}

export type Config = ReturnType<typeof loadConfig>;
