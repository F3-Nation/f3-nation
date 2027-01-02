import { createLocalJWKSet, decodeJwt, jwtVerify } from "jose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { eq, sql } from "@acme/db";
import { orgs, providerSession, users } from "@acme/db/schema/schema";

import {
  listActiveRegions,
  readOnboardingProfile,
  saveOnboarding,
} from "~/lib/onboarding";
import { CODE_SENDS_PER_ADDRESS } from "~/lib/provider-options";
import type { TestProvider } from "../support/provider";
import {
  API_AUDIENCE,
  authorizeUrl,
  BASE_URL,
  cookieFrom,
  createTestProvider,
  ISSUER,
  pkce,
  REDIRECT_URI,
} from "../support/provider";

let provider: TestProvider;
let clientId: string;
let regionId: number;
let emailCounter = 0;

/** A fresh address per test, so tests don't share users or send limits. */
const newEmail = () => `pax${++emailCounter}-${Date.now()}@example.com`;

beforeAll(async () => {
  provider = createTestProvider();
  ({ clientId } = await provider.registerClient());
  const [region] = await provider.db
    .insert(orgs)
    .values({ name: "Test Region", orgType: "region", isActive: true })
    .returning({ id: orgs.id });
  regionId = region!.id;
});

afterAll(async () => {
  await provider.close();
});

/** A parameter given as undefined is left out of the request. */
function authorize(
  cookie: string,
  params: Record<string, string | undefined> = {},
  challenge = pkce().challenge,
) {
  const merged: Record<string, string | undefined> = {
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope: "openid profile email",
    state: "state-1",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: API_AUDIENCE,
    ...params,
  };
  const query = Object.fromEntries(
    Object.entries(merged).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  return provider.request(authorizeUrl(query), { cookie });
}

/** The signed authorization query the provider put on a page redirect. */
function oauthQuery(location: string) {
  return new URL(location, BASE_URL).search.slice(1);
}

async function userIdFor(email: string) {
  const [row] = await provider.db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email));
  return row!.id;
}

/** Signs in a new user and completes onboarding. */
async function onboardedUser(email = newEmail()) {
  const { cookie } = await provider.signIn(email);
  const userId = await userIdFor(email);
  const saved = await saveOnboarding(provider.db, userId, {
    firstName: "Pat",
    lastName: "Smith",
  });
  expect(saved).toEqual({ ok: true });
  return { email, cookie, userId };
}

/** Runs `body` with Date.now() starting at `start`; `at(ms)` moves it. */
async function withClock<T>(
  body: (at: (offsetMs: number) => void) => Promise<T>,
  start = Date.now(),
) {
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  try {
    return await body((offsetMs) => vi.setSystemTime(start + offsetMs));
  } finally {
    vi.useRealTimers();
  }
}

/** The address's code-send slots used in the last hour. */
async function usedSendSlots(email: string) {
  const rows = await provider.db.execute<{ used: number }>(
    sql`SELECT count(*)::int AS used FROM identity.rate_limit
        WHERE key LIKE ${`code-send:${email}:%`} AND last_request > 0`,
  );
  return rows[0]!.used;
}

async function redirectedCode(res: Response) {
  expect(res.status).toBe(302);
  const location = new URL(res.headers.get("location")!);
  expect(`${location.origin}${location.pathname}`).toBe(REDIRECT_URI);
  return location.searchParams;
}

function exchange(code: string, verifier: string, client = clientId) {
  return provider.request("/oauth2/token", {
    form: {
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      client_id: client,
      code_verifier: verifier,
      resource: API_AUDIENCE,
    },
  });
}

async function tokensFor(code: string, verifier: string, client = clientId) {
  const res = await exchange(code, verifier, client);
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, string | undefined>;
}

/** Authorizes, accepting the consent page if the provider shows it. */
async function codeFor(
  cookie: string,
  params: Record<string, string>,
  challenge: string,
) {
  const res = await authorize(cookie, params, challenge);
  const location = res.headers.get("location") ?? "";
  if (!location.startsWith("/consent?")) {
    return (await redirectedCode(res)).get("code")!;
  }
  const accepted = await provider.request("/oauth2/consent", {
    json: { accept: true, oauth_query: oauthQuery(location) },
    cookie,
  });
  expect(accepted.status).toBe(200);
  const { url } = (await accepted.json()) as { url: string };
  return new URL(url).searchParams.get("code")!;
}

async function jwks() {
  const res = await provider.request("/jwks");
  return createLocalJWKSet(
    (await res.json()) as Parameters<typeof createLocalJWKSet>[0],
  );
}

describe("discovery", () => {
  it("publishes the issuer, endpoints and RS256 keys", async () => {
    const res = await provider.request("/.well-known/openid-configuration");
    expect(res.status).toBe(200);
    const config = (await res.json()) as Record<string, unknown>;
    expect(config.issuer).toBe(ISSUER);
    expect(config.authorization_endpoint).toBe(`${ISSUER}/oauth2/authorize`);
    expect(config.token_endpoint).toBe(`${ISSUER}/oauth2/token`);
    expect(config.userinfo_endpoint).toBe(`${ISSUER}/oauth2/userinfo`);
    expect(config.jwks_uri).toBe(`${ISSUER}/jwks`);
    expect(config.end_session_endpoint).toBe(`${ISSUER}/oauth2/end-session`);
    expect(config.id_token_signing_alg_values_supported).toContain("RS256");
    expect(config.scopes_supported).toEqual([
      "openid",
      "profile",
      "email",
      "offline_access",
    ]);
    const endpoints = Object.entries(config).filter(
      ([key, value]) =>
        (key.endsWith("_endpoint") || key === "jwks_uri") &&
        typeof value === "string",
    );
    expect(endpoints.length).toBeGreaterThan(4);
    for (const [, value] of endpoints) {
      expect(String(value).startsWith(`${ISSUER}/`)).toBe(true);
    }

    const keys = await provider.request("/jwks");
    const body = (await keys.json()) as { keys: { alg?: string }[] };
    expect(body.keys.length).toBeGreaterThan(0);
    expect(body.keys.every((key) => key.alg === "RS256")).toBe(true);
  });
});

describe("authorization code flow", () => {
  it("sends a new user to onboarding, then back to the app with a code", async () => {
    const email = newEmail();
    const { res: signedIn, cookie } = await provider.signIn(email);
    expect(signedIn.status).toBe(200);

    const [row] = await provider.db
      .select({ verified: users.isEmailVerified, status: users.status })
      .from(users)
      .where(eq(users.email, email));
    expect(row).toEqual({ verified: true, status: "active" });

    const { verifier, challenge } = pkce();
    const first = await authorize(cookie, { nonce: "nonce-1" }, challenge);
    expect(first.status).toBe(302);
    const location = first.headers.get("location")!;
    expect(location.startsWith("/onboarding?")).toBe(true);

    // Onboarding refuses a missing last name and accepts first + last only.
    const userId = await userIdFor(email);
    expect(
      await saveOnboarding(provider.db, userId, { firstName: "Pat" }),
    ).toMatchObject({ ok: false, field: "lastName" });
    expect(
      await saveOnboarding(provider.db, userId, {
        firstName: "Pat",
        lastName: "Smith",
        f3Name: "Hambone",
      }),
    ).toEqual({ ok: true });

    const resumed = await provider.request("/oauth2/continue", {
      json: { created: true, oauth_query: oauthQuery(location) },
      cookie,
    });
    expect(resumed.status).toBe(200);
    const { url } = (await resumed.json()) as { url: string };
    const params = new URL(url).searchParams;
    expect(params.get("state")).toBe("state-1");

    const tokens = await exchange(params.get("code")!, verifier);
    expect(tokens.status).toBe(200);
    const body = (await tokens.json()) as Record<string, string>;
    expect(body.refresh_token).toBeUndefined();

    const keySet = await jwks();
    const access = await jwtVerify(body.access_token!, keySet, {
      issuer: ISSUER,
      audience: API_AUDIENCE,
    });
    expect(access.payload.sub).toBe(String(userId));
    const idToken = await jwtVerify(body.id_token!, keySet, {
      issuer: ISSUER,
      audience: clientId,
    });
    expect(idToken.payload.sub).toBe(String(userId));
    expect(idToken.payload.nonce).toBe("nonce-1");
    expect(access.payload.azp).toBe(clientId);
    expect(access.payload.client_id).toBe(clientId);
    expect(access.payload.exp! - access.payload.iat!).toBe(3600);

    const info = await provider.request("/oauth2/userinfo", {
      headers: { authorization: `Bearer ${body.access_token}` },
    });
    expect(info.status).toBe(200);
    expect(await info.json()).toMatchObject({
      sub: String(userId),
      name: "Hambone",
      email,
      email_verified: true,
    });
  });

  it("keeps a user in onboarding who resumes before saving", async () => {
    const email = newEmail();
    const { cookie } = await provider.signIn(email);
    const first = await authorize(cookie);
    const location = first.headers.get("location")!;
    expect(location.startsWith("/onboarding?")).toBe(true);

    const resumed = await provider.request("/oauth2/continue", {
      json: { created: true, oauth_query: oauthQuery(location) },
      cookie,
    });
    const text = await resumed.text();
    const target = new URL(
      (JSON.parse(text) as { url?: string }).url ?? "/",
      BASE_URL,
    );
    expect(target.searchParams.get("code")).toBeNull();
    expect(`${target.origin}${target.pathname}`).not.toBe(REDIRECT_URI);
    const profile = await readOnboardingProfile(
      provider.db,
      await userIdFor(email),
    );
    expect(profile).not.toBeNull();
    const [row] = await provider.db
      .select({ meta: users.meta })
      .from(users)
      .where(eq(users.email, email));
    expect(
      (row?.meta as Record<string, unknown> | null)?.onboarding_completed,
    ).toBeUndefined();
  });

  it("stores the optional onboarding fields", async () => {
    const email = newEmail();
    await provider.signIn(email);
    const userId = await userIdFor(email);
    expect(
      await saveOnboarding(provider.db, userId, {
        firstName: "Pat",
        lastName: "Smith",
        f3Name: "Hambone",
        homeRegionId: String(regionId),
        phone: "",
      }),
    ).toEqual({ ok: true });
    const [row] = await provider.db
      .select({
        f3Name: users.f3Name,
        homeRegionId: users.homeRegionId,
        phone: users.phone,
      })
      .from(users)
      .where(eq(users.id, userId));
    expect(row).toEqual({
      f3Name: "Hambone",
      homeRegionId: regionId,
      phone: null,
    });
  });

  it("prefills what the user already saved", async () => {
    const email = newEmail();
    await provider.signIn(email);
    const userId = await userIdFor(email);
    await saveOnboarding(provider.db, userId, {
      firstName: "Pat",
      lastName: "Smith",
      f3Name: "Hambone",
    });
    expect(await readOnboardingProfile(provider.db, userId)).toMatchObject({
      f3Name: "Hambone",
      firstName: "Pat",
      lastName: "Smith",
    });
  });

  it("reads the profile to prefill and lists only active regions", async () => {
    const email = newEmail();
    await provider.signIn(email);
    const userId = await userIdFor(email);
    expect(await readOnboardingProfile(provider.db, userId)).toEqual({
      f3Name: "",
      firstName: "",
      lastName: "",
      phone: "",
      emergencyContact: "",
      emergencyPhone: "",
      emergencyNotes: "",
      homeRegionId: null,
    });
    expect(await readOnboardingProfile(provider.db, 2_000_000_000)).toBeNull();

    await provider.db
      .insert(orgs)
      .values({ name: "Retired Region", orgType: "region", isActive: false });
    const names = (await listActiveRegions(provider.db)).map((r) => r.name);
    expect(names).toContain("Test Region");
    expect(names).not.toContain("Retired Region");
  });

  it("treats a region under an inactive area as unavailable", async () => {
    const [area] = await provider.db
      .insert(orgs)
      .values({ name: "Retired Area", orgType: "area", isActive: false })
      .returning({ id: orgs.id });
    const [orphaned] = await provider.db
      .insert(orgs)
      .values({
        name: "Region Under Retired Area",
        orgType: "region",
        isActive: true,
        parentId: area!.id,
      })
      .returning({ id: orgs.id });
    const names = (await listActiveRegions(provider.db)).map((r) => r.name);
    expect(names).not.toContain("Region Under Retired Area");

    const email = newEmail();
    await provider.signIn(email);
    const userId = await userIdFor(email);
    expect(
      await saveOnboarding(provider.db, userId, {
        firstName: "Pat",
        lastName: "Smith",
        homeRegionId: String(orphaned!.id),
      }),
    ).toEqual({
      ok: false,
      error: "That region is no longer available. Choose another.",
      field: "homeRegionId",
    });
    const [row] = await provider.db
      .select({ homeRegionId: users.homeRegionId, meta: users.meta })
      .from(users)
      .where(eq(users.id, userId));
    expect(row!.homeRegionId).toBeNull();
    expect(row!.meta?.onboarding_completed).toBeUndefined();
  });

  it("keeps the user's other meta keys", async () => {
    const email = newEmail();
    await provider.signIn(email);
    const userId = await userIdFor(email);
    await provider.db
      .update(users)
      .set({ meta: { home_region_nudge_opt_out: true } })
      .where(eq(users.id, userId));
    expect(
      await saveOnboarding(provider.db, userId, {
        firstName: "Pat",
        lastName: "Smith",
      }),
    ).toEqual({ ok: true });
    const [row] = await provider.db
      .select({ meta: users.meta })
      .from(users)
      .where(eq(users.id, userId));
    expect(row!.meta?.home_region_nudge_opt_out).toBe(true);
    expect(row!.meta?.onboarding_completed).toEqual(expect.any(String));
  });

  it("keeps an existing home region when the field is left empty", async () => {
    const email = newEmail();
    await provider.signIn(email);
    const userId = await userIdFor(email);
    await provider.db
      .update(users)
      .set({ homeRegionId: regionId })
      .where(eq(users.id, userId));
    expect(
      await saveOnboarding(provider.db, userId, {
        firstName: "Pat",
        lastName: "Smith",
        homeRegionId: "",
      }),
    ).toEqual({ ok: true });
    const [row] = await provider.db
      .select({ homeRegionId: users.homeRegionId, meta: users.meta })
      .from(users)
      .where(eq(users.id, userId));
    expect(row!.homeRegionId).toBe(regionId);
    expect(row!.meta?.onboarding_completed).toEqual(expect.any(String));
  });

  it("refuses a home region that isn't a region id", async () => {
    const email = newEmail();
    await provider.signIn(email);
    const userId = await userIdFor(email);
    for (const homeRegionId of ["abc", "-4", "1.5"]) {
      expect(
        await saveOnboarding(provider.db, userId, {
          firstName: "Pat",
          lastName: "Smith",
          homeRegionId,
        }),
      ).toEqual({
        ok: false,
        error: "Choose a region from the list.",
        field: "homeRegionId",
      });
    }
    const [row] = await provider.db
      .select({ meta: users.meta })
      .from(users)
      .where(eq(users.id, userId));
    expect(row!.meta?.onboarding_completed).toBeUndefined();
  });

  it("reports a missing user", async () => {
    expect(
      await saveOnboarding(provider.db, 2_000_000_000, {
        firstName: "Pat",
        lastName: "Smith",
      }),
    ).toEqual({
      ok: false,
      error: "Your account wasn't found. Sign in again.",
    });
  });

  it("refuses an inactive home region", async () => {
    const email = newEmail();
    await provider.signIn(email);
    const [closed] = await provider.db
      .insert(orgs)
      .values({ name: "Closed Region", orgType: "region", isActive: false })
      .returning({ id: orgs.id });
    expect(
      await saveOnboarding(provider.db, await userIdFor(email), {
        firstName: "Pat",
        lastName: "Smith",
        homeRegionId: closed!.id,
      }),
    ).toMatchObject({ ok: false, field: "homeRegionId" });
  });

  it("saves nothing for an inactive user", async () => {
    const email = newEmail();
    await provider.signIn(email);
    const userId = await userIdFor(email);
    await provider.db
      .update(users)
      .set({ status: "inactive" })
      .where(eq(users.id, userId));
    expect(
      await saveOnboarding(provider.db, userId, {
        firstName: "Changed",
        lastName: "Smith",
      }),
    ).toEqual({ ok: false, error: "This account is inactive." });
    const [row] = await provider.db
      .select({ firstName: users.firstName, meta: users.meta })
      .from(users)
      .where(eq(users.id, userId));
    expect(row!.firstName).not.toBe("Changed");
    expect(row!.meta?.onboarding_completed).toBeUndefined();
  });

  it("sends an onboarded user straight back, even with no F3 name or region", async () => {
    const { cookie } = await onboardedUser();
    const params = await redirectedCode(await authorize(cookie));
    expect(params.get("code")).toBeTruthy();
  });

  it("sends a user without onboarding_completed to onboarding, even with fields filled", async () => {
    const email = newEmail();
    const { cookie } = await provider.signIn(email);
    await provider.db
      .update(users)
      .set({ f3Name: "Hambone", homeRegionId: regionId })
      .where(eq(users.email, email));
    const res = await authorize(cookie);
    expect(res.headers.get("location")?.startsWith("/onboarding?")).toBe(true);
  });

  it("refuses offline_access from a web client, so it never gets a refresh token", async () => {
    const { cookie } = await onboardedUser();
    const res = await authorize(cookie, {
      scope: "openid profile email offline_access",
    });
    const params = await redirectedCode(res);
    expect(params.get("error")).toBe("invalid_scope");
    expect(params.get("code")).toBeNull();
  });

  it.each([
    ["no scope", undefined],
    ["scopes without openid", "profile email offline_access"],
  ])(
    "refuses a request with %s, so a client registered for offline_access never gets it unasked",
    async (_case, scope) => {
      const native = await provider.registerClient({
        applicationType: "native",
        grantTypes: ["authorization_code", "refresh_token"],
        scopes: ["openid", "profile", "email", "offline_access"],
      });
      const { cookie } = await onboardedUser();
      const res = await authorize(cookie, {
        client_id: native.clientId,
        scope,
      });
      const params = await redirectedCode(res);
      expect(params.get("error")).toBe("invalid_scope");
      expect(params.get("state")).toBe("state-1");
      expect(params.get("code")).toBeNull();
    },
  );

  it("issues a refresh token to a native client only with offline_access", async () => {
    const native = await provider.registerClient({
      applicationType: "native",
      grantTypes: ["authorization_code", "refresh_token"],
      scopes: ["openid", "profile", "email", "offline_access"],
    });
    const { cookie } = await onboardedUser();

    const withOffline = pkce();
    const offline = await tokensFor(
      await codeFor(
        cookie,
        {
          client_id: native.clientId,
          scope: "openid profile email offline_access",
        },
        withOffline.challenge,
      ),
      withOffline.verifier,
      native.clientId,
    );
    expect(offline.refresh_token).toBeTruthy();

    const without = pkce();
    const online = await tokensFor(
      await codeFor(cookie, { client_id: native.clientId }, without.challenge),
      without.verifier,
      native.clientId,
    );
    expect(online.access_token).toBeTruthy();
    expect(online.refresh_token).toBeUndefined();
  });

  it("refuses a reused refresh token and the token that replaced it", async () => {
    const native = await provider.registerClient({
      applicationType: "native",
      grantTypes: ["authorization_code", "refresh_token"],
      scopes: ["openid", "profile", "email", "offline_access"],
    });
    const { cookie } = await onboardedUser();
    const firstTokens = async () => {
      const { verifier, challenge } = pkce();
      return tokensFor(
        await codeFor(
          cookie,
          {
            client_id: native.clientId,
            scope: "openid profile email offline_access",
          },
          challenge,
        ),
        verifier,
        native.clientId,
      );
    };
    const refresh = (token: string) =>
      provider.request("/oauth2/token", {
        form: {
          grant_type: "refresh_token",
          refresh_token: token,
          client_id: native.clientId,
        },
      });

    // Control: each rotated token works once, in turn.
    const control = await firstTokens();
    const second = await refresh(control.refresh_token!);
    expect(second.status).toBe(200);
    const { refresh_token: next } = (await second.json()) as {
      refresh_token: string;
    };
    expect((await refresh(next)).status).toBe(200);

    const tokens = await firstTokens();
    const rotated = await refresh(tokens.refresh_token!);
    expect(rotated.status).toBe(200);
    const { refresh_token: replacement } = (await rotated.json()) as {
      refresh_token: string;
    };
    const reused = await refresh(tokens.refresh_token!);
    expect(reused.status).toBe(400);
    expect(await reused.json()).toMatchObject({ error: "invalid_grant" });
    const afterReuse = await refresh(replacement);
    expect(afterReuse.status).toBe(400);
    expect(await afterReuse.json()).toMatchObject({ error: "invalid_grant" });
  });

  it("shows the consent page for prompt=consent", async () => {
    const { cookie } = await onboardedUser();
    const res = await authorize(cookie, { prompt: "consent" });
    expect(res.headers.get("location")?.startsWith("/consent?")).toBe(true);
  });

  it("refuses a request without a PKCE challenge", async () => {
    const { cookie } = await onboardedUser();
    const res = await provider.request(
      authorizeUrl({
        response_type: "code",
        client_id: clientId,
        redirect_uri: REDIRECT_URI,
        scope: "openid profile email",
        state: "state-1",
      }),
      { cookie },
    );
    const target = res.headers.get("location") ?? (await res.text());
    expect(target).toContain("error=invalid_request");
    expect(target).not.toContain("code=");
  });

  it("refuses a redirect URI that differs by one character", async () => {
    const { cookie } = await onboardedUser();
    const res = await authorize(cookie, { redirect_uri: `${REDIRECT_URI}/` });
    const location = res.headers.get("location") ?? "";
    expect(location.startsWith(REDIRECT_URI)).toBe(false);
    expect(location).not.toContain("code=");
  });

  it("refuses a resource it doesn't know", async () => {
    const { cookie } = await onboardedUser();
    const res = await authorize(cookie, { resource: "https://other.example" });
    const location = res.headers.get("location") ?? "";
    const text = location || (await res.text());
    expect(text).toContain("invalid_target");
  });

  it("gives the API audience only to a client linked to it", async () => {
    const { cookie } = await onboardedUser();
    const linked = pkce();
    expect(await codeFor(cookie, {}, linked.challenge)).toBeTruthy();

    const unlinked = await provider.registerClient({}, { linkApi: false });
    const res = await authorize(cookie, { client_id: unlinked.clientId });
    const text = res.headers.get("location") ?? (await res.text());
    expect(text).toContain("invalid_target");
    expect(text).not.toContain("code=");
  });

  it("answers prompt=none with login_required when signed out", async () => {
    const params = await redirectedCode(
      await authorize("", { prompt: "none" }),
    );
    expect(params.get("error")).toBe("login_required");
  });

  it("answers prompt=none with interaction_required before onboarding", async () => {
    const { cookie } = await provider.signIn(newEmail());
    const params = await redirectedCode(
      await authorize(cookie, { prompt: "none" }),
    );
    expect(params.get("error")).toBe("interaction_required");
  });

  it("sends a signed-out user to the sign-in page, and resumes after the code", async () => {
    const { email } = await onboardedUser();
    const res = await authorize("");
    expect(res.status).toBe(302);
    const location = res.headers.get("location")!;
    expect(location.startsWith("/sign-in?")).toBe(true);

    // What the sign-in page sends: oauthProviderClient attaches the signed
    // query from the page's URL.
    await provider.sendCode(email);
    const signedIn = await provider.request("/sign-in/email-otp", {
      json: {
        email,
        otp: provider.sentCodes.get(email),
        oauth_query: oauthQuery(location),
      },
    });
    expect(signedIn.status).toBe(200);
    const body = (await signedIn.json()) as {
      redirect?: boolean;
      url?: string;
    };
    expect(body.redirect).toBe(true);
    const params = new URL(body.url!).searchParams;
    expect(body.url!.startsWith(REDIRECT_URI)).toBe(true);
    expect(params.get("code")).toBeTruthy();
  });
});

describe("inactive users", () => {
  it("refuses sign-in and sets no cookie", async () => {
    const email = newEmail();
    await provider.signIn(email);
    await provider.db
      .update(users)
      .set({ status: "inactive" })
      .where(eq(users.email, email));

    await provider.sendCode(email);
    const res = await provider.request("/sign-in/email-otp", {
      json: { email, otp: provider.sentCodes.get(email) },
    });
    expect(res.status).toBe(403);
    expect(cookieFrom(res)).not.toContain("session_token=");
  });

  it("ends an existing session on the next authorization", async () => {
    const { cookie, userId } = await onboardedUser();
    await provider.db
      .update(users)
      .set({ status: "inactive" })
      .where(eq(users.id, userId));

    const res = await authorize(cookie);
    expect(res.headers.get("location")?.startsWith("/sign-in?")).toBe(true);
    const silent = await redirectedCode(
      await authorize(cookie, { prompt: "none" }),
    );
    expect(silent.get("error")).toBe("login_required");
  });

  it("refuses a native app's refresh token once the user is inactive, and again accepts it on reactivation", async () => {
    const native = await provider.registerClient({
      applicationType: "native",
      grantTypes: ["authorization_code", "refresh_token"],
      scopes: ["openid", "profile", "email", "offline_access"],
    });
    const { cookie, userId } = await onboardedUser();
    const { verifier, challenge } = pkce();
    const tokens = await tokensFor(
      await codeFor(
        cookie,
        {
          client_id: native.clientId,
          scope: "openid profile email offline_access",
        },
        challenge,
      ),
      verifier,
      native.clientId,
    );
    const refresh = (client = native.clientId) =>
      provider.request("/oauth2/token", {
        form: {
          grant_type: "refresh_token",
          refresh_token: tokens.refresh_token!,
          client_id: client,
        },
      });
    const setStatus = (status: "active" | "inactive") =>
      provider.db.update(users).set({ status }).where(eq(users.id, userId));

    await setStatus("inactive");
    const refused = await refresh();
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: "invalid_grant" });

    await setStatus("active");
    const renewed = await refresh();
    expect(renewed.status).toBe(200);
    const body = (await renewed.json()) as Record<string, string | undefined>;
    expect(body.access_token).toBeTruthy();
    expect(body.refresh_token).toBeTruthy();
  });

  it("refuses to exchange a code issued before the user became inactive", async () => {
    const { cookie, userId } = await onboardedUser();
    const { verifier, challenge } = pkce();
    const code = await codeFor(cookie, {}, challenge);
    await provider.db
      .update(users)
      .set({ status: "inactive" })
      .where(eq(users.id, userId));

    const res = await exchange(code, verifier);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_grant" });
  });
});

describe("sign-in codes", () => {
  it("stores codes hashed", async () => {
    const email = newEmail();
    await provider.sendCode(email);
    const code = provider.sentCodes.get(email)!;
    const rows = await provider.db.execute<{ value: string }>(
      sql`SELECT value FROM identity.verification WHERE identifier LIKE ${`%${email}`}`,
    );
    expect(rows.length).toBe(1);
    expect(rows[0]!.value).not.toContain(code);
  });

  it("refuses the right code after three wrong ones", async () => {
    const email = newEmail();
    await provider.sendCode(email);
    const code = provider.sentCodes.get(email)!;
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 3; i++) {
      const res = await provider.request("/sign-in/email-otp", {
        json: { email, otp: wrong },
      });
      expect(res.status).toBe(400);
    }
    const res = await provider.request("/sign-in/email-otp", {
      json: { email, otp: code },
    });
    expect(res.status).not.toBe(200);
  });

  it(`refuses code ${CODE_SENDS_PER_ADDRESS + 1} to one address from any IP`, async () => {
    const email = newEmail();
    for (let i = 0; i < CODE_SENDS_PER_ADDRESS; i++) {
      const res = await provider.sendCode(email, `198.51.100.${i + 1}`);
      expect(res.status).toBe(200);
    }
    const refused = await provider.sendCode(
      email.toUpperCase(),
      "198.51.100.99",
    );
    expect(refused.status).toBe(429);
  });

  it("records the address Cloud Run appended, not one the caller put in front", async () => {
    const email = newEmail();
    const forwarded = { "x-forwarded-for": "10.66.66.66, 203.0.113.77" };
    await provider.sendCode(email);
    const res = await provider.request("/sign-in/email-otp", {
      json: { email, otp: provider.sentCodes.get(email) },
      headers: forwarded,
    });
    expect(res.status).toBe(200);
    const [session] = await provider.db
      .select({ ipAddress: providerSession.ipAddress })
      .from(providerSession)
      .innerJoin(users, eq(users.id, providerSession.userId))
      .where(eq(users.email, email));
    expect(session?.ipAddress).toBe("203.0.113.77");
  });

  it("sends exactly the allowed number of codes when requests arrive at once", async () => {
    const email = newEmail();
    const results = await Promise.all(
      Array.from({ length: CODE_SENDS_PER_ADDRESS + 3 }, (_, i) =>
        provider.sendCode(email, `198.51.100.${i + 1}`),
      ),
    );
    const statuses = results.map((res) => res.status).sort();
    expect(statuses.filter((status) => status === 200)).toHaveLength(
      CODE_SENDS_PER_ADDRESS,
    );
    expect(statuses.filter((status) => status === 429)).toHaveLength(3);
  });

  it("limits sends over any 60 minutes, not a window from the first send", async () => {
    const email = newEmail();
    const minute = 60_000;
    await withClock(async (at) => {
      expect((await provider.sendCode(email)).status).toBe(200);
      at(59 * minute);
      for (let i = 1; i < CODE_SENDS_PER_ADDRESS; i++) {
        expect((await provider.sendCode(email)).status).toBe(200);
      }
      at(60 * minute + 1000);
      expect((await provider.sendCode(email)).status).toBe(200);
      const attempts = provider.mailAttempts.length;
      expect((await provider.sendCode(email)).status).toBe(429);
      expect(provider.mailAttempts).toHaveLength(attempts);
    });
  });

  it.each([
    ["another code type", { type: "forget-password" }],
    ["no code type", { type: undefined }],
    ["an invalid address", { email: "not-an-address" }],
  ])(
    "refuses %s without mailing or using up a send",
    async (_case, body: Record<string, unknown>) => {
      const { email } = await onboardedUser();
      const target = typeof body.email === "string" ? body.email : email;
      const attempts = provider.mailAttempts.length;
      const used = await usedSendSlots(target);
      const res = await provider.sendCode(email, undefined, body);
      expect(res.status).toBe(400);
      expect(provider.mailAttempts).toHaveLength(attempts);
      expect(await usedSendSlots(target)).toBe(used);
    },
  );

  it("refuses an untrusted origin without mailing or using up a send", async () => {
    const strict = createTestProvider({ checkOrigins: true });
    try {
      const email = newEmail();
      const res = await strict.sendCode(
        email,
        undefined,
        {},
        {
          origin: "https://evil.example",
        },
      );
      expect(res.status).toBe(403);
      expect(strict.mailAttempts).toEqual([]);
      expect(await usedSendSlots(email)).toBe(0);
      expect((await strict.sendCode(email)).status).toBe(200);
      expect(strict.mailAttempts).toEqual([email]);
    } finally {
      await strict.close();
    }
  });

  it("reports a failed email and gives the send back", async () => {
    const email = newEmail();
    provider.failNextSendTo.add(email);
    const failed = await provider.sendCode(email);
    expect(failed.status).toBe(503);
    expect(await failed.json()).toMatchObject({
      message: "We couldn't send your code. Try again in a minute.",
    });
    expect(await usedSendSlots(email)).toBe(0);

    const retried = await provider.sendCode(email);
    expect(retried.status).toBe(200);
    expect(provider.sentCodes.get(email)).toBeTruthy();
    expect(await usedSendSlots(email)).toBe(1);
  });

  it("accepts a code for 5 minutes and refuses it after", async () => {
    const minute = 60_000;
    const onTime = newEmail();
    const late = newEmail();
    await withClock(async (at) => {
      await provider.sendCode(onTime);
      await provider.sendCode(late);
      at(5 * minute - 1000);
      const accepted = await provider.request("/sign-in/email-otp", {
        json: { email: onTime, otp: provider.sentCodes.get(onTime) },
      });
      expect(accepted.status).toBe(200);
      expect(cookieFrom(accepted)).toContain("session_token");
      at(5 * minute + 1000);
      const refused = await provider.request("/sign-in/email-otp", {
        json: { email: late, otp: provider.sentCodes.get(late) },
      });
      expect(refused.status).toBe(400);
      expect(cookieFrom(refused)).not.toContain("session_token");
    });
  });
});

describe("switched-off endpoints", () => {
  it.each([
    "/update-user",
    "/email-otp/request-password-reset",
    "/forget-password/email-otp",
    "/email-otp/request-email-change",
  ])("answers %s with 404", async (path) => {
    const { cookie } = await onboardedUser();
    const res = await provider.request(path, {
      json: { email: "x@example.com", name: "Changed" },
      cookie,
    });
    expect(res.status).toBe(404);
  });

  it("answers the jwt plugin's /token with 404 and puts no JWT on /get-session", async () => {
    const { cookie } = await onboardedUser();
    const token = await provider.request("/token", { cookie });
    expect(token.status).toBe(404);
    const session = await provider.request("/get-session", { cookie });
    expect(session.status).toBe(200);
    expect(
      ((await session.json()) as { user?: unknown } | null)?.user,
    ).toBeTruthy();
    expect(session.headers.get("set-auth-jwt")).toBeNull();
  });

  it("offers no client_credentials grant", async () => {
    const discovery = (await (
      await provider.request("/.well-known/openid-configuration")
    ).json()) as { grant_types_supported?: string[] };
    expect(discovery.grant_types_supported).toEqual(
      expect.arrayContaining(["authorization_code", "refresh_token"]),
    );
    expect(discovery.grant_types_supported).not.toContain("client_credentials");

    const { clientId: m2m } = await provider.registerClient({
      grantTypes: ["client_credentials"],
    });
    const res = await provider.request("/oauth2/token", {
      form: { grant_type: "client_credentials", client_id: m2m },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: "unsupported_grant_type",
    });
  });

  it("refuses dynamic client registration", async () => {
    const res = await provider.request("/oauth2/register", {
      json: {
        redirect_uris: ["https://evil.example/cb"],
        token_endpoint_auth_method: "none",
      },
    });
    expect(res.status).toBe(403);
    const discovery = (await (
      await provider.request("/.well-known/openid-configuration")
    ).json()) as Record<string, unknown>;
    expect(discovery.registration_endpoint ?? null).toBeNull();
  });

  it("refuses client registration from a signed-in user", async () => {
    const { cookie } = await onboardedUser();
    const res = await provider.request("/oauth2/create-client", {
      json: { redirect_uris: ["https://evil.example/cb"] },
      cookie,
    });
    expect(res.status).toBe(401);
  });
});

describe("end session", () => {
  it("signs the user out and returns to the app", async () => {
    const { cookie } = await onboardedUser();
    const { verifier, challenge } = pkce();
    const params = await redirectedCode(await authorize(cookie, {}, challenge));
    const body = (await (
      await exchange(params.get("code")!, verifier)
    ).json()) as Record<string, string>;
    expect(decodeJwt(body.id_token!).iss).toBe(ISSUER);

    const url = new URL(`${ISSUER}/oauth2/end-session`);
    url.searchParams.set("id_token_hint", body.id_token!);
    url.searchParams.set(
      "post_logout_redirect_uri",
      `${REDIRECT_URI}/signed-out`,
    );
    const res = await provider.request(url.toString(), { cookie });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain(`${REDIRECT_URI}/signed-out`);

    const after = await provider.request("/get-session", { cookie });
    expect(await after.json()).toBeNull();
  });

  it("never redirects to an unregistered post-logout URI", async () => {
    const { cookie } = await onboardedUser();
    const { verifier, challenge } = pkce();
    const code = await codeFor(cookie, {}, challenge);
    const { id_token } = await tokensFor(code, verifier);

    const url = new URL(`${ISSUER}/oauth2/end-session`);
    url.searchParams.set("id_token_hint", id_token!);
    url.searchParams.set("post_logout_redirect_uri", "https://evil.example/");
    const res = await provider.request(url.toString(), { cookie });
    expect(res.headers.get("location") ?? "").not.toContain("evil.example");
  });
});
