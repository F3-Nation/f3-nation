import { createHash, randomBytes } from "node:crypto";

import { describe, expect, it, vi } from "vitest";
import {
  decodeJwt,
  decodeProtectedHeader,
  exportJWK,
  generateKeyPair,
} from "jose";
import { betterAuth } from "better-auth";
import { getAuthTables } from "@better-auth/core/db";
import { getIP } from "@better-auth/core/utils/ip";
import { isAccessTokenPayload, verifyAccessToken } from "@f3nation/sso-old";

import {
  allowProductionClientAction,
  buildBetterAuthOptions,
  createAuthInstance,
  deleteBetterAuthOAuthTokens,
  memoryAdapter,
} from "../../src/lib/better-auth";
import * as logging from "../../src/lib/logging";
import {
  createFlowAuth,
  findOnboardedProfile,
  SECRET,
  shareSigningKey,
} from "./better-auth-fixture";
import type {
  CreateAuthInstanceOptions,
  MemoryDB,
} from "../../src/lib/better-auth";

const BASE_URL = "http://localhost:3999";
const BASE_PATH = "/api/auth2";
// Better Auth's endpoints live under BASE_PATH, but tokens carry the bare
// origin as iss, matching getAuth() and what relying parties expect.
const ENDPOINT = `${BASE_URL}${BASE_PATH}`;
const ISSUER = BASE_URL;
const REDIRECT_URI = "https://phase3-client.example.com/callback";
const PUBLIC_REDIRECT_URI = "com.f3nation.phase3test:/oauth2redirect";
// Generate the legacy key outside the test so RSA key generation cannot consume its timeout.
const { publicKey: legacyPublicKey } = await generateKeyPair("RS256");

function base64url(input: Buffer): string {
  return input
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function pkcePair() {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

// memoryAdapter throws on any findOne() against a model whose array key is
// entirely absent from the backing object, rather than returning "not
// found", hence the pre-seeding loop below.
// The fixed numeric id models "this email already has a real F3 users
// row" — findF3UserId returning non-null is what lets
// databaseHooks.user.create.before allow the sign-in through at all (see
// apps/auth/src/lib/better-auth.ts's comment on why this can't be
// emailOTP's own disableSignUp).
function createTestAuth(
  f3UserId: number | null,
  claimOtpAttempt: CreateAuthInstanceOptions["claimOtpAttempt"] = () =>
    Promise.resolve(true),
  overrides: Partial<CreateAuthInstanceOptions> = {},
) {
  const memoryDb: MemoryDB = {};
  const options: CreateAuthInstanceOptions = {
    baseURL: BASE_URL,
    basePath: BASE_PATH,
    secret: SECRET,
    issuer: ISSUER,
    database: memoryAdapter(memoryDb),
    sendVerificationOTP: () => Promise.resolve(),
    findF3UserId: () => Promise.resolve(f3UserId),
    claimOtpAttempt,
    reserveOtpSend: () => Promise.resolve(true),
    markEmailVerified: () => Promise.resolve(),
    isNationAdmin: () => Promise.resolve(false),
    findF3Profile: findOnboardedProfile,
    // Permissive — unlike production, these tests need to exercise client
    // creation directly. See "denies client creation..." below for
    // coverage of production's actual (stricter) policy.
    allowClientAction: () => Promise.resolve(true),
    ...overrides,
  };
  const authOptions = buildBetterAuthOptions(options);
  for (const table of Object.keys(getAuthTables(authOptions))) {
    memoryDb[table] ??= [];
  }
  shareSigningKey(memoryDb);
  return createAuthInstance(options);
}

// Unlike createTestAuth above, this maps distinct emails to distinct F3 user
// ids (and lets a caller mark some of them nation admins) — needed to model
// two separate people signing in against the same instance, which the
// clientReference tests below require.
function createMultiUserTestAuth(
  emailToF3UserId: Record<string, number>,
  adminF3UserIds: Set<number> = new Set<number>(),
) {
  const memoryDb: MemoryDB = {};
  const options = {
    baseURL: BASE_URL,
    basePath: BASE_PATH,
    secret: "test-only-not-a-real-secret",
    issuer: ISSUER,
    database: memoryAdapter(memoryDb),
    sendVerificationOTP: () => Promise.resolve(),
    findF3UserId: (email: string) =>
      Promise.resolve(emailToF3UserId[email] ?? null),
    claimOtpAttempt: () => Promise.resolve(true),
    reserveOtpSend: () => Promise.resolve(true),
    markEmailVerified: () => Promise.resolve(),
    isNationAdmin: (f3UserId: number) =>
      Promise.resolve(adminF3UserIds.has(f3UserId)),
    findF3Profile: findOnboardedProfile,
    allowClientAction: () => Promise.resolve(true),
  };
  const authOptions = buildBetterAuthOptions(options);
  for (const table of Object.keys(getAuthTables(authOptions))) {
    memoryDb[table] ??= [];
  }
  return createAuthInstance(options);
}

async function createConfidentialClient(
  auth: ReturnType<typeof createTestAuth>,
  sessionToken: string,
) {
  return auth.api.createOAuthClient({
    headers: { authorization: `Bearer ${sessionToken}` },
    body: {
      redirect_uris: [REDIRECT_URI],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      application_type: "web",
      scope: "openid profile email offline_access",
    },
  });
}

async function signInAndGetToken(
  auth: ReturnType<typeof createTestAuth>,
  email: string,
) {
  const otp = await auth.api.createVerificationOTP({
    body: { email, type: "sign-in" },
  });
  const signIn = await auth.api.signInEmailOTP({ body: { email, otp } });
  expect(signIn.token).toBeTruthy();
  return signIn.token;
}

async function authorizeAndExchange(
  auth: ReturnType<typeof createTestAuth>,
  params: {
    sessionToken: string;
    clientId: string;
    clientSecret?: string;
    redirectUri: string;
    scope: string;
  },
) {
  const authHeaders = { authorization: `Bearer ${params.sessionToken}` };
  const pkce = pkcePair();

  const authorizeUrl = new URL(`${ENDPOINT}/oauth2/authorize`);
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("client_id", params.clientId);
  authorizeUrl.searchParams.set("redirect_uri", params.redirectUri);
  authorizeUrl.searchParams.set("scope", params.scope);
  authorizeUrl.searchParams.set("code_challenge", pkce.challenge);
  authorizeUrl.searchParams.set("code_challenge_method", "S256");
  authorizeUrl.searchParams.set("state", "phase3-test-state");
  authorizeUrl.searchParams.set("resource", ISSUER);

  const authorize = await auth.handler(
    new Request(authorizeUrl, { headers: authHeaders }),
  );
  const authorizeLocation = authorize.headers.get("location");
  expect(authorizeLocation).toBeTruthy();
  const oauthQuery = authorizeLocation!.split("?")[1]!;

  const consent = await auth.handler(
    new Request(`${ENDPOINT}/oauth2/consent`, {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({ accept: true, oauth_query: oauthQuery }),
    }),
  );
  const consentBody = (await consent.clone().json()) as { url: string };
  const code = new URL(consentBody.url).searchParams.get("code");
  expect(code).toBeTruthy();

  const tokenParams = new URLSearchParams({
    grant_type: "authorization_code",
    code: code!,
    redirect_uri: params.redirectUri,
    code_verifier: pkce.verifier,
    resource: ISSUER,
    client_id: params.clientId,
  });

  const tokenHeaders: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
  };
  if (params.clientSecret) {
    const basicAuth = Buffer.from(
      `${params.clientId}:${params.clientSecret}`,
    ).toString("base64");
    tokenHeaders.authorization = `Basic ${basicAuth}`;
  }

  const tokenResponse = await auth.handler(
    new Request(`${ENDPOINT}/oauth2/token`, {
      method: "POST",
      headers: tokenHeaders,
      body: tokenParams.toString(),
    }),
  );
  expect(tokenResponse.status).toBe(200);
  return (await tokenResponse.json()) as {
    access_token: string;
    id_token?: string;
    token_type: string;
  };
}

it("gives every test instance the same signing key", async () => {
  const [flow, single] = await Promise.all([
    createFlowAuth({}).auth.api.getJwks(),
    createTestAuth(null).api.getJwks(),
  ]);

  expect(flow.keys).toHaveLength(1);
  expect(single.keys).toEqual(flow.keys);
  expect((await createFlowAuth({}).auth.api.getJwks()).keys).toEqual(flow.keys);
});

it("isolates signing-key rows between test instances", () => {
  const first = createFlowAuth({}).memoryDb.jwks;
  const second = createFlowAuth({}).memoryDb.jwks;

  expect(first).toHaveLength(1);
  expect(second).toHaveLength(1);
  expect(first).not.toBe(second);
  expect(first?.[0]).not.toBe(second?.[0]);
});

describe("Better Auth instance (#876 Phase 3) — apps/auth/src/lib/better-auth.ts", () => {
  it("issues a confidential-client access token with the real numeric user id as sub", async () => {
    const email = "phase3-confidential@f3nation.test";
    const auth = createTestAuth(4242);
    const sessionToken = await signInAndGetToken(auth, email);
    const authHeaders = { authorization: `Bearer ${sessionToken}` };

    const client = await auth.api.createOAuthClient({
      headers: authHeaders,
      body: {
        redirect_uris: [REDIRECT_URI],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        application_type: "web",
        scope: "openid profile email offline_access",
      },
    });
    expect(client.client_id).toBeTruthy();
    expect(client.client_secret).toBeTruthy();

    const tokenBody = await authorizeAndExchange(auth, {
      sessionToken,
      clientId: client.client_id,
      clientSecret: client.client_secret,
      redirectUri: REDIRECT_URI,
      scope: "openid profile email offline_access",
    });

    const payload = decodeJwt(tokenBody.access_token);
    const header = decodeProtectedHeader(tokenBody.access_token);

    // The real production verifier — @f3nation/sso-old — not a reimplementation.
    expect(isAccessTokenPayload(payload)).toBe(true);
    expect(payload.token_use).toBe("access");
    // The bridged identity, not a Better Auth-internal id — this is the
    // exact parity question the Phase 1 spike left open ("Phase 3, wired to
    // the real DB, is where sub becomes the real numeric-string id again").
    expect(payload.sub).toBe("4242");
    expect(payload.email).toBe(email);
    // The bare origin on every token: relying parties compare iss to their
    // auth URL, and the resource indicator sets aud.
    expect(payload.iss).toBe(ISSUER);
    expect([payload.aud].flat()).toContain(ISSUER);
    expect(payload.client_id).toBe(client.client_id);
    expect(header.alg).toBe("RS256");

    // id_token issuance, matching apps/auth/src/lib/oauth.ts's
    // idTokenScopeOrNull gate (only issued when openid was granted).
    expect(tokenBody.id_token).toBeTruthy();
    expect(decodeJwt(tokenBody.id_token!).iss).toBe(ISSUER);
  });

  it("issues access tokens a relying party verifies with keys from the origin-root JWKS", async () => {
    const auth = createTestAuth(4243);
    const sessionToken = await signInAndGetToken(
      auth,
      "phase3-rp-verify@f3nation.test",
    );
    const client = await auth.api.createOAuthClient({
      headers: { authorization: `Bearer ${sessionToken}` },
      body: {
        redirect_uris: [REDIRECT_URI],
        grant_types: ["authorization_code"],
        response_types: ["code"],
        application_type: "web",
        scope: "openid profile email",
      },
    });
    const tokenBody = await authorizeAndExchange(auth, {
      sessionToken,
      clientId: client.client_id,
      clientSecret: client.client_secret,
      redirectUri: REDIRECT_URI,
      scope: "openid profile email",
    });

    // packages/sso-old fetches <origin>/.well-known/jwks.json, which with the
    // flag on serves the hand-rolled f3-auth-1 key followed by Better Auth's
    // (app/.well-known/jwks.json). Serve that same shape here.
    const legacyKey = {
      ...(await exportJWK(legacyPublicKey)),
      alg: "RS256",
      use: "sig",
      kid: "f3-auth-1",
    };
    const jwks = { keys: [legacyKey, ...(await auth.api.getJwks()).keys] };
    const jwksUrl = `${BASE_URL}/.well-known/jwks.json`;
    const fetchMock = vi.fn((input: string | URL | Request) =>
      Promise.resolve(
        String(input instanceof Request ? input.url : input).endsWith(
          "/.well-known/jwks.json",
        )
          ? Response.json(jwks)
          : new Response(null, { status: 404 }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      // The same call admin and me make (allowClientIdClaimFallback=true).
      const result = await verifyAccessToken(
        tokenBody.access_token,
        BASE_URL,
        client.client_id,
        true,
      );
      expect(result).toMatchObject({ ok: true });
      // Proves the issuer check actually runs: the same token, a different
      // auth URL, same keys.
      const wrongIssuer = await verifyAccessToken(
        tokenBody.access_token,
        "https://other-auth.example.test",
        client.client_id,
        true,
      );
      expect(wrongIssuer).toMatchObject({ ok: false });
      expect(
        fetchMock.mock.calls.map(([input]) =>
          String(input instanceof Request ? input.url : input),
        ),
      ).toContain(jwksUrl);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("issues a public/PKCE-only client's access token with no client_secret exchanged — the case the Phase 1 spike didn't cover", async () => {
    const email = "phase3-public@f3nation.test";
    const auth = createTestAuth(9001);
    const sessionToken = await signInAndGetToken(auth, email);
    const authHeaders = { authorization: `Bearer ${sessionToken}` };

    const client = await auth.api.createOAuthClient({
      headers: authHeaders,
      body: {
        redirect_uris: [PUBLIC_REDIRECT_URI],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        application_type: "native",
        token_endpoint_auth_method: "none",
        scope: "openid profile email offline_access",
      },
    });
    expect(client.client_id).toBeTruthy();

    const tokenBody = await authorizeAndExchange(auth, {
      sessionToken,
      clientId: client.client_id,
      // Deliberately no clientSecret — a public client authenticates with
      // PKCE alone, matching apps/auth/src/lib/oauth.ts's isPublic branch.
      redirectUri: PUBLIC_REDIRECT_URI,
      scope: "openid profile email offline_access",
    });

    const payload = decodeJwt(tokenBody.access_token);
    expect(isAccessTokenPayload(payload)).toBe(true);
    expect(payload.token_use).toBe("access");
    expect(payload.sub).toBe("9001");
    expect(payload.email).toBe(email);
    expect(tokenBody.id_token).toBeTruthy();
  });

  it("refuses to create a Better Auth user for an email with no real F3 users row", async () => {
    // The core security invariant this design is built around (see
    // findF3UserId's doc comment): a bare MFA code should never be able to
    // conjure a new identity on its own. Unlike the two tests above,
    // findF3UserId resolves null here — no real users row for this email.
    const email = "phase3-unregistered@f3nation.test";
    const auth = createTestAuth(null);

    const otp = await auth.api.createVerificationOTP({
      body: { email, type: "sign-in" },
    });
    // A specific, catchable error — not just "throws something". Before
    // the create.before hook was hardened to throw explicitly, returning
    // `false` here made Better Auth's own signInEmailOTP handler
    // dereference `.id` on a null user, an unrelated TypeError that
    // happened to also satisfy a bare `.rejects.toThrow()`. Asserting the
    // actual error code pins the real fix, not just "some error happened".
    await expect(
      auth.api.signInEmailOTP({ body: { email, otp } }),
    ).rejects.toMatchObject({ body: { code: "NO_F3_ACCOUNT" } });
  });

  it("registration hand-off: sign-in is refused before the F3 users row exists and succeeds once it does", async () => {
    // Exercises the engine-level guarantee the hand-off relies on: while
    // findF3UserId resolves null, sign-in is refused; once it resolves (as
    // it would once /api/register has created the `users` row), the same
    // email can complete sign-in. Uses a new code for the second attempt
    // because the refused attempt already consumed the first one.
    const email = "phase3-handoff@f3nation.test";
    let f3UserId: number | null = null;
    const memoryDb: MemoryDB = {};
    const options = {
      baseURL: BASE_URL,
      basePath: BASE_PATH,
      secret: "test-only-not-a-real-secret",
      issuer: ISSUER,
      database: memoryAdapter(memoryDb),
      sendVerificationOTP: () => Promise.resolve(),
      findF3UserId: () => Promise.resolve(f3UserId),
      claimOtpAttempt: () => Promise.resolve(true),
      reserveOtpSend: () => Promise.resolve(true),
      markEmailVerified: () => Promise.resolve(),
      isNationAdmin: () => Promise.resolve(false),
      findF3Profile: findOnboardedProfile,
      allowClientAction: () => Promise.resolve(true),
    };
    const authOptions = buildBetterAuthOptions(options);
    for (const table of Object.keys(getAuthTables(authOptions))) {
      memoryDb[table] ??= [];
    }
    const auth = createAuthInstance(options);

    const preRegistrationOtp = await auth.api.createVerificationOTP({
      body: { email, type: "sign-in" },
    });
    await expect(
      auth.api.signInEmailOTP({ body: { email, otp: preRegistrationOtp } }),
    ).rejects.toMatchObject({ body: { code: "NO_F3_ACCOUNT" } });

    // Registration completes — mirrors /api/register creating the users row.
    f3UserId = 6161;

    const postRegistrationOtp = await auth.api.createVerificationOTP({
      body: { email, type: "sign-in" },
    });
    const signIn = await auth.api.signInEmailOTP({
      body: { email, otp: postRegistrationOtp },
    });
    expect(signIn.token).toBeTruthy();
  });

  it("registration hand-off: the code minted before registration is redeemed after it, matching the real UI flow", async () => {
    // The real flow (apps/auth/src/app/login/email/verify/verify-email-form
    // and apps/auth/src/app/register/register-form) never spends the
    // original code on a refused signIn.emailOtp call — it checks
    // /api/check-user first and only ever calls signIn.emailOtp once, after
    // /api/register has created the `users` row, using the same code that
    // was minted before registration. The test above proves the engine
    // refuses/allows correctly but mints a fresh code for the allowed
    // attempt; this one proves a code minted while findF3UserId still
    // resolves null is still redeemable once it resolves, with no refused
    // attempt burning it first.
    const email = "phase3-handoff-same-code@f3nation.test";
    let f3UserId: number | null = null;
    const memoryDb: MemoryDB = {};
    const options = {
      baseURL: BASE_URL,
      basePath: BASE_PATH,
      secret: "test-only-not-a-real-secret",
      issuer: ISSUER,
      database: memoryAdapter(memoryDb),
      sendVerificationOTP: () => Promise.resolve(),
      findF3UserId: () => Promise.resolve(f3UserId),
      claimOtpAttempt: () => Promise.resolve(true),
      reserveOtpSend: () => Promise.resolve(true),
      markEmailVerified: () => Promise.resolve(),
      isNationAdmin: () => Promise.resolve(false),
      findF3Profile: findOnboardedProfile,
      allowClientAction: () => Promise.resolve(true),
    };
    const authOptions = buildBetterAuthOptions(options);
    for (const table of Object.keys(getAuthTables(authOptions))) {
      memoryDb[table] ??= [];
    }
    const auth = createAuthInstance(options);

    const otp = await auth.api.createVerificationOTP({
      body: { email, type: "sign-in" },
    });

    // Registration completes — mirrors /api/register creating the users row.
    f3UserId = 6161;

    const signIn = await auth.api.signInEmailOTP({ body: { email, otp } });
    expect(signIn.token).toBeTruthy();
    expect(signIn.user.id).toBe("6161");
  });

  it("lets any nation admin rotate the secret of a client another nation admin created (#876 Phase 3 client-reference)", async () => {
    const auth = createMultiUserTestAuth(
      {
        "admin-a@f3nation.test": 501,
        "admin-b@f3nation.test": 502,
      },
      new Set([501, 502]),
    );

    const tokenA = await signInAndGetToken(auth, "admin-a@f3nation.test");
    const client = await createConfidentialClient(auth, tokenA);
    expect(client.client_secret).toBeTruthy();

    // A different nation admin, who did not create this client, rotates its
    // secret — only possible because clientReference stamped the client
    // with F3_NATION_CLIENT_REFERENCE_ID instead of admin A's own user id.
    const tokenB = await signInAndGetToken(auth, "admin-b@f3nation.test");
    const rotated = await auth.api.rotateClientSecret({
      headers: { authorization: `Bearer ${tokenB}` },
      body: { client_id: client.client_id },
    });
    expect(rotated.client_secret).toBeTruthy();
    expect(rotated.client_secret).not.toBe(client.client_secret);
  });

  it("can't rotate a secret onto a migrated client that has none, even for a nation admin", async () => {
    // Shaped like a row apps/auth/scripts/migrate-oauth-clients-to-better-auth.ts
    // inserts for a confidential client: owned by the nation, but no secret.
    const memoryDb: MemoryDB = {};
    const options = {
      baseURL: BASE_URL,
      basePath: BASE_PATH,
      secret: "test-only-not-a-real-secret",
      issuer: ISSUER,
      database: memoryAdapter(memoryDb),
      sendVerificationOTP: () => Promise.resolve(),
      findF3UserId: (email: string) =>
        Promise.resolve(email === "admin-m@f3nation.test" ? 701 : null),
      claimOtpAttempt: () => Promise.resolve(true),
      reserveOtpSend: () => Promise.resolve(true),
      markEmailVerified: () => Promise.resolve(),
      isNationAdmin: () => Promise.resolve(true),
      findF3Profile: findOnboardedProfile,
      allowClientAction: () => Promise.resolve(true),
    };
    const authOptions = buildBetterAuthOptions(options);
    for (const table of Object.keys(getAuthTables(authOptions))) {
      memoryDb[table] ??= [];
    }
    const auth = createAuthInstance(options);

    const token = await signInAndGetToken(auth, "admin-m@f3nation.test");
    const client = await createConfidentialClient(auth, token);
    const row = Object.values(memoryDb)
      .flat()
      .find(
        (r) => (r as Record<string, unknown>).clientId === client.client_id,
      ) as Record<string, unknown>;
    row.clientSecret = null;
    row.userId = null;
    row.referenceId = "f3-nation";

    await expect(
      auth.api.rotateClientSecret({
        headers: { authorization: `Bearer ${token}` },
        body: { client_id: client.client_id },
      }),
    ).rejects.toMatchObject({ status: "BAD_REQUEST" });
  });

  it("still refuses to let one non-admin rotate another non-admin's client", async () => {
    const auth = createMultiUserTestAuth({
      "pax-a@f3nation.test": 601,
      "pax-b@f3nation.test": 602,
    });

    const tokenA = await signInAndGetToken(auth, "pax-a@f3nation.test");
    const client = await createConfidentialClient(auth, tokenA);

    const tokenB = await signInAndGetToken(auth, "pax-b@f3nation.test");
    await expect(
      auth.api.rotateClientSecret({
        headers: { authorization: `Bearer ${tokenB}` },
        body: { client_id: client.client_id },
      }),
    ).rejects.toMatchObject({ status: "UNAUTHORIZED" });
  });

  it("denies client creation under production's allowClientAction policy, even for a nation admin", async () => {
    // clientReference alone can't tell an F3-managed client apart from any
    // other client a nation admin happens to create — it only ever sees the
    // calling session, never the client being created. Production closes
    // that gap by denying "create" outright via allowProductionClientAction
    // instead; this wires the real function in, not a re-declared copy of
    // its policy.
    const memoryDb: MemoryDB = {};
    const options = {
      baseURL: BASE_URL,
      basePath: BASE_PATH,
      secret: "test-only-not-a-real-secret",
      issuer: ISSUER,
      database: memoryAdapter(memoryDb),
      sendVerificationOTP: () => Promise.resolve(),
      findF3UserId: () => Promise.resolve(701),
      claimOtpAttempt: () => Promise.resolve(true),
      reserveOtpSend: () => Promise.resolve(true),
      markEmailVerified: () => Promise.resolve(),
      isNationAdmin: () => Promise.resolve(true),
      findF3Profile: findOnboardedProfile,
      allowClientAction: allowProductionClientAction,
    };
    const authOptions = buildBetterAuthOptions(options);
    for (const table of Object.keys(getAuthTables(authOptions))) {
      memoryDb[table] ??= [];
    }
    const auth = createAuthInstance(options);

    const token = await signInAndGetToken(auth, "admin-c@f3nation.test");
    await expect(createConfidentialClient(auth, token)).rejects.toMatchObject({
      status: "UNAUTHORIZED",
    });
  });

  it("lets a nation admin rotate an F3-managed client's secret under production's allowlist, but denies update and delete", async () => {
    const emailToF3UserId: Record<string, number> = {
      "admin-creator@f3nation.test": 801,
      "admin-rotator@f3nation.test": 802,
    };
    // Swapped after creation, below — models the real production path,
    // where a client only ever gets F3_NATION_CLIENT_REFERENCE_ID via a
    // provisioning script (permissive policy stands in for that here),
    // and every actual session-driven action against it goes through
    // production's real allowProductionClientAction.
    let currentPolicy: (
      action: Parameters<CreateAuthInstanceOptions["allowClientAction"]>[0],
    ) => Promise<boolean> = () => Promise.resolve(true);

    const memoryDb: MemoryDB = {};
    const options = {
      baseURL: BASE_URL,
      basePath: BASE_PATH,
      secret: "test-only-not-a-real-secret",
      issuer: ISSUER,
      database: memoryAdapter(memoryDb),
      sendVerificationOTP: () => Promise.resolve(),
      findF3UserId: (email: string) =>
        Promise.resolve(emailToF3UserId[email] ?? null),
      claimOtpAttempt: () => Promise.resolve(true),
      reserveOtpSend: () => Promise.resolve(true),
      markEmailVerified: () => Promise.resolve(),
      isNationAdmin: () => Promise.resolve(true),
      findF3Profile: findOnboardedProfile,
      allowClientAction: (
        action: Parameters<CreateAuthInstanceOptions["allowClientAction"]>[0],
      ) => currentPolicy(action),
    };
    const authOptions = buildBetterAuthOptions(options);
    for (const table of Object.keys(getAuthTables(authOptions))) {
      memoryDb[table] ??= [];
    }
    const auth = createAuthInstance(options);

    const creatorToken = await signInAndGetToken(
      auth,
      "admin-creator@f3nation.test",
    );
    const client = await createConfidentialClient(auth, creatorToken);

    currentPolicy = allowProductionClientAction;

    const rotatorToken = await signInAndGetToken(
      auth,
      "admin-rotator@f3nation.test",
    );
    const authHeaders = { authorization: `Bearer ${rotatorToken}` };

    const rotated = await auth.api.rotateClientSecret({
      headers: authHeaders,
      body: { client_id: client.client_id },
    });
    expect(rotated.client_secret).toBeTruthy();
    expect(rotated.client_secret).not.toBe(client.client_secret);

    await expect(
      auth.api.updateOAuthClient({
        headers: authHeaders,
        body: {
          client_id: client.client_id,
          update: {
            redirect_uris: ["https://attacker.example.com/callback"],
          },
        },
      }),
    ).rejects.toMatchObject({ status: "UNAUTHORIZED" });

    await expect(
      auth.api.deleteOAuthClient({
        headers: authHeaders,
        body: { client_id: client.client_id },
      }),
    ).rejects.toMatchObject({ status: "UNAUTHORIZED" });
  });
});

describe("authorize requires the openid scope (#1439)", () => {
  async function setUp(scope = "openid profile email offline_access") {
    const auth = createTestAuth(4250);
    const sessionToken = await signInAndGetToken(
      auth,
      "strict-oidc@f3nation.test",
    );
    const client = await auth.api.createOAuthClient({
      headers: { authorization: `Bearer ${sessionToken}` },
      body: {
        redirect_uris: [REDIRECT_URI],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        application_type: "web",
        scope,
      },
    });
    return { auth, sessionToken, client };
  }

  function authorizeParams(clientId: string, scope: string | undefined) {
    const params = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      code_challenge: pkcePair().challenge,
      code_challenge_method: "S256",
      state: "strict-oidc-state",
    });
    if (scope !== undefined) params.set("scope", scope);
    return params;
  }

  function expectInvalidScopeRedirect(response: Response) {
    const location = response.headers.get("location");
    expect(location).toBeTruthy();
    const url = new URL(location!);
    expect(`${url.origin}${url.pathname}`).toBe(REDIRECT_URI);
    expect(url.searchParams.get("error")).toBe("invalid_scope");
    expect(url.searchParams.get("state")).toBe("strict-oidc-state");
    expect(url.searchParams.get("code")).toBeNull();
  }

  it.each([
    ["no scope", undefined],
    ["an empty scope", ""],
    ["a scope without openid", "profile email"],
    ["only offline_access", "offline_access"],
  ])("sends %s back to the client as invalid_scope", async (_label, scope) => {
    const { auth, sessionToken, client } = await setUp();
    const response = await auth.handler(
      new Request(
        `${ENDPOINT}/oauth2/authorize?${authorizeParams(client.client_id, scope).toString()}`,
        { headers: { authorization: `Bearer ${sessionToken}` } },
      ),
    );
    expectInvalidScopeRedirect(response);
    // Set by the plugin's requireOpenId option, not by an unsupported scope.
    expect(
      new URL(response.headers.get("location")!).searchParams.get(
        "error_description",
      ),
    ).toBe("the openid scope is required");
  });

  it("applies the same rule to a POST authorize request", async () => {
    const { auth, sessionToken, client } = await setUp();
    const response = await auth.handler(
      new Request(`${ENDPOINT}/oauth2/authorize`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${sessionToken}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: authorizeParams(client.client_id, undefined).toString(),
      }),
    );
    expectInvalidScopeRedirect(response);
  });

  it("checks a POST's body, not its query, for the scope", async () => {
    const { auth, sessionToken, client } = await setUp();
    const response = await auth.handler(
      new Request(`${ENDPOINT}/oauth2/authorize?scope=openid`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${sessionToken}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: authorizeParams(client.client_id, undefined).toString(),
      }),
    );
    expectInvalidScopeRedirect(response);
  });

  it("issues no code for a POST authorize request with no body", async () => {
    const { auth, sessionToken } = await setUp();
    const response = await auth.handler(
      new Request(`${ENDPOINT}/oauth2/authorize`, {
        method: "POST",
        headers: { authorization: `Bearer ${sessionToken}` },
      }),
    );
    // The plugin rejects it for the missing client_id before any scope check.
    expect(response.headers.get("location") ?? "").not.toContain("code=");
  });

  it("never redirects to an unregistered redirect_uri, even without a scope", async () => {
    const { auth, sessionToken, client } = await setUp();
    const params = authorizeParams(client.client_id, undefined);
    params.set("redirect_uri", "https://attacker.example.com/callback");
    const response = await auth.handler(
      new Request(`${ENDPOINT}/oauth2/authorize?${params.toString()}`, {
        headers: { authorization: `Bearer ${sessionToken}` },
      }),
    );
    expect(response.headers.get("location") ?? "").not.toContain(
      "attacker.example.com",
    );
  });

  it("issues no refresh token unless offline_access is requested", async () => {
    const { auth, sessionToken, client } = await setUp();
    const tokenBody = (await authorizeAndExchange(auth, {
      sessionToken,
      clientId: client.client_id,
      clientSecret: client.client_secret,
      redirectUri: REDIRECT_URI,
      scope: "openid profile email",
    })) as { refresh_token?: string; id_token?: string };
    expect(tokenBody.id_token).toBeTruthy();
    expect(tokenBody.refresh_token).toBeUndefined();
  });

  it("issues a refresh token when a registered client requests offline_access", async () => {
    const { auth, sessionToken, client } = await setUp();
    const tokenBody = (await authorizeAndExchange(auth, {
      sessionToken,
      clientId: client.client_id,
      clientSecret: client.client_secret,
      redirectUri: REDIRECT_URI,
      scope: "openid offline_access",
    })) as { refresh_token?: string };
    expect(tokenBody.refresh_token).toBeTruthy();
  });

  it("rejects offline_access for a client not registered for it", async () => {
    const { auth, sessionToken, client } = await setUp("openid profile email");
    const response = await auth.handler(
      new Request(
        `${ENDPOINT}/oauth2/authorize?${authorizeParams(client.client_id, "openid offline_access").toString()}`,
        { headers: { authorization: `Bearer ${sessionToken}` } },
      ),
    );
    expectInvalidScopeRedirect(response);
  });
});

describe("allowProductionClientAction", () => {
  it("allows only read, list, and rotate", async () => {
    for (const action of [
      "create",
      "update",
      "delete",
      "configure-client-credentials-scopes",
    ] as const) {
      await expect(allowProductionClientAction(action)).resolves.toBe(false);
    }

    for (const action of ["read", "list", "rotate"] as const) {
      await expect(allowProductionClientAction(action)).resolves.toBe(true);
    }
  });
});

describe("deleteBetterAuthOAuthTokens", () => {
  function fakeAuth(deleteMany: (args: { model: string }) => Promise<unknown>) {
    return {
      $context: Promise.resolve({ adapter: { deleteMany } }),
    } as unknown as Parameters<typeof deleteBetterAuthOAuthTokens>[0];
  }

  it("still deletes refresh tokens when deleting access tokens fails, then throws", async () => {
    const deleteMany = vi.fn((args: { model: string }) =>
      args.model === "oauthAccessToken"
        ? Promise.reject(new Error("access table down"))
        : Promise.resolve(0),
    );

    await expect(
      deleteBetterAuthOAuthTokens(fakeAuth(deleteMany), "42"),
    ).rejects.toThrow("access table down");

    expect(deleteMany.mock.calls.map(([args]) => args.model)).toEqual([
      "oauthAccessToken",
      "oauthRefreshToken",
    ]);
  });

  it("still deletes access tokens when deleting refresh tokens fails, then throws", async () => {
    const deleteMany = vi.fn((args: { model: string }) =>
      args.model === "oauthRefreshToken"
        ? Promise.reject(new Error("refresh table down"))
        : Promise.resolve(0),
    );

    await expect(
      deleteBetterAuthOAuthTokens(fakeAuth(deleteMany), "42"),
    ).rejects.toThrow("refresh table down");
    expect(deleteMany).toHaveBeenCalledTimes(2);
  });
});

describe("client IP for Better Auth's rate limiter", () => {
  const options = buildBetterAuthOptions({
    baseURL: BASE_URL,
    basePath: BASE_PATH,
    secret: "test-only-not-a-real-secret",
    issuer: ISSUER,
    database: memoryAdapter({}),
    sendVerificationOTP: () => Promise.resolve(),
    findF3UserId: () => Promise.resolve(null),
    claimOtpAttempt: () => Promise.resolve(true),
    reserveOtpSend: () => Promise.resolve(true),
    markEmailVerified: () => Promise.resolve(),
    isNationAdmin: () => Promise.resolve(false),
    findF3Profile: findOnboardedProfile,
    allowClientAction: () => Promise.resolve(true),
  });

  it("keys on the Cloud Run-appended hop, not a forged leading entry", () => {
    for (const forged of ["6.6.6.6", "127.0.0.1", "not-an-ip"]) {
      expect(
        getIP(
          new Headers({ "x-forwarded-for": `${forged}, 203.0.113.7` }),
          options,
        ),
      ).toBe("203.0.113.7");
    }
  });

  it("still keys on a single-entry header", () => {
    expect(
      getIP(new Headers({ "x-forwarded-for": "203.0.113.7" }), options),
    ).toBe("203.0.113.7");
  });
});

describe("shared OTP attempt budget", () => {
  const email = "budget@f3nation.test";

  // Models email_mfa_codes: one code, five wrong guesses, whichever endpoint
  // (registration or sign-in) makes them. A match costs nothing.
  function sharedBudget(code: () => string, maxAttempts = 5) {
    let wrong = 0;
    return vi.fn((_email: string, otp: string, _opts: { consume: boolean }) => {
      if (wrong >= maxAttempts) return Promise.resolve(false);
      if (otp === code()) return Promise.resolve(true);
      wrong += 1;
      return Promise.resolve(false);
    });
  }

  it("checks the shared budget, then uses the code up once signed in", async () => {
    let otp = "";
    const claim = sharedBudget(() => otp);
    const auth = createTestAuth(4242, claim);
    otp = await auth.api.createVerificationOTP({
      body: { email, type: "sign-in" },
    });

    const signIn = await auth.api.signInEmailOTP({ body: { email, otp } });

    expect(signIn.token).toBeTruthy();
    expect(claim.mock.calls).toEqual([
      [email, otp, { consume: false }],
      [email, otp, { consume: true }],
    ]);
  });

  it("keeps the sign-in when the code can no longer be used up", async () => {
    let otp = "";
    const claim = vi.fn(
      (_email: string, _otp: string, opts: { consume: boolean }) =>
        Promise.resolve(!opts.consume),
    );
    const auth = createTestAuth(4242, claim);
    otp = await auth.api.createVerificationOTP({
      body: { email, type: "sign-in" },
    });

    const signIn = await auth.api.signInEmailOTP({ body: { email, otp } });

    expect(signIn.token).toBeTruthy();
    expect(claim).toHaveBeenLastCalledWith(email, otp, { consume: true });
  });

  it("keeps the sign-in when using the code up throws", async () => {
    let otp = "";
    const claim = vi.fn(
      (_email: string, _otp: string, opts: { consume: boolean }) =>
        opts.consume
          ? Promise.reject(
              // Shaped like DrizzleQueryError: the driver error is the cause.
              new Error(`Failed query: params: ${email}`, {
                cause: Object.assign(new Error("terminating connection"), {
                  code: "57P01",
                }),
              }),
            )
          : Promise.resolve(true),
    );
    const logError = vi.spyOn(logging, "logError");
    const auth = createTestAuth(4242, claim);
    otp = await auth.api.createVerificationOTP({
      body: { email, type: "sign-in" },
    });

    const signIn = await auth.api.signInEmailOTP({ body: { email, otp } });

    expect(signIn.token).toBeTruthy();
    // Drizzle's message carries the bound email, so only its name and code
    // are logged.
    expect(logError).toHaveBeenCalledExactlyOnceWith(
      "auth.better_auth.otp_consume_failed",
      { errorName: "Error", code: "57P01" },
    );
    logError.mockRestore();
  });

  it.each([
    ["an error without a code", new Error("boom"), "Error"],
    [
      "an error with a codeless cause",
      new Error("boom", { cause: new Error("driver") }),
      "Error",
    ],
    ["a non-error", "boom", "string"],
  ])(
    "logs only the kind of failure when using the code up throws %s",
    async (_label, failure, errorName) => {
      const claim = vi.fn(
        (_email: string, _otp: string, opts: { consume: boolean }) =>
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the non-error case is the point
          opts.consume ? Promise.reject(failure) : Promise.resolve(true),
      );
      const logError = vi.spyOn(logging, "logError");
      const auth = createTestAuth(4242, claim);
      const otp = await auth.api.createVerificationOTP({
        body: { email, type: "sign-in" },
      });

      await auth.api.signInEmailOTP({ body: { email, otp } });

      expect(logError).toHaveBeenCalledExactlyOnceWith(
        "auth.better_auth.otp_consume_failed",
        { errorName, code: undefined },
      );
      logError.mockRestore();
    },
  );

  it("leaves the code valid for registration when sign-in fails", async () => {
    let otp = "";
    const claim = sharedBudget(() => otp);
    const auth = createTestAuth(null, claim);
    otp = await auth.api.createVerificationOTP({
      body: { email, type: "sign-in" },
    });

    await expect(
      auth.api.signInEmailOTP({ body: { email, otp } }),
    ).rejects.toMatchObject({ body: { code: "NO_F3_ACCOUNT" } });
    expect(claim).toHaveBeenCalledExactlyOnceWith(email, otp, {
      consume: false,
    });
  });

  it("refuses the right code once registration has used up the budget", async () => {
    let otp = "";
    const claim = sharedBudget(() => otp);
    const auth = createTestAuth(4242, claim);
    otp = await auth.api.createVerificationOTP({
      body: { email, type: "sign-in" },
    });
    const wrong = otp === "000000" ? "111111" : "000000";
    // Five wrong guesses at /api/register (checkEmailCode in production).
    for (let i = 0; i < 5; i++) {
      expect(await claim(email, wrong, { consume: false })).toBe(false);
    }

    await expect(
      auth.api.signInEmailOTP({ body: { email, otp } }),
    ).rejects.toMatchObject({ body: { code: "INVALID_OTP" } });
  });

  it("gates Better Auth's check-only endpoint without using the code up", async () => {
    const claim = vi.fn(() => Promise.resolve(false));
    const auth = createTestAuth(4242, claim);
    const otp = await auth.api.createVerificationOTP({
      body: { email, type: "sign-in" },
    });

    await expect(
      auth.api.checkVerificationOTP({ body: { email, otp, type: "sign-in" } }),
    ).rejects.toMatchObject({ body: { code: "INVALID_OTP" } });
    expect(claim).toHaveBeenCalledExactlyOnceWith(email, otp, {
      consume: false,
    });
  });

  it.each([
    ["/email-otp/verify-email", { email, otp: "123456" }],
    [
      "/email-otp/reset-password",
      { email, otp: "123456", password: "not-used-here" },
    ],
    ["/email-otp/change-email", { newEmail: email, otp: "123456" }],
  ])("gates %s on the same budget", async (path, body) => {
    const claim = vi.fn(() => Promise.resolve(false));
    const auth = createTestAuth(4242, claim);

    const res = await auth.handler(
      new Request(`${ENDPOINT}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE_URL },
        body: JSON.stringify(body),
      }),
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "INVALID_OTP" });
    expect(claim).toHaveBeenCalledExactlyOnceWith(email, "123456", {
      consume: false,
    });
  });

  it("leaves a malformed body to the endpoint's own validation", async () => {
    const claim = vi.fn(() => Promise.resolve(true));
    const auth = createTestAuth(4242, claim);

    const res = await auth.handler(
      new Request(`${ENDPOINT}/sign-in/email-otp`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE_URL },
        body: JSON.stringify({ email, otp: 123456 }),
      }),
    );

    expect(res.status).toBe(400);
    expect(claim).not.toHaveBeenCalled();
  });
});

describe("per-address OTP send limit", () => {
  const email = "send-limit@f3nation.test";

  function post(
    auth: ReturnType<typeof createTestAuth>,
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
  ) {
    return auth.handler(
      new Request(`${ENDPOINT}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: BASE_URL,
          ...headers,
        },
        body: JSON.stringify(body),
      }),
    );
  }

  const sendPath = "/email-otp/send-verification-otp";

  it("refuses a sign-in send with 429 once the address is over the limit", async () => {
    const reserveOtpSend = vi.fn(() => Promise.resolve(false));
    const sendVerificationOTP = vi.fn(() => Promise.resolve());
    const auth = createTestAuth(4242, undefined, {
      reserveOtpSend,
      sendVerificationOTP,
    });

    const res = await post(auth, sendPath, { email, type: "sign-in" });

    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({
      code: "TOO_MANY_OTP_REQUESTS",
    });
    expect(reserveOtpSend).toHaveBeenCalledExactlyOnceWith(email);
    expect(sendVerificationOTP).not.toHaveBeenCalled();
  });

  it("sends a sign-in code while the address is under the limit", async () => {
    const reserveOtpSend = vi.fn(() => Promise.resolve(true));
    const sendVerificationOTP = vi.fn(() => Promise.resolve());
    const auth = createTestAuth(4242, undefined, {
      reserveOtpSend,
      sendVerificationOTP,
    });

    const res = await post(auth, sendPath, {
      email: "Send-Limit@F3Nation.test",
      type: "sign-in",
    });

    expect(res.status).toBe(200);
    // Counted under the address the endpoint sends to.
    expect(reserveOtpSend).toHaveBeenCalledExactlyOnceWith(email);
    expect(sendVerificationOTP).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ email, type: "sign-in" }),
      expect.anything(),
    );
  });

  it.each([
    "/email-otp/request-password-reset",
    "/forget-password/email-otp",
    "/email-otp/request-email-change",
  ])("disables %s, which this app never uses", async (path) => {
    const reserveOtpSend = vi.fn(() => Promise.resolve(true));
    const sendVerificationOTP = vi.fn(() => Promise.resolve());
    const auth = createTestAuth(4242, undefined, {
      reserveOtpSend,
      sendVerificationOTP,
    });
    // A signed-in caller with an existing Better Auth user, so nothing but
    // the disabled path stands in the way.
    const otp = await auth.api.createVerificationOTP({
      body: { email, type: "sign-in" },
    });
    const session = await auth.api.signInEmailOTP({ body: { email, otp } });

    const res = await post(
      auth,
      path,
      { email, newEmail: "new-address@f3nation.test" },
      { authorization: `Bearer ${session.token}` },
    );

    expect(res.status).toBe(404);
    expect(reserveOtpSend).not.toHaveBeenCalled();
    expect(sendVerificationOTP).not.toHaveBeenCalled();
  });

  it.each([
    ["a non-string email", { email: 123, type: "sign-in" }, 400],
    ["a missing email", { type: "sign-in" }, 400],
    ["an invalid email", { email: "not-an-email", type: "sign-in" }, 400],
    ["a missing type", { email }, 400],
    ["an unknown type", { email, type: "bogus" }, 400],
    ["an email-verification type", { email, type: "email-verification" }, 400],
    ["a forget-password type", { email, type: "forget-password" }, 400],
    ["a change-email type", { email, type: "change-email" }, 400],
  ])(
    "refuses a send with %s without spending the address's limit",
    async (_label, body, status) => {
      const reserveOtpSend = vi.fn(() => Promise.resolve(true));
      const sendVerificationOTP = vi.fn(() => Promise.resolve());
      const auth = createTestAuth(4242, undefined, {
        reserveOtpSend,
        sendVerificationOTP,
      });

      const res = await post(auth, sendPath, body);

      expect(res.status).toBe(status);
      expect(reserveOtpSend).not.toHaveBeenCalled();
      expect(sendVerificationOTP).not.toHaveBeenCalled();
    },
  );

  it("refuses a cross-site form send before spending the address's limit", async () => {
    const reserveOtpSend = vi.fn(() => Promise.resolve(true));
    const sendVerificationOTP = vi.fn(() => Promise.resolve());
    const memoryDb: MemoryDB = {};
    const options: CreateAuthInstanceOptions = {
      baseURL: BASE_URL,
      basePath: BASE_PATH,
      secret: "test-only-not-a-real-secret",
      issuer: ISSUER,
      database: memoryAdapter(memoryDb),
      sendVerificationOTP,
      findF3UserId: () => Promise.resolve(4242),
      claimOtpAttempt: () => Promise.resolve(true),
      reserveOtpSend,
      markEmailVerified: () => Promise.resolve(),
      isNationAdmin: () => Promise.resolve(false),
      findF3Profile: findOnboardedProfile,
      allowClientAction: () => Promise.resolve(true),
    };
    const authOptions = buildBetterAuthOptions(options);
    for (const table of Object.keys(getAuthTables(authOptions))) {
      memoryDb[table] ??= [];
    }
    // Better Auth skips its CSRF checks under NODE_ENV=test unless the
    // origin check is turned on explicitly, as it is in production.
    const auth = betterAuth({
      ...authOptions,
      advanced: { ...authOptions.advanced, disableOriginCheck: false },
    });

    const res = await auth.handler(
      new Request(`${ENDPOINT}${sendPath}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "sec-fetch-site": "cross-site",
          "sec-fetch-mode": "navigate",
          "sec-fetch-dest": "document",
        },
        body: JSON.stringify({ email, type: "sign-in" }),
      }),
    );

    expect(res.status).toBe(403);
    expect(reserveOtpSend).not.toHaveBeenCalled();
    expect(sendVerificationOTP).not.toHaveBeenCalled();
  });

  // Models email-mfa.ts's reserveEmailCodeSend: reservations are taken one
  // at a time (its per-address lock), and the address has `remaining` sends
  // left before the cooldown or hourly cap refuses the next.
  function sharedQuota(remaining: number) {
    let queue = Promise.resolve();
    return vi.fn((_email: string) => {
      const reservation = queue.then(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (remaining <= 0) return false;
        remaining -= 1;
        return true;
      });
      queue = reservation.then(() => undefined);
      return reservation;
    });
  }

  it.each([
    ["the first send", 0],
    ["the fifth send of the hour", 4],
  ])(
    "lets one of two parallel requests through at %s, and its emailed code signs in",
    async (_label, alreadySent) => {
      const reserveOtpSend = sharedQuota(alreadySent + 1);
      const sent: string[] = [];
      const sendVerificationOTP = vi.fn(({ otp }: { otp: string }) => {
        sent.push(otp);
        return Promise.resolve();
      });
      const auth = createTestAuth(4242, undefined, {
        reserveOtpSend,
        sendVerificationOTP,
      });
      for (let i = 0; i < alreadySent; i++) {
        expect(await reserveOtpSend(email)).toBe(true);
      }

      const responses = await Promise.all([
        post(auth, "/email-otp/send-verification-otp", {
          email,
          type: "sign-in",
        }),
        post(auth, "/email-otp/send-verification-otp", {
          email,
          type: "sign-in",
        }),
      ]);

      expect(responses.map((res) => res.status).sort()).toEqual([200, 429]);
      // The refused request was stopped before Better Auth generated a code,
      // so the one code emailed is still the one Better Auth holds.
      expect(sent).toHaveLength(1);
      const session = await auth.api.signInEmailOTP({
        body: { email, otp: sent[0]! },
      });
      expect(session.token).toBeTruthy();
    },
  );

  it("keeps an emailed code valid when a later send is refused", async () => {
    const reserveOtpSend = sharedQuota(1);
    const sent: string[] = [];
    const auth = createTestAuth(4242, undefined, {
      reserveOtpSend,
      sendVerificationOTP: ({ otp }: { otp: string }) => {
        sent.push(otp);
        return Promise.resolve();
      },
    });
    const body = { email, type: "sign-in" };

    expect(
      (await post(auth, "/email-otp/send-verification-otp", body)).status,
    ).toBe(200);
    expect(
      (await post(auth, "/email-otp/send-verification-otp", body)).status,
    ).toBe(429);

    expect(sent).toHaveLength(1);
    const session = await auth.api.signInEmailOTP({
      body: { email, otp: sent[0]! },
    });
    expect(session.token).toBeTruthy();
  });

  it("leaves the address's last send for a real sign-in after refused requests", async () => {
    const reserveOtpSend = sharedQuota(1);
    const sent: string[] = [];
    const sendVerificationOTP = vi.fn(({ otp }: { otp: string }) => {
      sent.push(otp);
      return Promise.resolve();
    });
    const auth = createTestAuth(4242, undefined, {
      reserveOtpSend,
      sendVerificationOTP,
    });

    for (const [path, body] of [
      [sendPath, { email, type: "forget-password" }],
      [sendPath, { email, type: "bogus" }],
      [sendPath, { email: "not-an-email", type: "sign-in" }],
      ["/email-otp/request-password-reset", { email }],
      ["/email-otp/request-email-change", { newEmail: email }],
    ] as const) {
      expect((await post(auth, path, body)).status).toBeGreaterThanOrEqual(400);
    }
    expect(reserveOtpSend).not.toHaveBeenCalled();

    const res = await post(auth, sendPath, { email, type: "sign-in" });

    expect(res.status).toBe(200);
    expect(sent).toHaveLength(1);
    const session = await auth.api.signInEmailOTP({
      body: { email, otp: sent[0] ?? "" },
    });
    expect(session.token).toBeTruthy();
  });
});

describe("marking the email verified after sign-in", () => {
  const email = "verify@f3nation.test";

  it("marks the signed-in user's email verified", async () => {
    const markEmailVerified = vi.fn(() => Promise.resolve());
    const auth = createTestAuth(4242, undefined, { markEmailVerified });
    const otp = await auth.api.createVerificationOTP({
      body: { email, type: "sign-in" },
    });

    await auth.api.signInEmailOTP({ body: { email, otp } });

    expect(markEmailVerified).toHaveBeenCalledExactlyOnceWith(4242, email);
  });

  it("leaves it unmarked when the code is wrong", async () => {
    const markEmailVerified = vi.fn(() => Promise.resolve());
    const auth = createTestAuth(4242, undefined, { markEmailVerified });
    const otp = await auth.api.createVerificationOTP({
      body: { email, type: "sign-in" },
    });
    const wrong = otp === "000000" ? "111111" : "000000";

    await expect(
      auth.api.signInEmailOTP({ body: { email, otp: wrong } }),
    ).rejects.toMatchObject({ body: { code: "INVALID_OTP" } });
    expect(markEmailVerified).not.toHaveBeenCalled();
  });

  it("leaves it unmarked when the email has no F3 account", async () => {
    const markEmailVerified = vi.fn(() => Promise.resolve());
    const auth = createTestAuth(null, undefined, { markEmailVerified });
    const otp = await auth.api.createVerificationOTP({
      body: { email, type: "sign-in" },
    });

    await expect(
      auth.api.signInEmailOTP({ body: { email, otp } }),
    ).rejects.toMatchObject({ body: { code: "NO_F3_ACCOUNT" } });
    expect(markEmailVerified).not.toHaveBeenCalled();
  });

  it("keeps the sign-in when marking it fails", async () => {
    const markEmailVerified = vi.fn(() =>
      Promise.reject(
        Object.assign(new Error("terminating connection"), { code: "57P01" }),
      ),
    );
    const logError = vi.spyOn(logging, "logError");
    const auth = createTestAuth(4242, undefined, { markEmailVerified });
    const otp = await auth.api.createVerificationOTP({
      body: { email, type: "sign-in" },
    });

    const signIn = await auth.api.signInEmailOTP({ body: { email, otp } });

    expect(signIn.token).toBeTruthy();
    expect(logError).toHaveBeenCalledExactlyOnceWith(
      "auth.better_auth.email_verified_mark_failed",
      { errorName: "Error", code: "57P01" },
    );
    logError.mockRestore();
  });
});
