import { afterEach, describe, expect, it } from "vitest";

import type { SsoClientOptions } from "./client.ts";
import { createSsoClient } from "./client.ts";
import { SsoError } from "./errors.ts";
import type {
  MockProvider,
  MockProviderOptions,
} from "./testing/mock-provider.ts";
import {
  API_AUDIENCE,
  CLIENT_ID,
  ISSUER,
  POST_LOGOUT_URI,
  REDIRECT_URI,
  startMockProvider,
} from "./testing/mock-provider.ts";

let provider: MockProvider | undefined;

afterEach(async () => {
  await provider?.close();
  provider = undefined;
});

async function setup(
  providerOptions: MockProviderOptions = {},
  clientOptions: Partial<SsoClientOptions> = {},
) {
  provider = await startMockProvider(providerOptions);
  const client = createSsoClient({
    issuer: ISSUER,
    clientId: CLIENT_ID,
    redirectUri: REDIRECT_URI,
    postLogoutRedirectUri: POST_LOGOUT_URI,
    ...clientOptions,
  });
  return { provider, client };
}

async function rejection(promise: Promise<unknown>): Promise<SsoError> {
  const err = await promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(SsoError);
  return err as SsoError;
}

describe("createSsoClient options", () => {
  it("refuses a scope without openid", () => {
    expect(() =>
      createSsoClient({
        issuer: ISSUER,
        clientId: CLIENT_ID,
        redirectUri: REDIRECT_URI,
        postLogoutRedirectUri: POST_LOGOUT_URI,
        scope: "profile email",
      }),
    ).toThrow(/openid/);
  });

  it("accepts an http issuer on localhost", () => {
    expect(() =>
      createSsoClient({
        issuer: "http://localhost:3004/api/auth",
        clientId: CLIENT_ID,
        redirectUri: REDIRECT_URI,
        postLogoutRedirectUri: POST_LOGOUT_URI,
      }),
    ).not.toThrow();
  });

  it("refuses an http issuer that isn't localhost", () => {
    expect(() =>
      createSsoClient({
        issuer: "http://auth.example.com/api/auth",
        clientId: CLIENT_ID,
        redirectUri: REDIRECT_URI,
        postLogoutRedirectUri: POST_LOGOUT_URI,
      }),
    ).toThrow(/https/);
  });
});

describe("beginLogin", () => {
  it("builds an authorization request from discovery with PKCE S256, state, nonce and the resource", async () => {
    const { client } = await setup({}, { resource: API_AUDIENCE });
    const { url, transaction } = await client.beginLogin({
      returnTo: "/events?id=1",
      prompt: "none",
    });
    const request = new URL(url);
    expect(`${request.origin}${request.pathname}`).toBe(
      `${ISSUER}/oauth2/authorize`,
    );
    const params = Object.fromEntries(request.searchParams);
    expect(params).toMatchObject({
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      response_type: "code",
      scope: "openid profile email",
      state: transaction.state,
      nonce: transaction.nonce,
      code_challenge_method: "S256",
      prompt: "none",
      resource: API_AUDIENCE,
    });
    expect(params.code_challenge).toMatch(/^[\w-]{43}$/);
    expect(transaction.returnTo).toBe("/events?id=1");
  });

  it("gives every login its own state, nonce and verifier", async () => {
    const { client } = await setup();
    const a = (await client.beginLogin()).transaction;
    const b = (await client.beginLogin()).transaction;
    expect(a.state).not.toBe(b.state);
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.codeVerifier).not.toBe(b.codeVerifier);
  });

  it.each([
    "https://evil.example/",
    "//evil.example",
    "/\\evil.example",
    "events",
  ])("replaces the unsafe returnTo %s with /", async (returnTo) => {
    const { client } = await setup();
    const { transaction } = await client.beginLogin({ returnTo });
    expect(transaction.returnTo).toBe("/");
  });

  it("leaves out prompt and resource when they aren't set", async () => {
    const { client } = await setup();
    const { url } = await client.beginLogin();
    const params = new URL(url).searchParams;
    expect(params.has("prompt")).toBe(false);
    expect(params.has("resource")).toBe(false);
  });

  it("fails as discovery_failed when the discovery document names another issuer", async () => {
    const { client } = await setup({
      discovery: { issuer: "https://other.test/api/auth" },
    });
    expect((await rejection(client.beginLogin())).code).toBe(
      "discovery_failed",
    );
  });

  it("fails as provider_unavailable when the provider can't be reached, and retries discovery next time", async () => {
    let calls = 0;
    const { client } = await setup(
      {},
      {
        fetch: (input, init) => {
          calls += 1;
          if (calls === 1) return Promise.reject(new TypeError("fetch failed"));
          return fetch(input, init);
        },
      },
    );
    expect((await rejection(client.beginLogin())).code).toBe(
      "provider_unavailable",
    );
    await expect(client.beginLogin()).resolves.toHaveProperty("url");
  });
});

describe("completeLogin", () => {
  it("returns the tokens and the userinfo profile", async () => {
    const { client, provider } = await setup({}, { resource: API_AUDIENCE });
    const { url, transaction } = await client.beginLogin();
    const login = await client.completeLogin(
      provider.authorize(url),
      transaction,
    );
    expect(login.user).toEqual({
      sub: "42",
      name: "Pat",
      email: "pat@example.com",
      emailVerified: true,
      picture: "https://img.test/pat.png",
    });
    expect(login.accessToken).toBeTruthy();
    expect(login.idToken).toBeTruthy();
    expect(login.refreshToken).toBeUndefined();
    const now = Math.floor(Date.now() / 1000);
    expect(login.expiresAt).toBeGreaterThanOrEqual(now + 3590);
    expect(login.expiresAt).toBeLessThanOrEqual(now + 3600);
    expect(provider.tokenRequests[0]?.get("resource")).toBe(API_AUDIENCE);
  });

  it("leaves out profile claims userinfo doesn't send, and treats a missing email_verified as false", async () => {
    const { client, provider } = await setup({ userinfo: { sub: "42" } });
    const { url, transaction } = await client.beginLogin();
    const login = await client.completeLogin(
      provider.authorize(url),
      transaction,
    );
    expect(login.user).toEqual({ sub: "42", emailVerified: false });
  });

  it("reads the callback against the registered redirect URI, whatever host the app saw", async () => {
    const { client, provider } = await setup();
    const { url, transaction } = await client.beginLogin();
    const seen = new URL(provider.authorize(url));
    const internal = `http://10.0.0.5:8080/callback${seen.search}`;
    await expect(
      client.completeLogin(internal, transaction),
    ).resolves.toHaveProperty("user.sub", "42");
    expect(provider.tokenRequests[0]?.get("redirect_uri")).toBe(REDIRECT_URI);
  });

  it("returns the refresh token when the provider issues one", async () => {
    const { client, provider } = await setup({ refreshToken: true });
    const { url, transaction } = await client.beginLogin();
    const login = await client.completeLogin(
      provider.authorize(url),
      transaction,
    );
    expect(login.refreshToken).toMatch(/^rt-/);
  });

  it("refuses a callback whose state doesn't match", async () => {
    const { client, provider } = await setup();
    const { url, transaction } = await client.beginLogin();
    const callback = provider.authorize(url);
    const err = await rejection(
      client.completeLogin(callback, { ...transaction, state: "other" }),
    );
    expect(err.code).toBe("state_mismatch");
    expect(provider.tokenRequests).toHaveLength(0);
  });

  it("refuses an error response whose state doesn't match", async () => {
    const { client } = await setup();
    const { transaction } = await client.beginLogin();
    const err = await rejection(
      client.completeLogin(
        `${REDIRECT_URI}?error=login_required&state=other`,
        transaction,
      ),
    );
    expect(err.code).toBe("state_mismatch");
  });

  it("reports the provider's error code from the callback", async () => {
    const { client } = await setup();
    const { transaction } = await client.beginLogin({ prompt: "none" });
    const err = await rejection(
      client.completeLogin(
        `${REDIRECT_URI}?error=login_required&error_description=no+session&state=${transaction.state}`,
        transaction,
      ),
    );
    expect(err.code).toBe("login_required");
    expect(err.description).toBe("no session");
  });

  it("refuses a wrong PKCE verifier with the provider's invalid_grant", async () => {
    const { client, provider } = await setup();
    const { url, transaction } = await client.beginLogin();
    const err = await rejection(
      client.completeLogin(provider.authorize(url), {
        ...transaction,
        codeVerifier: "x".repeat(43),
      }),
    );
    expect(err.code).toBe("invalid_grant");
  });

  it("refuses an id_token whose nonce doesn't match", async () => {
    const { client, provider } = await setup();
    const { url, transaction } = await client.beginLogin();
    const err = await rejection(
      client.completeLogin(provider.authorize(url), {
        ...transaction,
        nonce: "other",
      }),
    );
    expect(err.code).toBe("invalid_response");
  });

  it.each<[string, MockProviderOptions]>([
    ["a wrong iss", { idTokenClaims: { iss: "https://other.test/api/auth" } }],
    ["a wrong aud", { idTokenClaims: { aud: "another-client" } }],
    [
      "an exp in the past",
      { idTokenClaims: { exp: Math.floor(Date.now() / 1000) - 3600 } },
    ],
    ["an algorithm other than RS256", { idTokenAlg: "PS256" }],
    ["a signature from an unpublished key", { idTokenUnpublishedKey: true }],
  ])("refuses an id_token with %s", async (_, options) => {
    const { client, provider } = await setup(options);
    const { url, transaction } = await client.beginLogin();
    const err = await rejection(
      client.completeLogin(provider.authorize(url), transaction),
    );
    expect(err.code).toBe("invalid_response");
  });

  it("fails as provider_unavailable when the keys can't be fetched", async () => {
    const { client, provider } = await setup({ jwksStatus: 500 });
    const { url, transaction } = await client.beginLogin();
    const err = await rejection(
      client.completeLogin(provider.authorize(url), transaction),
    );
    expect(err.code).toBe("provider_unavailable");
  });
});

describe("completeLogin, malformed responses", () => {
  it("refuses userinfo for another subject", async () => {
    const { client, provider } = await setup({ userinfo: { sub: "99" } });
    const { url, transaction } = await client.beginLogin();
    const err = await rejection(
      client.completeLogin(provider.authorize(url), transaction),
    );
    expect(err.code).toBe("invalid_response");
  });

  it("refuses a token response without expires_in", async () => {
    const { client, provider } = await setup({ omitExpiresIn: true });
    const { url, transaction } = await client.beginLogin();
    const err = await rejection(
      client.completeLogin(provider.authorize(url), transaction),
    );
    expect(err.code).toBe("invalid_response");
  });
});

describe("refresh", () => {
  it("exchanges a refresh token for a new access token and rotates it", async () => {
    const { client, provider } = await setup(
      { refreshToken: true },
      { resource: API_AUDIENCE },
    );
    const { url, transaction } = await client.beginLogin();
    const login = await client.completeLogin(
      provider.authorize(url),
      transaction,
    );
    const refreshed = await client.refresh(login.refreshToken!);
    expect(refreshed.accessToken).toBeTruthy();
    expect(refreshed.refreshToken).toMatch(/^rt-/);
    expect(refreshed.refreshToken).not.toBe(login.refreshToken);
    expect(refreshed.idToken).toBeUndefined();
    expect(provider.tokenRequests.at(-1)?.get("resource")).toBe(API_AUDIENCE);
  });

  it("reports invalid_grant for a used or unknown refresh token", async () => {
    const { client } = await setup({ refreshToken: true });
    expect((await rejection(client.refresh("rt-unknown"))).code).toBe(
      "invalid_grant",
    );
  });
});

describe("endSessionUrl", () => {
  it("points at end_session_endpoint with id_token_hint and the post-logout URI", async () => {
    const { client } = await setup();
    const url = new URL(
      await client.endSessionUrl({ idTokenHint: "id-token", state: "s1" }),
    );
    expect(`${url.origin}${url.pathname}`).toBe(`${ISSUER}/oauth2/end-session`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      id_token_hint: "id-token",
      post_logout_redirect_uri: POST_LOGOUT_URI,
      client_id: CLIENT_ID,
      state: "s1",
    });
  });

  it("fails when discovery lists no end_session_endpoint", async () => {
    const { client } = await setup({
      discovery: { end_session_endpoint: undefined },
    });
    expect(
      (await rejection(client.endSessionUrl({ idTokenHint: "x" }))).code,
    ).toBe("discovery_failed");
  });
});
