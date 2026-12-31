/**
 * The OpenID Connect provider's Better Auth options (ADR 0009), built from
 * injected dependencies so tests can run the real configuration against the
 * test database. `~/lib/auth` builds the app's instance from the environment.
 *
 * Everything is Better Auth's default except the settings below, each listed
 * with its reason in the auth spec (docs/specs/sso.md, "Deviations").
 */
import type { BetterAuthOptions } from "better-auth";
import { oauthProvider } from "@better-auth/oauth-provider";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { emailOTP } from "better-auth/plugins/email-otp";
import { jwt } from "better-auth/plugins/jwt";

import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

import { betterAuthSchema, eq, lte, or, sql } from "@acme/db";

type AuthDb = PostgresJsDatabase<Record<string, unknown>>;

export interface AuthOptionsInput {
  db: AuthDb;
  baseURL: string;
  secret: string;
  /**
   * F3_API_AUDIENCE: the API's resource identifier. Required, except while
   * `next build` loads the routes with env validation skipped.
   */
  apiAudience: string | undefined;
  /**
   * True only during `next build`, which constructs the provider once
   * without its environment. Then a missing apiAudience is allowed.
   */
  building?: boolean;
  /** Delivers an emailed sign-in code. */
  sendSignInCode: (email: string, code: string) => Promise<void>;
  /** Accept plain-http localhost redirect URIs (local development only). */
  allowLocalhostRedirects: boolean;
  logger?: BetterAuthOptions["logger"];
}

/** Paths Better Auth answers with 404. */
const DISABLED_PATHS = [
  // Email-code routes nothing uses. There are no passwords, so each would
  // only email a code to any address someone types.
  "/email-otp/request-password-reset",
  "/forget-password/email-otp",
  "/email-otp/request-email-change",
  // Would let any signed-in user set their own F3 name (`name`) or an
  // arbitrary avatar URL (`image`), skipping onboarding's validation and Me.
  "/update-user",
  // The jwt plugin's session-to-JWT endpoint. It would hand any signed-in
  // browser a token signed with the access tokens' key; apps get tokens only
  // from /oauth2/token.
  "/token",
];

/**
 * Hops that may append themselves to X-Forwarded-For after the client's own
 * address. Cloud Run's front end appends the client address it saw and
 * nothing after it. Without this, Better Auth trusts the header only when it
 * holds a single entry, so any caller that sends its own makes a longer chain
 * and lands in one shared rate-limit bucket that anyone can fill.
 */
const TRUSTED_PROXIES = ["127.0.0.1", "::1"];

/**
 * Codes emailed to one address, across every IP, per window. emailOTP limits
 * sends per IP only, and each new code brings a fresh guess budget.
 */
export const CODE_SENDS_PER_ADDRESS = 5;
const CODE_SEND_WINDOW_MS = 60 * 60 * 1000;

const SEND_CODE_PATH = "/email-otp/send-verification-otp";
const AUTHORIZE_PATHS = new Set([
  "/oauth2/authorize",
  "/oauth2/continue",
  "/oauth2/consent",
]);

async function readUser(db: AuthDb, userId: number) {
  const [row] = await db
    .select({
      status: betterAuthSchema.users.status,
      meta: betterAuthSchema.users.meta,
    })
    .from(betterAuthSchema.users)
    .where(eq(betterAuthSchema.users.id, userId));
  return row;
}

/** True while `users.meta` has no `onboarding_completed` timestamp. */
async function needsOnboarding(
  db: AuthDb,
  userId: string | number,
): Promise<boolean> {
  const row = await readUser(db, Number(userId));
  return !row?.meta?.onboarding_completed;
}

export function buildAuthOptions(input: AuthOptionsInput) {
  const { db } = input;
  if (!input.apiAudience && !input.building) {
    throw new Error("F3_API_AUDIENCE is not set");
  }

  return {
    baseURL: input.baseURL,
    secret: input.secret,
    database: drizzleAdapter(db, { provider: "pg", schema: betterAuthSchema }),
    disabledPaths: DISABLED_PATHS,
    advanced: {
      database: { generateId: "serial" },
      ipAddress: { trustedProxies: TRUSTED_PROXIES },
    },
    user: {
      modelName: "users",
      fields: {
        name: "f3Name",
        image: "avatarUrl",
        emailVerified: "isEmailVerified",
        createdAt: "created",
        updatedAt: "updated",
      },
      additionalFields: { status: { type: "string", input: false } },
    },
    rateLimit: { storage: "database" },
    logger: input.logger,
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === SEND_CODE_PATH) {
          await countCodeSend(db, ctx);
        } else if (AUTHORIZE_PATHS.has(ctx.path)) {
          await endInactiveUsersSession(ctx);
        }
      }),
    },
    databaseHooks: {
      session: {
        create: {
          // No provider session for a user who is not active.
          before: async (session: { userId: string | number }) => {
            const row = await readUser(db, Number(session.userId));
            if (row?.status !== "active") {
              throw new APIError("FORBIDDEN", {
                message: "This account is not active.",
              });
            }
          },
        },
      },
    },
    plugins: [
      emailOTP({
        // A database read must not reveal a usable code.
        storeOTP: "hashed",
        sendVerificationOTP: ({ email, otp }) =>
          input.sendSignInCode(email, otp),
      }),
      jwt({
        jwks: { keyPairConfig: { alg: "RS256" } },
        // Same reason as "/token" in DISABLED_PATHS: no session JWT in a
        // `set-auth-jwt` header on /get-session.
        disableSettingJwtHeader: true,
      }),
      oauthProvider({
        loginPage: "/sign-in",
        consentPage: "/consent",
        signup: {
          page: "/onboarding",
          shouldRedirect: ({ user }) => needsOnboarding(db, user.id),
        },
        resources: input.apiAudience ? [input.apiAudience] : [],
        // No machine-to-machine tokens: every token is issued for a person.
        grantTypes: ["authorization_code", "refresh_token"],
        // OpenID Connect only: refuse an authorize request that doesn't ask
        // for `openid`. Without this, a request with no scope is granted every
        // scope the client is registered for, offline_access included.
        requireOpenId: true,
        // Refuses tokens for a user who is not active, on every grant. A
        // native app's offline_access refresh token isn't tied to the session
        // that endInactiveUsersSession ends, and the plugin's refresh grant
        // doesn't read the user's status. Runs before any token is created,
        // so the refresh token isn't rotated and works again if the user is
        // reactivated.
        customTokenResponseFields: ({ user }) => {
          if (user && user.status !== "active") {
            throw new APIError("BAD_REQUEST", {
              error: "invalid_grant",
              error_description: "This account is not active.",
            });
          }
          return {};
        },
        // Nobody manages clients through the plugin's endpoints yet; the
        // OAuth Clients page replaces this with a nation-admin check.
        clientPrivileges: () => false,
        allowInsecureRedirectUri: input.allowLocalhostRedirects
          ? (url: URL) => url.hostname === "localhost"
          : undefined,
      }),
    ],
  } satisfies BetterAuthOptions;
}

type HookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

/**
 * Counts a code send against its address and refuses it with 429 once the
 * address has had CODE_SENDS_PER_ADDRESS codes in the window. Uses Better
 * Auth's own rate-limit table, keyed by address instead of IP and path. One
 * upsert claims the slot, so parallel sends can't both take the last one.
 */
async function countCodeSend(db: AuthDb, ctx: HookContext) {
  const body = ctx.body as { email?: unknown } | undefined;
  if (typeof body?.email !== "string") return;
  const key = `code-send:${body.email.trim().toLowerCase()}`;
  const now = Date.now();
  const table = betterAuthSchema.rateLimit;
  const windowClosed = lte(table.lastRequest, now - CODE_SEND_WINDOW_MS);
  const claimed = await db
    .insert(table)
    .values({ key, count: 1, lastRequest: now })
    .onConflictDoUpdate({
      target: table.key,
      set: {
        count: sql`CASE WHEN ${windowClosed} THEN 1 ELSE ${table.count} + 1 END`,
        lastRequest: sql`CASE WHEN ${windowClosed} THEN ${now} ELSE ${table.lastRequest} END`,
      },
      setWhere: or(
        windowClosed,
        sql`${table.count} < ${CODE_SENDS_PER_ADDRESS}`,
      ),
    })
    .returning({ count: table.count });
  if (claimed.length === 0) {
    throw new APIError("TOO_MANY_REQUESTS", {
      message: "Too many codes sent to this address. Try again later.",
    });
  }
}

/**
 * A user marked inactive keeps any provider session they already had, and
 * the session hook above only runs when one is created. On every
 * authorization step, end such a user's sessions so the request continues as
 * signed out: a sign-in prompt, or `login_required` for `prompt=none`.
 */
async function endInactiveUsersSession(ctx: HookContext) {
  const session = await getSessionFromCtx(ctx);
  if (!session) return;
  const status = (session.user as { status?: unknown }).status;
  if (status === "active") return;
  await ctx.context.internalAdapter.deleteUserSessions(String(session.user.id));
  ctx.context.session = null;
}
