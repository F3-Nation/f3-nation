import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

export const env = createEnv({
  server: {
    API_KEY: z.string().min(1),
    AUTH_JWT_PRIVATE_KEY: z.string().min(1),
    AUTH_SECRET: z.string().min(1),
    // Better Auth's own session-signing secret — deliberately separate key
    // material from AUTH_SECRET, which stays exclusively NextAuth's.
    // Optional here (checked at the point of use in
    // apps/auth/src/lib/better-auth.ts's getAuth()) so a deploy that hasn't
    // set it just can't turn on AUTH_USE_BETTER_AUTH, rather than failing
    // env validation outright.
    BETTER_AUTH_SECRET: z.string().min(1).optional(),
    // Kill switch. Off by default: switches first-party sign-in,
    // registration, sign-out, and session reads over to the Better Auth
    // instance (apps/auth/src/lib/better-auth.ts) at the isolated
    // /api/auth2/* path, and routes /api/oauth/{authorize,token,userinfo,
    // revoke} and /.well-known/* through it — see that file's file-level
    // comment.
    AUTH_USE_BETTER_AUTH: z
      .string()
      .optional()
      .transform((v) => v === "true"),
    // The signed-in home page's link to the other F3 apps (see
    // lib/apps-directory.ts). Shown unless set to "false".
    APPS_DIRECTORY_ENABLED: z.string().optional(),
    // Where that link goes. Unset means https://apps.f3nation.com.
    // Not validated here: a bad value only hides the link (with a warning),
    // instead of failing every route that loads ~/env.
    APPS_DIRECTORY_URL: z.string().optional(),
    DATABASE_HOST: z.string().min(1),
    DATABASE_USER: z.string().min(1),
    DATABASE_PASSWORD: z.string().min(1),
    DATABASE_NAME: z.string().min(1),
    DATABASE_PORT: z.coerce.number().min(1).default(5432),
    EMAIL_FROM: z.string().min(1),
    EMAIL_SERVER: z.string().min(1),
    // Deployment channel used to separate environments in error reporting.
    // Optional so services that haven't pushed it yet fall back to NODE_ENV.
    F3_CHANNEL: z
      .enum(["local", "ci", "branch", "dev", "staging", "prod"])
      .optional(),
    NODE_ENV: z
      .enum(["development", "production", "test"])
      .default("development"),
  },
  client: {
    NEXT_PUBLIC_API_URL: z.url(),
    NEXT_PUBLIC_AUTH_URL: z.url(),
  },
  experimental__runtimeEnv: {
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
    NEXT_PUBLIC_AUTH_URL: process.env.NEXT_PUBLIC_AUTH_URL,
  },
  skipValidation: !!process.env.CI || !!process.env.SKIP_ENV_VALIDATION,
});
