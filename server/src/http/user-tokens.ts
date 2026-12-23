import {
  createRemoteJWKSet,
  errors,
  type JWTPayload,
  type JWTVerifyOptions,
  jwtVerify,
} from "jose";
import { AppError } from "../errors";

const MAX_TOKEN_LENGTH = 8_192;
/** A header carries nothing else unchanged. */
const USER_ID = /^[\x21-\x7e]([\x20-\x7e]{0,253}[\x21-\x7e])?$/;
const CLOCK_TOLERANCE_SECONDS = 5;
const JWKS_TIMING = {
  timeoutDuration: 5_000,
  cacheMaxAge: 600_000,
  cooldownDuration: 30_000,
};

/** A key set is public, so an algorithm that takes a shared secret is never allowed with one (RFC 8725 section 3.1). */
const SECRET_ALGORITHMS = ["HS256"];
const KEY_SET_ALGORITHMS = [
  "RS256",
  "RS384",
  "RS512",
  "PS256",
  "PS384",
  "PS512",
  "ES256",
  "ES384",
  "ES512",
  "EdDSA",
  "Ed25519",
];

/** jose's codes for a key set it could not read: an outage, never the caller's fault. */
const UNAVAILABLE_CODES: ReadonlySet<string> = new Set([
  "ERR_JWKS_TIMEOUT",
  "ERR_JWKS_INVALID",
  "ERR_JWK_INVALID",
  "ERR_JOSE_GENERIC",
]);

export interface UserTokenSettings {
  readonly secret: string | undefined;
  readonly jwksUrl: string | undefined;
  readonly issuer: string | undefined;
  readonly audience: string | undefined;
}

export interface UserTokens {
  /** The user's id, from the token's `sub`. */
  userOf(token: string): Promise<string>;
}

type Verify = (token: string, options: JWTVerifyOptions) => Promise<JWTPayload>;

function verifierOf({ secret, jwksUrl }: UserTokenSettings): Verify | null {
  if (secret !== undefined) {
    const key = new TextEncoder().encode(secret);
    return async (token, options) => {
      const algorithms = SECRET_ALGORITHMS;
      return (await jwtVerify(token, key, { ...options, algorithms })).payload;
    };
  }
  if (jwksUrl === undefined) return null;
  const keySet = createRemoteJWKSet(new URL(jwksUrl), JWKS_TIMING);
  return async (token, options) => {
    const algorithms = KEY_SET_ALGORITHMS;
    return (await jwtVerify(token, keySet, { ...options, algorithms })).payload;
  };
}

/** `null` when no key is set: then no function can ask for a user. */
export function createUserTokens(
  settings: UserTokenSettings,
): UserTokens | null {
  const verify = verifierOf(settings);
  if (verify === null) return null;
  const options = {
    issuer: settings.issuer,
    audience: settings.audience,
    clockTolerance: CLOCK_TOLERANCE_SECONDS,
    requiredClaims: ["exp", "sub"],
  };
  return {
    async userOf(token) {
      if (token.length > MAX_TOKEN_LENGTH) throw new AppError("unauthorized");
      try {
        const { sub } = await verify(token, options);
        if (typeof sub !== "string" || !USER_ID.test(sub))
          throw new AppError("unauthorized");
        return sub;
      } catch (error) {
        if (error instanceof AppError) throw error;
        const isRefusal =
          error instanceof errors.JOSEError &&
          !UNAVAILABLE_CODES.has(error.code);
        throw new AppError(isRefusal ? "unauthorized" : "unavailable");
      }
    },
  };
}
