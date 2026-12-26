/**
 * The scopes auth3's Better Auth `oauthProvider` advertises and will issue,
 * and the only ones an OAuth client may be registered with. openid is
 * required on every client: auth3 only serves OpenID Connect requests.
 *
 * One list for every place in apps/auth that checks client scopes
 * (better-auth.ts and add-client).
 */
export const SUPPORTED_OAUTH_SCOPES = [
  "openid",
  "profile",
  "email",
  "offline_access",
] as const;

export type SupportedOAuthScope = (typeof SUPPORTED_OAUTH_SCOPES)[number];
