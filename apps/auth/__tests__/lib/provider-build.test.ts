import { betterAuth } from "better-auth";
import { drizzle } from "drizzle-orm/postgres-js";
import { describe, expect, it } from "vitest";

import { buildAuthOptions } from "~/lib/provider-options";

const withoutAudience = (building?: boolean) => () =>
  betterAuth(
    buildAuthOptions({
      db: drizzle.mock(),
      baseURL: "http://localhost:3004",
      secret: "build-time-secret-at-least-32-characters",
      apiAudience: undefined,
      building,
      sendSignInCode: () => Promise.resolve(),
      allowLocalhostRedirects: false,
    }),
  );

describe("a missing API audience", () => {
  // `next build` loads every route with env validation skipped, so the
  // provider is constructed once without F3_API_AUDIENCE.
  it("is allowed while next build constructs the provider", () => {
    expect(withoutAudience(true)).not.toThrow();
  });

  it("stops the provider from starting at runtime", () => {
    expect(withoutAudience()).toThrow("F3_API_AUDIENCE is not set");
  });
});

describe("localhost redirect URIs", () => {
  const insecureRedirects = (allowLocalhostRedirects: boolean) => {
    const plugin = buildAuthOptions({
      db: drizzle.mock(),
      baseURL: "http://localhost:3004",
      secret: "build-time-secret-at-least-32-characters",
      apiAudience: "https://api.example",
      sendSignInCode: () => Promise.resolve(),
      allowLocalhostRedirects,
    }).plugins.find((p) => p.id === "oauth-provider");
    return (
      plugin as
        | { options?: { allowInsecureRedirectUri?: (url: URL) => boolean } }
        | undefined
    )?.options?.allowInsecureRedirectUri;
  };

  it("allows plain-http localhost only in local development", () => {
    const allow = insecureRedirects(true);
    expect(allow?.(new URL("http://localhost:3000/callback"))).toBe(true);
    expect(allow?.(new URL("http://example.com/callback"))).toBe(false);
    expect(insecureRedirects(false)).toBeUndefined();
  });
});
