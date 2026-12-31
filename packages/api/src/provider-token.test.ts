/**
 * Access tokens from the OpenID Connect provider (AUTH_ISSUER), accepted by
 * issuer and audience (F3_API_AUDIENCE), verified end to end through
 * shared.ts.
 *
 * shared.ts builds its verifiers at import time, so each case stubs the env
 * and re-imports it. Signature, issuer, audience and expiry checks are real;
 * only the network is replaced, by a `fetch` stub that serves the provider's
 * discovery document and keys and records each URL it was asked for.
 */
import { randomUUID } from "node:crypto";
import type * as ApiLogger from "./logger";
import { createRouterClient } from "@orpc/server";
import type { JWK } from "jose";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { and, eq, schema } from "@acme/db";
import { db } from "@acme/db/client";

const ORIGIN = "https://auth.example.test";
const ISSUER = `${ORIGIN}/api/auth`;
// Not under the issuer, so a verifier that computed the path instead of
// reading discovery would miss it.
const JWKS_URI = `${ORIGIN}/keys/provider-jwks`;
const DISCOVERY = `${ISSUER}/.well-known/openid-configuration`;
const AUDIENCE = "https://api.example.test";
const AUTH2 = "https://auth2.example.test";
const AUTH2_JWKS = `${AUTH2}/.well-known/jwks.json`;
const FIRST_PARTY = "f3-me-test";
const KID = "provider-key-1";

const mocks = vi.hoisted(() => ({
  limit: vi.fn(),
  requested: [] as string[],
  // URL -> JSON body; a URL that isn't here answers 404.
  responses: new Map<string, unknown>(),
}));

// A rejected token falls through to the API-key lookup, which warns; mute it.
vi.mock("./logger", async (importOriginal) => ({
  ...(await importOriginal<typeof ApiLogger>()),
  logWarn: vi.fn(),
  logError: vi.fn(),
}));
vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: mocks.limit };
  }),
}));
// No cookie session, so only the bearer token can authenticate.
vi.mock("@acme/auth", () => ({
  getSessionFromHeaders: vi.fn(() => Promise.resolve(null)),
}));

const fakeFetch = (input: RequestInfo | URL): Promise<Response> => {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  mocks.requested.push(url);
  const body = mocks.responses.get(url);
  return Promise.resolve(
    body === undefined
      ? new Response("not found", { status: 404 })
      : Response.json(body),
  );
};

async function loadClient(env: {
  issuer?: string;
  audience?: string;
  trusted?: string;
}) {
  vi.stubEnv("AUTH_ISSUER", env.issuer);
  vi.stubEnv("F3_API_AUDIENCE", env.audience);
  vi.stubEnv("AUTH_TRUSTED_ISSUERS", env.trusted);
  vi.stubEnv("AUTH_TRUSTED_CLIENT_IDS", FIRST_PARTY);
  vi.resetModules();
  const { protectedProcedure } = await import("./shared");
  const router = {
    identity: protectedProcedure.handler(({ context }) => ({
      id: context.session!.id,
      email: context.session!.email,
      roles: context.session!.roles,
    })),
  };
  return (token: string) =>
    createRouterClient(router, {
      context: () => ({
        reqHeaders: new Headers({
          client: "provider-token-test",
          authorization: `Bearer ${token}`,
        }),
      }),
    }).identity();
}

describe("provider access tokens (AUTH_ISSUER)", () => {
  let userId: number;
  let email: string;
  let orgId: number;
  let orgName: string;
  let roleId: number;
  let providerKey: CryptoKey;
  let auth2Key: CryptoKey;
  let foreignKey: CryptoKey;

  const sign = (
    opts: {
      iss?: string;
      aud?: string | string[];
      sub?: string;
      exp?: string | number;
      key?: CryptoKey;
      claims?: Record<string, unknown>;
    } = {},
  ) =>
    new SignJWT({
      scope: "openid profile email",
      azp: FIRST_PARTY,
      client_id: FIRST_PARTY,
      ...opts.claims,
    })
      .setProtectedHeader({ alg: "RS256", kid: KID })
      .setIssuer(opts.iss ?? ISSUER)
      .setAudience(opts.aud ?? AUDIENCE)
      .setSubject(opts.sub ?? String(userId))
      .setIssuedAt()
      .setExpirationTime(opts.exp ?? "1h")
      .sign(opts.key ?? providerKey);

  beforeAll(async () => {
    email = `${randomUUID()}@example.test`;
    const [user] = await db
      .insert(schema.users)
      .values({ email, f3Name: "Provider" })
      .returning();
    userId = user!.id;
    orgName = `Provider token region ${randomUUID()}`;
    const [org] = await db
      .insert(schema.orgs)
      .values({ name: orgName, orgType: "region", isActive: true })
      .returning({ id: schema.orgs.id });
    orgId = org!.id;
    const [role] = await db
      .select({ id: schema.roles.id })
      .from(schema.roles)
      .where(eq(schema.roles.name, "editor"));
    roleId = role!.id;
    await db.insert(schema.rolesXUsersXOrg).values({ userId, roleId, orgId });

    const provider = await generateKeyPair("RS256", { extractable: true });
    const auth2 = await generateKeyPair("RS256", { extractable: true });
    providerKey = provider.privateKey;
    auth2Key = auth2.privateKey;
    foreignKey = (await generateKeyPair("RS256")).privateKey;
    const jwks = async (key: CryptoKey, kid: string) => ({
      keys: [
        { ...(await exportJWK(key)), kid, alg: "RS256", use: "sig" } as JWK,
      ],
    });
    mocks.responses.set(DISCOVERY, {
      issuer: ISSUER,
      jwks_uri: JWKS_URI,
      authorization_endpoint: `${ISSUER}/oauth2/authorize`,
      token_endpoint: `${ISSUER}/oauth2/token`,
    });
    mocks.responses.set(JWKS_URI, await jwks(provider.publicKey, KID));
    mocks.responses.set(AUTH2_JWKS, await jwks(auth2.publicKey, KID));
  });

  beforeEach(() => {
    mocks.requested.length = 0;
    mocks.limit.mockResolvedValue({ success: true });
    vi.stubGlobal("fetch", fakeFetch);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await db
      .delete(schema.rolesXUsersXOrg)
      .where(
        and(
          eq(schema.rolesXUsersXOrg.userId, userId),
          eq(schema.rolesXUsersXOrg.orgId, orgId),
        ),
      );
    await db.delete(schema.orgs).where(eq(schema.orgs.id, orgId));
    await db.delete(schema.users).where(eq(schema.users.id, userId));
  });

  describe("with AUTH_ISSUER and F3_API_AUDIENCE set", () => {
    let call: Awaited<ReturnType<typeof loadClient>>;

    beforeEach(async () => {
      call = await loadClient({
        issuer: ISSUER,
        audience: AUDIENCE,
        trusted: AUTH2,
      });
    });

    it("reads nothing from the provider until a token names it", () => {
      expect(mocks.requested).toEqual([]);
    });

    it("accepts a valid token and resolves the user and their roles", async () => {
      await expect(call(await sign())).resolves.toEqual({
        id: userId,
        email,
        roles: [{ orgId, orgName, roleName: "editor" }],
      });
      // Keys come from discovery's jwks_uri, not a computed path.
      expect(mocks.requested).toEqual([DISCOVERY, JWKS_URI]);
    });

    it("accepts an aud array that includes the API", async () => {
      await expect(
        call(await sign({ aud: ["https://other.example.test", AUDIENCE] })),
      ).resolves.toMatchObject({ id: userId });
    });

    it("needs no token_use and no AUTH_TRUSTED_CLIENT_IDS entry", async () => {
      await expect(
        call(await sign({ claims: { client_id: "admin-web", azp: "x" } })),
      ).resolves.toMatchObject({ id: userId });
    });

    it.each([
      ["another audience", { aud: "https://evil.example.test" }],
      ["a client id as audience (an id_token)", { aud: FIRST_PARTY }],
      ["an expired token", { exp: Math.floor(Date.now() / 1000) - 120 }],
      ["a key not at jwks_uri", { key: "foreign" as const }],
      ["a user who doesn't exist", { sub: "2000000000" }],
      ["a sub that isn't a user id", { sub: "user-1" }],
      ["a fractional sub", { sub: "1.5" }],
      ["a zero sub", { sub: "0" }],
    ])("rejects %s with 401", async (_, opts) => {
      const { key, ...rest } = opts as {
        key?: "foreign";
        aud?: string;
        exp?: number;
        sub?: string;
      };
      const token = await sign({
        ...rest,
        ...(key ? { key: foreignKey } : {}),
      });
      await expect(call(token)).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
    });

    it("rejects a deactivated user's token on both token paths", async () => {
      const [inactive] = await db
        .insert(schema.users)
        .values({
          email: `${randomUUID()}@example.test`,
          f3Name: "Deactivated",
          status: "inactive",
        })
        .returning({ id: schema.users.id });
      const sub = String(inactive!.id);
      try {
        await expect(call(await sign({ sub }))).rejects.toMatchObject({
          code: "UNAUTHORIZED",
        });
        const auth2Token = await new SignJWT({
          token_use: "access",
          client_id: FIRST_PARTY,
        })
          .setProtectedHeader({ alg: "RS256", kid: KID })
          .setIssuer(AUTH2)
          .setSubject(sub)
          .setExpirationTime("1h")
          .sign(auth2Key);
        await expect(call(auth2Token)).rejects.toMatchObject({
          code: "UNAUTHORIZED",
        });
        // The same tokens pass once the user is active again, so the 401s
        // above come from the status check and nothing else.
        await db
          .update(schema.users)
          .set({ status: "active" })
          .where(eq(schema.users.id, inactive!.id));
        await expect(call(await sign({ sub }))).resolves.toMatchObject({
          id: inactive!.id,
        });
        await expect(call(auth2Token)).resolves.toMatchObject({
          id: inactive!.id,
        });
      } finally {
        await db.delete(schema.users).where(eq(schema.users.id, inactive!.id));
      }
    });

    it("rejects a token that names another issuer, without asking the provider", async () => {
      for (const iss of [
        `${ISSUER}/`,
        ORIGIN,
        "https://evil.example.test/api/auth",
      ]) {
        await expect(call(await sign({ iss }))).rejects.toMatchObject({
          code: "UNAUTHORIZED",
        });
      }
      expect(mocks.requested).toEqual([]);
    });

    it("rejects the provider's key under an auth2 issuer, and the reverse", async () => {
      await expect(call(await sign({ iss: AUTH2 }))).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
      await expect(call(await sign({ key: auth2Key }))).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
    });

    it("keeps auth2 tokens on the trusted-issuer path", async () => {
      const auth2Token = (tokenUse: string, clientId: string) =>
        new SignJWT({ token_use: tokenUse, client_id: clientId })
          .setProtectedHeader({ alg: "RS256", kid: KID })
          .setIssuer(AUTH2)
          .setSubject(String(userId))
          .setExpirationTime("1h")
          .sign(auth2Key);

      await expect(
        call(await auth2Token("access", FIRST_PARTY)),
      ).resolves.toMatchObject({ id: userId });
      expect(mocks.requested).toEqual([AUTH2_JWKS]);
      // That path still checks token_use and the client allowlist.
      await expect(
        call(await auth2Token("id", FIRST_PARTY)),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      await expect(
        call(await auth2Token("access", "third-party")),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });
  });

  it("reports a provider outage and refuses the token", async () => {
    const { logError } = await import("./logger");
    mocks.responses.delete(DISCOVERY);
    try {
      const call = await loadClient({ issuer: ISSUER, audience: AUDIENCE });
      await expect(call(await sign())).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
      expect(logError).toHaveBeenCalledWith(
        "api.auth.jwks_unavailable",
        expect.objectContaining({ issuer: ISSUER }),
        expect.objectContaining({ code: "jwks_unavailable" }),
      );
    } finally {
      mocks.responses.set(DISCOVERY, {
        issuer: ISSUER,
        jwks_uri: JWKS_URI,
      });
    }
  });

  it("reports a key set that isn't one and refuses the token", async () => {
    const { logError } = await import("./logger");
    const keys = mocks.responses.get(JWKS_URI);
    mocks.responses.set(JWKS_URI, { keys: "not a key list" });
    try {
      const call = await loadClient({ issuer: ISSUER, audience: AUDIENCE });
      vi.mocked(logError).mockClear();
      await expect(call(await sign())).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
      expect(logError).toHaveBeenCalledWith(
        "api.auth.jwks_unavailable",
        { issuer: ISSUER, reason: "ERR_JWKS_INVALID" },
        expect.objectContaining({ code: "invalid_token" }),
      );
    } finally {
      mocks.responses.set(JWKS_URI, keys);
    }
  });

  it("reports an unexpected verifier failure and refuses the token", async () => {
    const { logError } = await import("./logger");
    const boom = new TypeError("boom");
    vi.doMock("@f3nation/sso", async (importOriginal) => ({
      ...(await importOriginal<Record<string, unknown>>()),
      createAccessTokenVerifier: () => ({
        verify: () => Promise.reject(boom),
      }),
    }));
    try {
      const call = await loadClient({ issuer: ISSUER, audience: AUDIENCE });
      vi.mocked(logError).mockClear();
      await expect(call(await sign())).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
      expect(logError).toHaveBeenCalledWith(
        "api.auth.jwks_unavailable",
        { issuer: ISSUER, reason: "unexpected_error" },
        boom,
      );
    } finally {
      vi.doUnmock("@f3nation/sso");
    }
  });

  it("logs nothing for an ordinary refused token", async () => {
    const { logError } = await import("./logger");
    const call = await loadClient({ issuer: ISSUER, audience: AUDIENCE });
    vi.mocked(logError).mockClear();
    await expect(
      call(await sign({ aud: "https://evil.example.test" })),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(logError).not.toHaveBeenCalled();
  });

  it("accepts no provider token when AUTH_ISSUER is unset", async () => {
    const call = await loadClient({ trusted: AUTH2 });
    await expect(call(await sign())).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(mocks.requested).toEqual([]);
  });

  it("fails at import when only one of the two is set", async () => {
    await expect(loadClient({ issuer: ISSUER })).rejects.toThrow(
      "F3_API_AUDIENCE is missing",
    );
    await expect(loadClient({ audience: AUDIENCE })).rejects.toThrow(
      "AUTH_ISSUER is missing",
    );
  });
});
