"use client";

import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { createAuthClient } from "better-auth/react";
import { emailOTPClient } from "better-auth/client/plugins";

/**
 * Browser client for the provider on this origin. oauthProviderClient adds
 * the page's signed authorization query to sign-in, onboarding and consent
 * requests, so the provider resumes the authorization request afterwards.
 */
export const authClient = createAuthClient({
  plugins: [emailOTPClient(), oauthProviderClient()],
});
