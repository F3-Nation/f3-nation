import { MemoryRatelimiter } from "@orpc/experimental-ratelimit/memory";
import { oo } from "@orpc/openapi";
import { ORPCError, os } from "@orpc/server";
import type { RequestHeadersPluginContext } from "@orpc/server/plugins";
import { createRemoteJWKSet, decodeJwt, jwtVerify } from "jose";

import { createAccessTokenVerifier, SsoError } from "@f3nation/sso";

import type { Session } from "@acme/auth";
import { getSessionFromHeaders } from "@acme/auth";
import {
  and,
  eq,
  getUserRoles,
  gt,
  isNull,
  or,
  runWithAuditContext,
  schema,
  sql,
  toAuditUserId,
} from "@acme/db";
import type { AppDb } from "@acme/db/client";
import { db } from "@acme/db/client";
import { env } from "@acme/env";
import type { Permission } from "@acme/shared/app/permissions";
import { isServiceRole, roleHasPermission } from "@acme/shared/app/permissions";
import { isNationAdminFromSession } from "@acme/shared/app/role-checks";
import { getTrustedClientIp } from "@acme/shared/common/client-ip";
import { isDevelopment } from "@acme/shared/common/constants";
import { Client, Header } from "@acme/shared/common/enums";

import {
  ACT_FOR_USERS_ROLE,
  actingUserNotAllowed,
  delegationCoversRoot,
  parseActingUserId,
  resolveDelegatedSession,
} from "./acting-user";
import { checkHasPermissionsOnOrg } from "./check-has-role-on-org";
import { recordApiKeyUsage, statusFromError } from "./api-key-usage";
import { toAuditSource } from "./audit-source";
import { jwksFetchFailure } from "./jwks-failure";
import { logError, logInfo, logWarn } from "./logger";
import { providerIssuer } from "./provider-issuer";
import { getProxiedClientIp } from "./proxied-client-ip";
import { trustedClientIds } from "./trusted-client-ids";
import { trustedIssuers } from "./trusted-issuers";

type BaseContext = RequestHeadersPluginContext;

/**
 * Per-procedure settings, set with `.meta()`. `actsForUser: true` opts a
 * procedure in to delegated calls (an API key naming the acting F3 user,
 * ADR 0006); without it a request carrying the acting-user header is
 * refused. Never set it on API-key management or nation-admin procedures.
 *
 * `tier` is set by the two tiers that need no credential and never by a
 * route: `"public"` on `publicProcedure`, `"publicRead"` on
 * `publicReadProcedure`. Every other tier leaves it unset. Nothing reads it at
 * runtime; apps/api's OpenAPI test uses it to check each endpoint's documented
 * auth against the tier it was built on.
 */
interface ProcedureMeta {
  actsForUser?: boolean;
  tier?: "public" | "publicRead";
}

export interface Context extends BaseContext {
  session: Session | null;
  db: AppDb;
}

/**
 * Mock session used in local development when a request reaching
 * `protectedProcedure` carries no credential. It has no roles, and the
 * editor/admin tiers never receive it, so
 * `editorProcedure`/`adminProcedure`/`nationAdminProcedure` still reject an
 * unauthenticated request; those need a real credential locally (an API key
 * or a dev-mode sign-in). `publicReadProcedure` never receives it either, so
 * its anonymous branches run locally exactly as in production.
 */
const DEV_MOCK_SESSION_ID = 0;

/**
 * `session.id` of every API-key session. A key is not a person, so its session
 * names no user: this matches no `users` row, and each check that compares the
 * caller with a user id treats a key as nobody in particular.
 */
export const API_KEY_SESSION_USER_ID = -1;

const getDevMockSession = (): Session => ({
  id: DEV_MOCK_SESSION_ID,
  email: "dev@localhost",
  roles: [],
  user: {
    id: "0",
    email: "dev@localhost",
    name: "Dev User",
    roles: [],
  },
  expires: new Date(Date.now() + 1000 * 60 * 60 * 24 * 365).toISOString(),
});

/**
 * Whether an unauthenticated request may fall back to the dev mock session.
 * Every condition must hold, so a single mis-set variable on a deployed
 * service cannot turn anonymous requests into authenticated ones:
 * - `NODE_ENV` is exactly "development". This is `isDevelopment`, fixed when
 *   the module loads: nothing flips `NODE_ENV` at runtime, and a value fixed at
 *   boot cannot be changed into "development" later;
 * - `NEXT_PUBLIC_CHANNEL` is exactly "local". This is a strict `===` on the
 *   raw `process.env` value, not `@acme/env` validation (which is skipped under
 *   CI / `SKIP_ENV_VALIDATION`), so an unset or unknown channel fails closed.
 *   Deployed channels, staging included, never match, even where the value is
 *   frozen into a build;
 * - `ALLOW_DEV_MOCK_SESSION` is exactly "true". Only apps/api's `dev` script
 *   sets it; the Dockerfile and Cloud Run env never do. Run `pnpm dev` with
 *   `ALLOW_DEV_MOCK_SESSION=false` to exercise unauthenticated calls locally.
 */
const isDevMockSessionAllowed = (): boolean =>
  isDevelopment &&
  process.env.NEXT_PUBLIC_CHANNEL === "local" &&
  process.env.ALLOW_DEV_MOCK_SESSION === "true";

// Rate limit configuration
// WARNING: This is an in-memory rate limiter. In multi-instance deployments
// (k8s, serverless, etc.), each instance maintains separate counters.
// Effective limit = RATE_LIMIT_MAX_REQUESTS * number_of_instances.
// For true distributed rate limiting, use Redis/Upstash instead.
const RATE_LIMIT_WINDOW_MS = 60000; // 60 seconds
const RATE_LIMIT_MAX_REQUESTS = isDevelopment ? 10000 : 500;

// Keep expiry checks anchored to one canonical DB clock source to avoid
// app-server clock skew and cross-check inconsistencies.
const DB_NOW = sql`timezone('utc'::text, now())`;

// The OpenID Connect provider whose access tokens are accepted by issuer and
// audience: AUTH_ISSUER and F3_API_AUDIENCE. See ./provider-issuer. The
// verifier reads the provider's discovery document and keys on the first
// token that names this issuer, so the API starts even while the provider
// is unreachable.
const provider = providerIssuer(
  process.env.AUTH_ISSUER,
  process.env.F3_API_AUDIENCE,
);
const providerVerifier = provider
  ? createAccessTokenVerifier(provider)
  : undefined;

// The earlier auth servers whose access tokens are accepted:
// AUTH_TRUSTED_ISSUERS (auth2 until it is retired). See
// ./trusted-issuers. Read from process.env to avoid t3-env client/server
// type mismatch.
const authIssuers = trustedIssuers(process.env.AUTH_TRUSTED_ISSUERS);
// With no provider either, every bearer JWT is rejected, which in practice
// shows up only as API-key 401s (e.g. a local apps/api/.env from before these
// variables), so say so once at startup. A warning, not a throw: tests and
// API-key-only setups run without it.
if (authIssuers.length === 0 && !provider) {
  logWarn("api.auth.no_trusted_issuers", {
    message:
      "AUTH_ISSUER and AUTH_TRUSTED_ISSUERS are both empty, so no bearer JWT will be accepted. Set AUTH_ISSUER and F3_API_AUDIENCE, e.g. http://localhost:3008/api/auth and http://localhost:3001 locally.",
  });
}

// The first-party OAuth clients whose access tokens are accepted:
// AUTH_TRUSTED_CLIENT_IDS. See ./trusted-client-ids.
const authClientIds = trustedClientIds(process.env.AUTH_TRUSTED_CLIENT_IDS);
if (authIssuers.length > 0 && authClientIds.size === 0) {
  logWarn("api.auth.no_trusted_client_ids", {
    message:
      "AUTH_TRUSTED_CLIENT_IDS is empty, so no bearer JWT from an AUTH_TRUSTED_ISSUERS issuer will be accepted. Set it to the OAuth client ids of the apps that call the API with user tokens, e.g. f3-me-local,f3-admin-local locally.",
  });
}

// Cached JWKS fetcher per trusted issuer for JWT verification, keyed by the
// exact issuer string a token's `iss` must equal. jose caches each key set
// automatically after its first fetch.
const authJwksByIssuer = new Map(
  authIssuers.map((issuer) => [
    issuer,
    createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`)),
  ]),
);

const limiter = new MemoryRatelimiter({
  maxRequests: RATE_LIMIT_MAX_REQUESTS,
  window: RATE_LIMIT_WINDOW_MS,
});

/**
 * Extract the rate-limit key (client IP) from request headers.
 *
 * A request from the map or admin proxy carries the browser's IP with the
 * shared proxy secret; that IP is used only when the secret matches. Otherwise
 * this reads the x-forwarded-for entry our Cloud Run front end appended, never
 * the caller-supplied leftmost one; see getTrustedClientIp for why. x-real-ip
 * is only consulted when there is no x-forwarded-for at all (local dev — Cloud
 * Run always sets one).
 */
export const getClientIP = (headers: Headers | null): string =>
  getProxiedClientIp(headers, env.PROXY_CLIENT_IP_SECRET) ??
  getTrustedClientIp(headers) ??
  headers?.get("x-real-ip") ??
  "anonymous";

const base = os
  .$context<BaseContext>()
  .$meta<ProcedureMeta>({})
  .use(async ({ context, next, procedure }) => {
    // Refused before any other work, so a procedure that hasn't opted in is
    // never reached through delegation, whatever its tier.
    if (
      context.reqHeaders?.has(Header.ActingUser) &&
      procedure["~orpc"].meta.actsForUser !== true
    ) {
      throw actingUserNotAllowed(
        "This endpoint doesn't accept calls made on behalf of a user",
      );
    }

    const key = getClientIP(context.reqHeaders ?? null);

    const result = await limiter.limit(key);

    if (!result.success) {
      const retryAfterMs = result.reset
        ? result.reset - Date.now()
        : RATE_LIMIT_WINDOW_MS;
      throw new ORPCError("TOO_MANY_REQUESTS", {
        message: `Rate limit exceeded. Try again in ${Math.ceil(retryAfterMs / 1000)}s`,
      });
    }

    return next({ context });
  });

const withSessionAndDb = base.use(
  async ({ context, next, path, procedure }, input: unknown) => {
    const session = await getSession({ context });
    const newContext: Context = { ...context, session, db };
    const userId = toAuditUserId(session?.id);

    const finish = async <T>(run: () => T): Promise<Awaited<T>> => {
      const usage = {
        session,
        path,
        input,
        inputSchema: procedure["~orpc"].inputSchema,
      };
      try {
        const result = await run();
        recordApiKeyUsage({ ...usage, status: 200 });
        return result;
      } catch (err) {
        recordApiKeyUsage({ ...usage, status: statusFromError(err) });
        // Passed on unchanged: this only observes the outcome. The handler's
        // error reporter (`reportHandlerError` in apps/api) logs the original
        // once, and oRPC answers an untyped throw with a generic 500. Wrapping
        // it here would report every fault twice and hide the original from
        // that reporter.
        throw err;
      }
    };

    if (session?.delegation) {
      logInfo("api.auth.delegated_call", {
        apiKeyId: session.delegation.apiKeyId,
        actingUserId: session.id,
        procedure: path.join("."),
      });
      // The acting user made the change. `changed_via` stays empty: the calling
      // app is taken only from the key's own record, never from the client
      // header, and keys don't record an app yet.
      return finish(() =>
        runWithAuditContext({ userId, source: null }, () =>
          next({ context: newContext }),
        ),
      );
    }
    // An unmarked cookie for user 1 may be a person or a Development Mode login.
    const ambiguousLegacyIdentity =
      userId === 1 && session?.devMode === undefined;
    return finish(() =>
      runWithAuditContext(
        {
          userId:
            session?.apiKey || session?.devMode || ambiguousLegacyIdentity
              ? null
              : userId,
          source: toAuditSource(context.reqHeaders?.get(Header.Client)),
        },
        () => next({ context: newContext }),
      ),
    );
  },
);

/**
 * A middleware that does nothing at runtime and only sets the OpenAPI
 * `security` of every operation built on the tier that uses it, so the API
 * docs follow the tier: a procedure moved between tiers documents its auth
 * correctly without a hand-kept path list in apps/api/src/docs.ts. Tiers that
 * don't use it inherit the document-level requirement (a bearer token).
 * `bearerAuth` is the security scheme name docs.ts declares. A route that
 * sets its own `security` (through `.route({ spec })`) keeps it.
 */
const documentedSecurity = (security: Record<string, string[]>[]) =>
  oo.spec(
    os.$context<BaseContext>().middleware(({ next }) => next()),
    (operation) => ({ ...operation, security: operation.security ?? security }),
  );

/** No credential is read: the docs show the operation needs no token. */
export const publicProcedure = base
  .use(documentedSecurity([]))
  .meta({ tier: "public" });

/**
 * No credential required — session is resolved if present (so a signed-in
 * caller's identity is still available to handlers) but never asserted.
 * Mostly for reads (the map's public browse/search surface); the one write
 * on this tier (`map.submitFeedback`) derives nothing from `ctx.session`, so
 * anonymity doesn't change what it's allowed to do. Use only for endpoints
 * whose response — or, for a write, whose effect — is safe for an anonymous
 * caller; see the procedure-tier table in docs/AI_DEVELOPMENT_GUIDE.md before
 * adding an endpoint here. `protectedProcedure` remains the default for anything that
 * requires a real credential.
 *
 * The docs mark the bearer token optional (`[{}, { bearerAuth: [] }]`): the
 * empty requirement means a call without one is accepted, and a key or
 * session may widen what comes back.
 */
export const publicReadProcedure = withSessionAndDb
  .use(documentedSecurity([{}, { bearerAuth: [] }]))
  .meta({ tier: "publicRead" });

const hasBearerToken = (headers?: Headers | null): boolean => {
  const authHeader =
    headers?.get(Header.Authorization) ??
    headers?.get(Header.Authorization.toLowerCase());
  return authHeader?.toLowerCase().startsWith("bearer ") ?? false;
};

export const protectedProcedure = withSessionAndDb.use(({ context, next }) => {
  if (!context.session?.user) {
    // A bearer token was supplied but failed to resolve to a session (bad
    // JWT, or an API key that doesn't match any row) — that's a rejected
    // credential, not "no credential", so the dev mock must not mask it.
    if (!hasBearerToken(context.reqHeaders) && isDevMockSessionAllowed()) {
      // Logged on every issuance, so an unexpected one shows up in the logs.
      logWarn("api.auth.dev_mock_session_issued");
      return next({ context: { ...context, session: getDevMockSession() } });
    }
    throw new ORPCError("UNAUTHORIZED");
  }
  return next({ context });
});

/** Personal self-service requires a user session or Auth access token. */
export const personalUserProcedure = protectedProcedure.use(
  ({ context, next }) => {
    // The dev mock session is not a person: `/me` handlers act on
    // `ctx.session.id`, so never let it reach them.
    if (context.session!.id === DEV_MOCK_SESSION_ID) {
      throw new ORPCError("UNAUTHORIZED", {
        message: "Sign in with your user account to access this endpoint.",
      });
    }
    // `apiKey` is only set on the result of `getSession` when auth fell
    // through session/JWT resolution to an API-key lookup — never for a
    // real user session or Auth access token. A delegated call acts on the
    // acting user's own record, which needs the grant on the root org.
    if (
      context.session!.apiKey &&
      !(context.session!.delegation && delegationCoversRoot(context.session))
    ) {
      logWarn("api.auth.personal_endpoint_api_key_denied", {
        apiKeyId: context.session!.apiKey.id,
      });
      throw new ORPCError("UNAUTHORIZED", {
        message: "Sign in with your user account to access this endpoint.",
      });
    }
    return next({ context });
  },
);

export const editorProcedure = withSessionAndDb.use(({ context, next }) => {
  const isEditorOrAdmin = context.session?.roles?.some((r) =>
    ["editor", "admin"].includes(r.roleName),
  );
  if (!isEditorOrAdmin) {
    throw new ORPCError("UNAUTHORIZED");
  }
  return next({ context });
});

export const adminProcedure = withSessionAndDb.use(({ context, next }) => {
  const isAdmin = context.session?.roles?.some((r) => r.roleName === "admin");
  if (!isAdmin) {
    throw new ORPCError("UNAUTHORIZED");
  }
  return next({ context });
});

/**
 * Declares the permissions an endpoint needs, in one place:
 *
 * - The handler gets `context.assertPermissionsOnOrg(orgId)`, which throws
 *   `UNAUTHORIZED` unless the caller has every one of them on that org (or an
 *   ancestor). The handler must call it with the org it acts on. Inside a
 *   transaction, pass the transaction too, so the check doesn't wait for a
 *   second connection while this one holds locks.
 * - Before the handler runs, the caller must have each permission on at
 *   least one org. Without this, a handler that forgot the org check would be
 *   open to every signed-in caller; with it, only to callers who hold the
 *   permissions somewhere. It needs no query.
 * - The endpoint's OpenAPI entry lists them, so the API docs do too: a line
 *   appended to the description, and an `x-required-permissions` extension
 *   holding the permission names.
 */
export const permissionProcedure = (
  ...permissions: [Permission, ...Permission[]]
) => {
  // An empty list would make the gate below pass every caller.
  if ((permissions as readonly Permission[]).length === 0) {
    throw new Error("permissionProcedure needs at least one permission");
  }
  return withSessionAndDb.use(
    oo.spec(
      os.$context<Context>().middleware(({ context, next }) => {
        const { session, db } = context;
        const needed =
          permissions.length > 1 ? "these permissions" : "this permission";
        const displayNames = permissions
          .map(({ displayName }) => displayName)
          .join(", ");
        const hasEachSomewhere = permissions.every((permission) =>
          session?.roles?.some((r) =>
            roleHasPermission(r.roleName, permission),
          ),
        );
        if (!hasEachSomewhere) {
          throw new ORPCError("UNAUTHORIZED", {
            message: `This action needs ${needed}: ${displayNames}`,
          });
        }
        const assertPermissionsOnOrg = async (
          orgId: number,
          executor: Pick<Context["db"], "execute"> = db,
        ) => {
          if (
            !(await checkHasPermissionsOnOrg({
              session,
              db: executor,
              orgId,
              permissions,
            }))
          ) {
            throw new ORPCError("UNAUTHORIZED", {
              message: `This action needs ${needed} on the org: ${displayNames}`,
            });
          }
        };
        return next({ context: { assertPermissionsOnOrg } });
      }),
      (operation) => ({
        ...operation,
        description: [
          operation.description,
          `**Required ${permissions.length > 1 ? "permissions" : "permission"}:** ${permissions
            .map(({ displayName, name }) => `${displayName} (\`${name}\`)`)
            .join(", ")} on the org the request acts on.`,
        ]
          .filter(Boolean)
          .join("\n\n"),
        "x-required-permissions": permissions.map(({ name }) => name),
      }),
    ),
  );
};

/**
 * Admin endpoints that must not be driven by an API key, e.g. minting or
 * revoking keys: a key could otherwise create long-lived keys that outlive it.
 */
export const userSessionAdminProcedure = adminProcedure.use(
  ({ context, next }) => {
    if (context.session!.apiKey) {
      logWarn("api.auth.api_key_management_denied", {
        apiKeyId: context.session!.apiKey.id,
      });
      throw new ORPCError("UNAUTHORIZED", {
        message: "Sign in with your user account to manage API keys.",
      });
    }
    return next({ context });
  },
);

/**
 * Allows either SUPER_ADMIN_API_KEY (x-api-key header) OR authenticated session
 * with nation admin role. Used for the revalidate endpoint.
 */
export const revalidateAuthProcedure = withSessionAndDb.use(
  ({ context, next }) => {
    const apiKey = context.reqHeaders?.get("x-api-key") ?? "";
    if (env.SUPER_ADMIN_API_KEY && apiKey === env.SUPER_ADMIN_API_KEY) {
      return next({ context });
    }

    // No valid API key - require session with nation admin role
    if (!context.session?.user) {
      throw new ORPCError("UNAUTHORIZED");
    }

    if (!isNationAdminFromSession(context.session)) {
      throw new ORPCError("UNAUTHORIZED", {
        message: "You are not authorized to revalidate this Nation",
      });
    }

    return next({ context });
  },
);

export const nationAdminProcedure = withSessionAndDb.use(
  ({ context, next }) => {
    // Nation-admin actions are never taken on a user's behalf, even if a
    // procedure on this tier opts in by mistake.
    if (context.session?.delegation) {
      throw actingUserNotAllowed(
        "Nation admin endpoints don't accept calls made on behalf of a user",
      );
    }
    if (!isNationAdminFromSession(context.session)) {
      throw new ORPCError("UNAUTHORIZED", {
        message: "This action requires F3 Nation admin privileges",
      });
    }
    return next({ context });
  },
);

const getSession = async ({ context }: { context: BaseContext }) => {
  let session: Session | null = null;
  // Read once: a header that is present but empty still names no valid user
  // and is refused, never treated as absent.
  const actingUserHeader = context.reqHeaders?.get(Header.ActingUser) ?? null;
  const refuseActingUserWith = (credential: string) => {
    if (actingUserHeader !== null) {
      throw actingUserNotAllowed(
        `The acting-user-id header is accepted only with an API key that may act for users, not with ${credential}`,
      );
    }
  };

  // Skip session resolution for SSG requests to allow static generation.
  // The SSG client sends no credential, so SSG calls are anonymous and may
  // only target publicProcedure or publicReadProcedure endpoints.
  const isSSGRequest =
    context.reqHeaders?.get(Header.Client) === Client.ORPC_SSG;
  if (!isSSGRequest) {
    session = await getSessionFromHeaders(context.reqHeaders ?? new Headers());
    if (session) {
      refuseActingUserWith("a signed-in session");
      return session;
    }
  }

  // Extract bearer token from Authorization header
  const authHeader =
    context.reqHeaders?.get(Header.Authorization) ??
    context.reqHeaders?.get(Header.Authorization.toLowerCase());

  let bearerToken: string | null = null;
  if (authHeader?.toLowerCase().startsWith("bearer ")) {
    bearerToken = authHeader.slice(7).trim();
  }

  // No session or bearer token provided
  if (!bearerToken) {
    refuseActingUserWith("no credential");
    return null;
  }

  // -----------------------------------------------------------------------
  // Try f3-nation-auth JWT (RS256, verified via remote JWKS)
  // -----------------------------------------------------------------------
  session = await getSessionFromJWT(bearerToken);
  if (session) {
    refuseActingUserWith("a user access token");
    return session;
  }

  // -----------------------------------------------------------------------
  // Try API key auth (Scalar, scripts, custom apps)
  // -----------------------------------------------------------------------
  const appClient = context.reqHeaders?.get(Header.Client);

  if (!appClient) {
    throw new ORPCError("UNAUTHORIZED", {
      message:
        "Invalid or expired bearer token. Or, if using API Key auth, ensure the 'client' header is set.",
    });
  }

  const [apiKeyRecord] = await db
    .select({
      apiKeyId: schema.apiKeys.id,
      ownerId: schema.apiKeys.ownerId,
      apiKey: schema.apiKeys.key,
      name: schema.apiKeys.name,
      revokedAt: schema.apiKeys.revokedAt,
      expiresAt: schema.apiKeys.expiresAt,
    })
    .from(schema.apiKeys)
    .innerJoin(schema.users, eq(schema.users.id, schema.apiKeys.ownerId))
    .where(
      and(
        eq(schema.apiKeys.key, bearerToken),
        isNull(schema.apiKeys.revokedAt),
        or(
          isNull(schema.apiKeys.expiresAt),
          gt(schema.apiKeys.expiresAt, DB_NOW),
        ),
      ),
    );

  if (!apiKeyRecord) {
    logWarn("api.auth.api_key_not_found", {
      apiKey: `${bearerToken.slice(0, 4)}...${bearerToken.slice(-4)}`,
      appClient,
    });
    refuseActingUserWith("an unknown API key");
    return null;
  }

  // Get orgs and roles associated with this API key via join table
  const grants = await db
    .select({
      orgId: schema.orgs.id,
      orgName: schema.orgs.name,
      roleName: schema.roles.name,
    })
    .from(schema.rolesXApiKeysXOrg)
    .innerJoin(schema.orgs, eq(schema.orgs.id, schema.rolesXApiKeysXOrg.orgId))
    .innerJoin(
      schema.roles,
      eq(schema.roles.id, schema.rolesXApiKeysXOrg.roleId),
    )
    .where(eq(schema.rolesXApiKeysXOrg.apiKeyId, apiKeyRecord.apiKeyId));

  const apiKeyInfo = (orgIds: number[]) => ({
    id: apiKeyRecord.apiKeyId,
    key: `${apiKeyRecord.apiKey.slice(0, 4)}...${apiKeyRecord.apiKey.slice(-4)}`,
    ownerId: apiKeyRecord.ownerId,
    revokedAt: apiKeyRecord.revokedAt,
    expiresAt: apiKeyRecord.expiresAt,
    orgIds,
  });

  if (actingUserHeader !== null) {
    // Compared in TypeScript, never as an enum literal in SQL, so a database
    // without the role yet still serves every other key.
    const scopeOrgIds = [
      ...new Set(
        grants
          .filter((grant) => grant.roleName === ACT_FOR_USERS_ROLE)
          .map((grant) => grant.orgId),
      ),
    ];
    if (scopeOrgIds.length === 0) {
      logWarn("api.auth.acting_user_without_grant", {
        apiKeyId: apiKeyRecord.apiKeyId,
        appClient,
      });
      throw actingUserNotAllowed("This API key may not act for users");
    }
    // The key's own grants add nothing to a delegated call: the session holds
    // only the acting user's roles, narrowed to the delegation's scope.
    return resolveDelegatedSession({
      db,
      actingUserId: parseActingUserId(actingUserHeader),
      apiKey: apiKeyInfo(scopeOrgIds),
      scopeOrgIds,
    });
  }

  // editor and admin authorize what their permissions allow. A service role
  // authorizes only its own endpoints. Any other role name on a key is ignored.
  const authorizing = grants.filter(
    (grant) => grant.roleName === "editor" || grant.roleName === "admin",
  );
  const serviceGrants = grants.filter((grant) => isServiceRole(grant.roleName));
  const orgRoles = [...authorizing, ...serviceGrants];

  // A key with none of those grants authorizes nothing, so it resolves to no
  // session and its caller is treated as anonymous. A session with `user` set
  // would pass `protectedProcedure` and see the fields reads hide from
  // anonymous callers. A key that holds only service roles keeps them (so
  // their endpoints can see them) and leaves `user` unset.
  if (orgRoles.length === 0) {
    logInfo("api.auth.api_key_without_roles", {
      apiKeyId: apiKeyRecord.apiKeyId,
      appClient,
    });
    return null;
  }

  const roles = orgRoles.map((or) => ({
    orgId: or.orgId,
    orgName: or.orgName,
    roleName: or.roleName,
  }));

  // The key acts only through its own role grants, never as its owner:
  // `ownerId` records whose key it is, but the session carries no user id or
  // email, so nothing that reads the caller's identity gets the owner.
  session = {
    id: API_KEY_SESSION_USER_ID,
    email: undefined,
    roles,
    ...(authorizing.length > 0
      ? { user: { name: apiKeyRecord.name, roles } }
      : {}),
    apiKey: apiKeyInfo(orgRoles.map((or) => or.orgId)),
    expires: new Date(Date.now() + 1000 * 60 * 60 * 24 * 30).toISOString(),
  };
  return session;
};

/**
 * Resolve a session from an RS256 JWT access token, then fetch the user's
 * roles from roles_x_users_x_org.
 *
 * The token's unverified `iss` only picks how it is verified: a token naming
 * AUTH_ISSUER goes to the provider's verifier (getSessionFromProviderToken),
 * and any other issuer must be in AUTH_TRUSTED_ISSUERS. Each path then
 * requires that same issuer in the verified token. An issuer that is neither
 * is rejected before any key set is fetched, so a token can't make this
 * service fetch keys from a URL it chose.
 */
async function getSessionFromJWT(token: string): Promise<Session | null> {
  if (!providerVerifier && authJwksByIssuer.size === 0) return null;

  let claimedIssuer: unknown;
  try {
    claimedIssuer = decodeJwt(token).iss;
  } catch {
    // Not a JWT (e.g. an API key, which is tried here first) — expected.
    return null;
  }
  // decodeJwt doesn't check claim types, so a non-string `iss` is possible.
  const issuer = typeof claimedIssuer === "string" ? claimedIssuer : undefined;
  if (providerVerifier && issuer === provider?.issuer) {
    return getSessionFromProviderToken(token, providerVerifier);
  }
  return getSessionFromTrustedIssuerToken(token, issuer);
}

/**
 * The OpenID Connect provider's path. A token passes when its issuer, RS256
 * signature (a key at the discovery document's `jwks_uri`), `exp` and `aud`
 * (F3_API_AUDIENCE) are valid; see `createAccessTokenVerifier`. The provider
 * gives a token with this `aud` only to clients linked to the API resource,
 * so there is no client allowlist here, and an ID token is refused because
 * its `aud` is a client id.
 */
async function getSessionFromProviderToken(
  token: string,
  verifier: ReturnType<typeof createAccessTokenVerifier>,
): Promise<Session | null> {
  let verified;
  try {
    verified = await verifier.verify(token);
  } catch (err) {
    // A refused or expired token is caller-caused and stays silent, as on
    // the trusted-issuer path. Failing to read the provider's discovery
    // document or keys fails every provider token, so it is reported. The
    // verifier reports a key set that isn't one (jose's ERR_JWKS_INVALID) as
    // a refused token, so its cause is classified too.
    const reason = !(err instanceof SsoError)
      ? "unexpected_error"
      : err.code === "jwks_unavailable"
        ? err.message
        : jwksFetchFailure(err.cause);
    if (reason) {
      logError(
        "api.auth.jwks_unavailable",
        { issuer: provider?.issuer, reason },
        err,
      );
    }
    return null;
  }
  return sessionForUser(verified.sub, verified.exp);
}

/**
 * The AUTH_TRUSTED_ISSUERS path: verifies the signature against
 * `<issuer>/.well-known/jwks.json` for the trusted issuer the token names,
 * then requires `token_use: "access"` and a `client_id` in
 * AUTH_TRUSTED_CLIENT_IDS. Returns null if the issuer isn't trusted, the
 * token is invalid or expired, or either claim check fails.
 */
async function getSessionFromTrustedIssuerToken(
  token: string,
  issuer: string | undefined,
): Promise<Session | null> {
  const authJwks = issuer ? authJwksByIssuer.get(issuer) : undefined;
  if (!issuer || !authJwks) {
    // A well-formed JWT from an issuer that isn't trusted. During an issuer
    // cutover this usually means the trusted list is misconfigured, so it is
    // logged rather than disappearing into the API-key fallback's 401.
    logWarn("api.auth.issuer_not_trusted", {
      issuer: issuer?.slice(0, 200) ?? null,
    });
    return null;
  }

  let payload;
  try {
    const result = await jwtVerify(token, authJwks, {
      issuer,
      algorithms: ["RS256"],
      // jose only checks exp when it's present; both auth servers always set
      // it, so a token without one is never legitimate.
      requiredClaims: ["exp"],
    });
    payload = result.payload;
  } catch (err) {
    // Any bearer is tried as a JWT first, so ordinary failures (an API key,
    // an expired token, an unknown key id) are expected and stay silent.
    // Failing to fetch the signing keys fails every JWT request, so it is
    // reported rather than disappearing into 401s.
    const reason = jwksFetchFailure(err);
    if (reason) {
      logError("api.auth.jwks_unavailable", { issuer, reason }, err);
    }
    return null;
  }

  // ID Tokens share this issuer's signing key and protected header with
  // access tokens, so signature + issuer alone doesn't tell them apart —
  // without this check, an ID Token (meant to be safe to expose to
  // client-side code, id_token_hint query strings, and logs) would work
  // as a fully privileged API credential here.
  if (payload.token_use !== "access") return null;

  // A trusted issuer signs access tokens for every registered OAuth client,
  // third-party apps included. Without this check, any app a user signs in
  // to could call the API as that user, with their roles.
  const clientId = payload.client_id;
  if (typeof clientId !== "string" || !authClientIds.has(clientId)) {
    logWarn("api.auth.client_not_trusted", {
      clientId: typeof clientId === "string" ? clientId.slice(0, 200) : null,
    });
    return null;
  }

  return sessionForUser(payload.sub, payload.exp ?? 0);
}

/**
 * The session for a verified access token's subject: the user's current
 * email and F3 name and their roles, read from the database. Null when `sub`
 * isn't a user id, names no user, or names a user who isn't active, so a
 * deactivated user's token stops working right away rather than at `exp`.
 */
async function sessionForUser(
  sub: string | undefined,
  exp: number,
): Promise<Session | null> {
  const userId = Number(sub);
  if (!Number.isSafeInteger(userId) || userId <= 0) return null;

  // Look up the user to get their current email and f3Name
  const [user] = await db
    .select({
      id: schema.users.id,
      email: schema.users.email,
      f3Name: schema.users.f3Name,
      status: schema.users.status,
    })
    .from(schema.users)
    .where(eq(schema.users.id, userId))
    .limit(1);

  if (user?.status !== "active") return null;

  const userRoles = await getUserRoles(db, userId);

  const roles = userRoles.map((r) => ({
    orgId: r.orgId,
    orgName: r.orgName,
    roleName: r.roleName,
  }));

  return {
    id: user.id,
    // Trusted access-token issuers do not use the cookie Development Mode provider.
    devMode: false,
    email: user.email,
    roles,
    user: {
      id: user.id.toString(),
      email: user.email,
      name: user.f3Name ?? undefined,
      roles,
    },
    expires: new Date(exp * 1000).toISOString(),
  };
}
