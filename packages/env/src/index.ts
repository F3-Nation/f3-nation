import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

export const env = createEnv({
  server: {
    AUTH_SECRET:
      process.env.NODE_ENV === "production"
        ? z.string().min(1)
        : z.string().min(1).optional(),
    // DB connection string consumed by @acme/db. This schema only declares and
    // validates it; the DATABASE_URL -> TEST_DATABASE_URL switch for
    // NODE_ENV=test happens in getDbUrl() (packages/db), not here.
    DATABASE_URL: z.string().min(1).optional(),
    EMAIL_SERVER: z.string().min(1),
    EMAIL_FROM: z.string().min(1),
    NODE_ENV: z
      .enum(["development", "production", "test"])
      .default("development"),
    LOG_LEVEL: z
      .enum(["trace", "debug", "info", "warn", "error", "fatal"])
      .default("info"),
    EMAIL_ADMIN_DESTINATIONS: z.string().min(1),
    // Comma-separated addresses told when someone declines an account merge.
    // Unset, EMAIL_ADMIN_DESTINATIONS gets those emails.
    EMAIL_IT_DESTINATIONS: z.string().min(1).optional(),
    EMAIL_REGION_IN_A_BOX_CC: z.string().min(1).optional(),
    // Test-only database override; not used by normal local dev or production.
    TEST_DATABASE_URL: z.string().min(1).optional(),
    API_KEY: z.string().min(1),
    SUPER_ADMIN_API_KEY: z.string().min(1).optional(),
    // Strava OAuth client used only by the credential endpoints. Unset, those
    // endpoints fail closed. The client id is also in the bot's authorize URL.
    STRAVA_CLIENT_ID: z.string().min(1).optional(),
    STRAVA_CLIENT_SECRET: z.string().min(1).optional(),
    // Where feedback goes: `github` or `local`, a stand-in that creates
    // nothing. Unset, feedback is off. Only declared here;
    // packages/api/src/feedback-config.ts checks these, and throws at startup
    // on a bad value. The GitHub ones are required when the destination is
    // `github`.
    FEEDBACK_DESTINATION: z.string().optional(),
    FEEDBACK_GITHUB_REPOSITORY: z.string().optional(),
    FEEDBACK_GITHUB_APP_ID: z.string().optional(),
    FEEDBACK_GITHUB_INSTALLATION_ID: z.string().optional(),
    FEEDBACK_GITHUB_PRIVATE_KEY: z.string().optional(),
    NOTIFY_WEBHOOK_URLS_COMMA_SEPARATED: z.string().optional(),
    GCS_EMULATOR_HOST: z.string().optional(),
    // Comma-separated auth server origins whose JWTs packages/api accepts.
    // Only declared here; the format is checked by
    // packages/api/src/trusted-issuers.ts, which throws at startup on a
    // malformed entry. Unset and empty both mean "accept no JWT".
    AUTH_TRUSTED_ISSUERS: z.string().optional(),
    // Comma-separated OAuth client ids whose user access tokens packages/api
    // accepts. Only declared here; packages/api/src/trusted-client-ids.ts
    // parses it. Unset and empty both mean "accept no JWT".
    AUTH_TRUSTED_CLIENT_IDS: z.string().optional(),
    // Shared with the map and admin proxies, which send it with the browser's
    // IP so the API rate-limits each visitor separately. Unset, the API
    // ignores proxy-reported IPs and keys proxied traffic on the proxy's IP.
    PROXY_CLIENT_IP_SECRET: z.string().min(32).optional(),
  },
  client: {
    NEXT_PUBLIC_ADMIN_URL: z.string().min(1).optional(),
    NEXT_PUBLIC_API_URL: z.string().min(1),
    NEXT_PUBLIC_AUTH_URL: z.url().optional(),
    NEXT_PUBLIC_MAP_URL: z.string().min(1),
    // Base URL of the Me app, for links in emails. Unset, staging and
    // prod use their own host, and other channels localhost:3003.
    NEXT_PUBLIC_ME_URL: z.url().optional(),
    NEXT_PUBLIC_CHANNEL: z.enum([
      "local",
      "ci",
      "branch",
      "dev",
      "staging",
      "prod",
    ]),
  },
  experimental__runtimeEnv: {
    NEXT_PUBLIC_ADMIN_URL: process.env.NEXT_PUBLIC_ADMIN_URL,
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
    NEXT_PUBLIC_AUTH_URL: process.env.NEXT_PUBLIC_AUTH_URL,
    NEXT_PUBLIC_MAP_URL: process.env.NEXT_PUBLIC_MAP_URL,
    NEXT_PUBLIC_ME_URL: process.env.NEXT_PUBLIC_ME_URL,
    NEXT_PUBLIC_CHANNEL: process.env.NEXT_PUBLIC_CHANNEL,
  },
  skipValidation: !!process.env.CI || !!process.env.SKIP_ENV_VALIDATION,
});
