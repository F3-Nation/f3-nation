import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

export const env = createEnv({
  server: {
    // The provider's origin. The issuer is `${BETTER_AUTH_URL}/api/auth`.
    // Better Auth also reads this from the environment itself.
    BETTER_AUTH_URL: z.url(),
    // Signs cookies and encrypts the jwt plugin's private signing keys. Set
    // once per environment and never regenerated: a new value makes the
    // stored signing key unreadable.
    BETTER_AUTH_SECRET: z.string().min(32),
    DATABASE_HOST: z.string().min(1),
    DATABASE_USER: z.string().min(1),
    DATABASE_PASSWORD: z.string().min(1),
    DATABASE_NAME: z.string().min(1),
    DATABASE_PORT: z.coerce.number().min(1).default(5432),
    EMAIL_FROM: z.string().min(1),
    EMAIL_SERVER: z.string().min(1),
    // The API's resource identifier: the `aud` of access tokens for the API.
    F3_API_AUDIENCE: z.url(),
    // Deployment channel used to label error reports. Optional and unvalidated
    // here so a missing or misspelled value falls back in instrumentation
    // instead of failing every route that loads ~/env.
    F3_CHANNEL: z.string().optional(),
    NODE_ENV: z
      .enum(["development", "production", "test"])
      .default("development"),
  },
  client: {},
  experimental__runtimeEnv: {},
  skipValidation: !!process.env.CI || !!process.env.SKIP_ENV_VALIDATION,
});
