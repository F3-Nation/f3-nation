import { Auth, createActionURL } from "@auth/core";
import { eq } from "drizzle-orm";
import NextAuth from "next-auth";
import type { Session } from "next-auth";

import { db } from "@acme/db/client";
import { users } from "@acme/db/schema/schema";

import { authConfig } from "./config";
import { logWarn } from "./logger";

export type { Session } from "next-auth";
export const { handlers, auth, signIn, signOut } = NextAuth(authConfig);

/**
 * The cookie is a signed token with no row behind it, so deleting an account
 * doesn't end its sessions by itself. A Development Mode cookie names no real
 * user, so it is accepted as it is. A failed lookup throws: treating it as a
 * missing user would sign people out whenever the database is unreachable.
 */
const accountStillExists = async (session: Session) => {
  if (session.devMode === true) return true;
  const userId = Number(session.id);
  if (!Number.isInteger(userId) || userId <= 0) return false;
  const [user] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return user !== undefined;
};

/**
 * Framework-agnostic cookie-session resolution for callers outside a Next.js
 * request scope (e.g. apps/api, which cannot use the no-arg `auth()` once it
 * leaves Next). Ports next-auth's own private `getSession`/`parseSessionResponse`
 * (headers() -> synthetic Request -> `Auth()` against this same authConfig) so
 * the resolved session has the same shape as `auth()`'s. Unlike `auth()`, it
 * resolves to null once the account has been deleted or merged away.
 *
 * Must be defined after `NextAuth(authConfig)` above: that call runs
 * `setEnvDefaults` on `authConfig` (fills in `secret`/`basePath`/`trustHost`
 * from env) as a side effect. `getSessionFromHeaders` is reachable only via
 * this module's default export path (`.`), and this module's body evaluates
 * top-to-bottom before any importer's code runs, so no caller can reach it
 * before `NextAuth(authConfig)` has. Do not re-export it from a subpath
 * entry (e.g. `./config`, `./lib/*`) without re-verifying this ordering.
 *
 * Read-only and non-rolling: any `Set-Cookie` headers Auth() would emit
 * (rolling JWT refresh, clearing an invalid session cookie) are not
 * propagated to the caller -- see the return statement below for why.
 */
export async function getSessionFromHeaders(
  headers: Headers,
): Promise<Session | null> {
  const trimmedProto =
    headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ?? "";
  const proto = trimmedProto.length > 0 ? trimmedProto : "https";
  // createActionURL reads x-forwarded-proto directly off `headers` and
  // ignores the `proto` param whenever the header is present, so the
  // normalized value above must also be reflected back onto the headers
  // passed in -- otherwise a comma-separated or whitespace-only header
  // (e.g. from a proxy chain) reaches `new URL()` unnormalized and throws.
  const normalizedHeaders = new Headers(headers);
  normalizedHeaders.set("x-forwarded-proto", proto);
  const url = createActionURL(
    "session",
    proto,
    normalizedHeaders,
    process.env,
    authConfig,
  );
  const request = new Request(url, {
    headers: { cookie: headers.get("cookie") ?? "" },
  });

  const response = await Auth(request, {
    ...authConfig,
    callbacks: {
      ...authConfig.callbacks,
      async session(...args) {
        // Unreachable with our current authConfig -- kept for parity in case
        // a future authConfig omits its own session callback or user field.
        const session = (await authConfig.callbacks?.session?.(...args)) ?? {
          ...args[0].session,
          expires:
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- next-auth's types don't match the adapter's runtime value
            args[0].session.expires?.toISOString?.() ?? args[0].session.expires,
        };
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- next-auth passes `user` or `token` depending on session strategy
        const user = args[0].user ?? args[0].token;
        return { user, ...session };
      },
    },
  });

  if (!response.ok) {
    logWarn("auth.session.non_ok_response", { status: response.status });
    return null;
  }
  // This request is a GET, so the jwt callback never sees trigger="update"
  // here; token roles are re-read from the database only for tokens minted
  // before the rolesVersion marker. The cookie re-sign is dropped below, so an
  // api-only client repeats that read until a map page load re-signs it.
  // Auth() may set Set-Cookie headers here (rolling JWT refresh, or clearing
  // an invalid session cookie) -- intentionally dropped. This function is
  // only used as an oRPC middleware authorization gate, which has no
  // Response object of its own to carry Set-Cookie back to the client.
  const session = (await response.json()) as Session | null;
  return session && (await accountStillExists(session)) ? session : null;
}
