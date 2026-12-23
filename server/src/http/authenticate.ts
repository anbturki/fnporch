import { createHash, timingSafeEqual } from "node:crypto";
import { ACCESS, type Access } from "../constants";
import { AppError } from "../errors";
import type { UserTokens } from "./user-tokens";

const BEARER = /^Bearer +(\S+)$/i;

export interface AuthenticationDeps {
  readonly adminKey: string;
  readonly callKey: string | undefined;
  readonly userTokens: UserTokens | null;
}

export interface Caller {
  /** `null` unless the function asks for a signed-in user. */
  readonly userId: string | null;
  /** The header holds one of this server's own keys somewhere, which no function may see. */
  readonly carriesServerKey: boolean;
}

const digestOf = (text: string) => createHash("sha256").update(text).digest();

function tokenOf(request: Request): string | null {
  const header = request.headers.get("authorization");
  return header?.match(BEARER)?.[1] ?? null;
}

export function createAuthentication(deps: AuthenticationDeps) {
  const adminDigest = digestOf(deps.adminKey);
  const callDigest = deps.callKey === undefined ? null : digestOf(deps.callKey);

  const isAdminKey = (token: string) =>
    timingSafeEqual(digestOf(token), adminDigest);
  const isCallKey = (token: string) =>
    callDigest !== null && timingSafeEqual(digestOf(token), callDigest);
  const isServerKey = (token: string) => isAdminKey(token) || isCallKey(token);

  return {
    requireAdmin(request: Request): void {
      const token = tokenOf(request);
      if (token === null || !isAdminKey(token)) {
        throw new AppError("unauthorized");
      }
    },

    async callerOf(request: Request, access: Access): Promise<Caller> {
      const token = tokenOf(request);
      const header = request.headers.get("authorization") ?? "";
      const carriesServerKey = header.split(/[\s,]+/).some(isServerKey);
      switch (access) {
        case ACCESS.public:
          return { userId: null, carriesServerKey };
        case ACCESS.key:
          if (token === null || !isServerKey(token))
            throw new AppError("unauthorized");
          return { userId: null, carriesServerKey };
        case ACCESS.user: {
          if (token === null || carriesServerKey || deps.userTokens === null) {
            throw new AppError("unauthorized");
          }
          const userId = await deps.userTokens.userOf(token);
          return { userId, carriesServerKey };
        }
      }
    },
  };
}

export type Authentication = ReturnType<typeof createAuthentication>;
