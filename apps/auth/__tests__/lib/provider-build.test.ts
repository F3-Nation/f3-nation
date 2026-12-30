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
