import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { eq } from "@acme/db";
import { users } from "@acme/db/schema/schema";
import type { SsoClient } from "@f3nation/sso";
import {
  createAccessTokenVerifier,
  createSsoClient,
  SsoError,
} from "@f3nation/sso";

import { saveOnboarding } from "~/lib/onboarding";
import type { TestProvider } from "../support/provider";
import {
  API_AUDIENCE,
  BASE_URL,
  createTestProvider,
  ISSUER,
  REDIRECT_URI,
} from "../support/provider";

// The package's client and verifier, signing in against the provider's real
// Better Auth configuration: the contract both sides of the sign-in rely on.

let provider: TestProvider;
let client: SsoClient;
let clientId: string;

/** Sends the package's requests straight to the provider's handler. */
const providerFetch: typeof fetch = (input, init) =>
  provider.auth.handler(new Request(input, init));

beforeAll(async () => {
  provider = createTestProvider();
  ({ clientId } = await provider.registerClient());
  client = createSsoClient({
    issuer: ISSUER,
    clientId,
    redirectUri: REDIRECT_URI,
    postLogoutRedirectUri: `${REDIRECT_URI}/signed-out`,
    resource: API_AUDIENCE,
    fetch: providerFetch,
  });
});

afterAll(async () => {
  await provider.close();
});

async function onboardedUser() {
  const email = `sso-client-${Date.now()}@example.com`;
  const { cookie } = await provider.signIn(email);
  const [row] = await provider.db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email));
  const saved = await saveOnboarding(provider.db, row!.id, {
    firstName: "Pat",
    lastName: "Smith",
    f3Name: "Pat",
  });
  expect(saved).toEqual({ ok: true });
  return { email, cookie, userId: row!.id };
}

/** Follows the authorization request as the signed-in browser would. */
async function callbackFor(url: string, cookie: string) {
  const res = await provider.request(url, { cookie });
  expect(res.status).toBe(302);
  const location = new URL(res.headers.get("location")!, BASE_URL);
  expect(`${location.origin}${location.pathname}`).toBe(REDIRECT_URI);
  return location.href;
}

describe("@f3nation/sso against the provider", () => {
  it("signs in, reads the profile from userinfo, and the API verifier accepts the access token", async () => {
    const { email, cookie, userId } = await onboardedUser();
    const { url, transaction } = await client.beginLogin({
      returnTo: "/events",
    });

    const login = await client.completeLogin(
      await callbackFor(url, cookie),
      transaction,
    );

    expect(login.user).toEqual({
      sub: String(userId),
      name: "Pat",
      email,
      emailVerified: true,
    });
    expect(login.refreshToken).toBeUndefined();

    const verifier = createAccessTokenVerifier({
      issuer: ISSUER,
      audience: API_AUDIENCE,
      fetch: providerFetch,
    });
    const verified = await verifier.verify(login.accessToken);
    expect(verified).toMatchObject({ sub: String(userId), clientId });
    expect(verified.scope).toEqual(
      expect.arrayContaining(["openid", "profile", "email"]),
    );
  });

  it("gets login_required from a prompt=none login with no provider session", async () => {
    const { url, transaction } = await client.beginLogin({ prompt: "none" });
    const res = await provider.request(url);
    const callback = res.headers.get("location")!;
    const err = await client
      .completeLogin(new URL(callback, BASE_URL), transaction)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SsoError);
    expect((err as SsoError).code).toBe("login_required");
  });

  it("refuses the id_token as an API access token", async () => {
    const { cookie } = await onboardedUser();
    const { url, transaction } = await client.beginLogin();
    const login = await client.completeLogin(
      await callbackFor(url, cookie),
      transaction,
    );
    const verifier = createAccessTokenVerifier({
      issuer: ISSUER,
      audience: API_AUDIENCE,
      fetch: providerFetch,
    });
    await expect(verifier.verify(login.idToken)).rejects.toMatchObject({
      code: "invalid_token",
    });
  });

  it("builds a sign-out URL on the provider's end_session_endpoint", async () => {
    const url = new URL(await client.endSessionUrl({ idTokenHint: "hint" }));
    expect(url.href.startsWith(`${ISSUER}/`)).toBe(true);
    expect(url.searchParams.get("post_logout_redirect_uri")).toBe(
      `${REDIRECT_URI}/signed-out`,
    );
  });
});
