import { betterAuth } from "better-auth";
import { PHASE_PRODUCTION_BUILD } from "next/constants";

import { sendSignInCode } from "~/lib/sign-in-email";
import { betterAuthLogger } from "~/lib/logging";
import { db } from "~/lib/db";
import { buildAuthOptions } from "~/lib/provider-options";
import { env } from "~/env";

/** The OpenID Connect provider, mounted at /api/auth. */
export const auth = betterAuth(
  buildAuthOptions({
    db,
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    apiAudience: env.F3_API_AUDIENCE,
    building: process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD,
    sendSignInCode,
    allowLocalhostRedirects: env.NODE_ENV !== "production",
    logger: betterAuthLogger,
  }),
);
