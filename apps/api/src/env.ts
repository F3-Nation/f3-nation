import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

export const env = createEnv({
  clientPrefix: "NEXT_PUBLIC_",
  shared: {
    NODE_ENV: z
      .enum(["development", "production", "test"])
      .default("development"),
    NEXT_PUBLIC_CHANNEL: z.enum([
      "local",
      "ci",
      "branch",
      "dev",
      "staging",
      "prod",
    ]),
    // PostHog error tracking (server-side pipeline via @acme/observability).
    // Optional: absence disables capture without crashing anything. Kept
    // NEXT_PUBLIC_-prefixed for parity with map and the shared deploy
    // workflow, though this app no longer has a client bundle.
    NEXT_PUBLIC_POSTHOG_KEY: z.string().optional(),
  },
  /**
   * Specify your server-side environment variables schema here.
   * This way you can ensure the app isn't built with invalid env vars.
   */
  server: {
    AUTH_SECRET: z.string().min(1),
    // Optional bind address. Unset, the API listens on every interface, as
    // Cloud Run needs.
    F3_API_HOST: z.string().min(1).optional(),
    // DB connection strings consumed by @acme/db. This schema only declares and
    // validates them; the DATABASE_URL -> TEST_DATABASE_URL switch for
    // NODE_ENV=test happens in getDbUrl() (packages/db), not here.
    DATABASE_URL: z.string().min(1).optional(),
    TEST_DATABASE_URL: z.string().min(1).optional(),
    // The OpenID Connect provider's issuer, exactly as its tokens' `iss`
    // states it (`<origin>/api/auth`), and this API's resource identifier,
    // which a provider token's `aud` must include.
    AUTH_ISSUER: z.url(),
    F3_API_AUDIENCE: z.url(),
    NODE_ENV: z
      .enum(["development", "production", "test"])
      .default("development"),
  },
  /**
   * Specify your client-side environment variables schema here.
   * For them to be exposed to the client, prefix them with `NEXT_PUBLIC_`.
   */
  client: {
    NEXT_PUBLIC_API_URL: z.string().min(1),
    // NEXT_PUBLIC_CLIENTVAR: z.string(),
  },
  /**
   * env-core has no bundler integration, so every var (client and server) must be
   * listed explicitly here — server vars aren't auto-filled.
   */
  runtimeEnvStrict: {
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
    NODE_ENV: process.env.NODE_ENV,
    NEXT_PUBLIC_CHANNEL: process.env.NEXT_PUBLIC_CHANNEL,
    NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY,
    AUTH_SECRET: process.env.AUTH_SECRET,
    F3_API_HOST: process.env.F3_API_HOST,
    DATABASE_URL: process.env.DATABASE_URL,
    TEST_DATABASE_URL: process.env.TEST_DATABASE_URL,
    AUTH_ISSUER: process.env.AUTH_ISSUER,
    F3_API_AUDIENCE: process.env.F3_API_AUDIENCE,
  },
  skipValidation:
    !!process.env.CI ||
    !!process.env.SKIP_ENV_VALIDATION ||
    process.env.npm_lifecycle_event === "lint",
});
