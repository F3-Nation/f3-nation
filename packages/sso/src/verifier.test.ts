import { generateKeyPair } from "jose";
import { afterEach, describe, expect, it } from "vitest";

import { SsoError } from "./errors.ts";
import type {
  MockProvider,
  MockProviderOptions,
} from "./testing/mock-provider.ts";
import {
  API_AUDIENCE,
  CLIENT_ID,
  ISSUER,
  startMockProvider,
} from "./testing/mock-provider.ts";
import { createAccessTokenVerifier } from "./verifier.ts";

let provider: MockProvider | undefined;

afterEach(async () => {
  await provider?.close();
  provider = undefined;
});

async function setup(options: MockProviderOptions = {}) {
  provider = await startMockProvider(options);
  const verifier = createAccessTokenVerifier({
    issuer: ISSUER,
    audience: API_AUDIENCE,
  });
  return { provider, verifier };
}

async function codeOf(promise: Promise<unknown>) {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(SsoError);
  return (err as SsoError).code;
}

describe("createAccessTokenVerifier", () => {
  it("bounds the discovery request with a timeout, and fails as jwks_unavailable when it fires", async () => {
    let signal: AbortSignal | null | undefined;
    const verifier = createAccessTokenVerifier({
      issuer: ISSUER,
      audience: API_AUDIENCE,
      fetch: (_input, init) => {
        signal = init?.signal;
        return Promise.reject(
          new DOMException("The operation timed out.", "TimeoutError"),
        );
      },
    });
    expect(await codeOf(verifier.verify("a.b.c"))).toBe("jwks_unavailable");
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);
  });

  it("accepts a token for the audience and returns its claims", async () => {
    const { provider, verifier } = await setup();
    const token = await provider.accessToken({ resource: API_AUDIENCE });
    const result = await verifier.verify(token);
    const { exp, ...rest } = result;
    expect(rest).toEqual({
      sub: "42",
      scope: ["openid", "profile", "email"],
      clientId: CLIENT_ID,
      sid: "session-1",
    });
    const now = Math.floor(Date.now() / 1000);
    expect(exp).toBeGreaterThan(now + 3500);
    expect(exp).toBeLessThanOrEqual(now + 3600);
  });

  it("accepts an aud array that includes the audience", async () => {
    const { provider, verifier } = await setup();
    const token = await provider.accessToken({
      aud: ["https://other.test", API_AUDIENCE],
    });
    await expect(verifier.verify(token)).resolves.toHaveProperty("sub", "42");
  });

  it("falls back to azp for the client, and to no scopes", async () => {
    const { provider, verifier } = await setup();
    const token = await provider.accessToken({
      resource: API_AUDIENCE,
      client_id: undefined,
      scope: undefined,
      sid: undefined,
    });
    const result = await verifier.verify(token);
    expect(result.clientId).toBe(CLIENT_ID);
    expect(result.scope).toEqual([]);
    expect(result).not.toHaveProperty("sid");
  });

  it("refuses a token issued for another audience, such as an id_token", async () => {
    const { provider, verifier } = await setup();
    const token = await provider.accessToken();
    expect(await codeOf(verifier.verify(token))).toBe("invalid_token");
  });

  it("refuses a token from another issuer", async () => {
    const { provider, verifier } = await setup();
    const token = await provider.accessToken({
      resource: API_AUDIENCE,
      iss: "https://other.test/api/auth",
    });
    expect(await codeOf(verifier.verify(token))).toBe("invalid_token");
  });

  it("refuses an expired token as expired, allowing 60 seconds of clock drift", async () => {
    const { provider, verifier } = await setup();
    const now = Math.floor(Date.now() / 1000);
    const drifted = await provider.accessToken({
      resource: API_AUDIENCE,
      exp: now - 30,
    });
    await expect(verifier.verify(drifted)).resolves.toHaveProperty("sub");
    const expired = await provider.accessToken({
      resource: API_AUDIENCE,
      exp: now - 120,
    });
    expect(await codeOf(verifier.verify(expired))).toBe("expired");
  });

  it("refuses a token signed with another algorithm", async () => {
    const { provider, verifier } = await setup();
    const { privateKey } = await generateKeyPair("ES256");
    const token = await provider.accessToken(
      { resource: API_AUDIENCE },
      { alg: "ES256", signWith: privateKey },
    );
    expect(await codeOf(verifier.verify(token))).toBe("invalid_token");
  });

  it("refuses a token signed by a key the provider doesn't publish", async () => {
    const { provider, verifier } = await setup();
    const { privateKey } = await generateKeyPair("RS256");
    const token = await provider.accessToken(
      { resource: API_AUDIENCE },
      { signWith: privateKey },
    );
    expect(await codeOf(verifier.verify(token))).toBe("invalid_token");
  });

  it("refuses a token naming a key id the provider doesn't publish", async () => {
    const { provider, verifier } = await setup();
    const { privateKey } = await generateKeyPair("RS256");
    const token = await provider.accessToken(
      { resource: API_AUDIENCE },
      { kid: "unknown", signWith: privateKey },
    );
    expect(await codeOf(verifier.verify(token))).toBe("invalid_token");
  });

  it("refuses a malformed token", async () => {
    const { verifier } = await setup();
    expect(await codeOf(verifier.verify("not-a-jwt"))).toBe("invalid_token");
  });

  it.each<[string, MockProviderOptions]>([
    ["answers an error", { jwksStatus: 503 }],
    ["can't be reached", { jwksNetworkError: true }],
  ])("fails as jwks_unavailable when the JWKS %s", async (_, options) => {
    const { provider, verifier } = await setup(options);
    const token = await provider.accessToken({ resource: API_AUDIENCE });
    expect(await codeOf(verifier.verify(token))).toBe("jwks_unavailable");
  });

  it("fails as jwks_unavailable when discovery names another issuer, and retries discovery next time", async () => {
    const { provider } = await setup({
      discovery: { issuer: "https://other.test" },
    });
    const verifier = createAccessTokenVerifier({
      issuer: ISSUER,
      audience: API_AUDIENCE,
    });
    const token = await provider.accessToken({ resource: API_AUDIENCE });
    expect(await codeOf(verifier.verify(token))).toBe("jwks_unavailable");
    expect(await codeOf(verifier.verify(token))).toBe("jwks_unavailable");
  });

  it("fails as jwks_unavailable when discovery can't be read", async () => {
    const { provider } = await setup();
    let calls = 0;
    const verifier = createAccessTokenVerifier({
      issuer: ISSUER,
      audience: API_AUDIENCE,
      fetch: (input, init) => {
        calls += 1;
        return calls === 1
          ? Promise.resolve(new Response("down", { status: 502 }))
          : fetch(input, init);
      },
    });
    const token = await provider.accessToken({ resource: API_AUDIENCE });
    expect(await codeOf(verifier.verify(token))).toBe("jwks_unavailable");
    await expect(verifier.verify(token)).resolves.toHaveProperty("sub", "42");
  });

  it("refuses a jwks_uri that isn't https", async () => {
    const { provider } = await setup({
      discovery: { jwks_uri: "http://auth.test/api/auth/jwks" },
    });
    const verifier = createAccessTokenVerifier({
      issuer: ISSUER,
      audience: API_AUDIENCE,
    });
    const token = await provider.accessToken({ resource: API_AUDIENCE });
    expect(await codeOf(verifier.verify(token))).toBe("jwks_unavailable");
  });

  it("refuses an http issuer that isn't localhost", () => {
    expect(() =>
      createAccessTokenVerifier({
        issuer: "http://auth.example.com",
        audience: API_AUDIENCE,
      }),
    ).toThrow(/https/);
  });
});
