import { betterAuth } from "better-auth";
import { drizzle } from "drizzle-orm/postgres-js";
import { describe, expect, it } from "vitest";

import { buildAuthOptions } from "~/lib/provider-options";

// `next build` loads every route with env validation skipped, so the
// provider is constructed once without F3_API_AUDIENCE. It must not throw.
describe("building the app without its environment", () => {
  it("constructs the provider when the API audience is missing", () => {
    const build = () =>
      betterAuth(
        buildAuthOptions({
          db: drizzle.mock(),
          baseURL: "http://localhost:3004",
          secret: "build-time-secret-at-least-32-characters",
          apiAudience: undefined,
          sendSignInCode: () => Promise.resolve(),
          allowLocalhostRedirects: false,
        }),
      );
    expect(build).not.toThrow();
  });
});
