/**
 * The frozen access-token contract, shared by the two sides that pin it:
 *
 * - `jwt.char.test.ts` pins the fixture that imitates auth2's
 *   signAccessToken (the producer's own test, `__tests__/lib/jwt.test.ts` in the
 *   auth2 release, pins it to the same list).
 * - `provider-live.char.test.ts` pins a token a deployed sign-in server actually
 *   issued, so a cutover (auth2 -> auth3) cannot quietly change what every
 *   relying party reads.
 *
 * Changing a list here is a contract change for packages/sso-old, apps/api,
 * apps/admin and apps/me, not a test fix; call it out in the PR the same way
 * a golden-file diff is.
 */

/** Every claim a user access token carries (signAccessToken's exact set). */
export const USER_ACCESS_TOKEN_CLAIMS = [
  "client_id",
  "email",
  "exp",
  "iat",
  "iss",
  "scope",
  "sub",
  "token_use",
] as const;

/**
 * A client_credentials token has no user behind it, so it carries the user
 * contract minus `email`, and its `sub` is the client id.
 */
export const CLIENT_ACCESS_TOKEN_CLAIMS = USER_ACCESS_TOKEN_CLAIMS.filter(
  (claim) => claim !== "email",
);

/**
 * Registered JWT claims (RFC 7519/9068, plus the IANA-registered OIDC `sid`,
 * which Better Auth adds to tokens from a sign-in) an engine may add on top of
 * the contract. No consumer reads them, so the live check tolerates exactly
 * these and nothing else: any other added claim fails it as a contract change.
 */
export const TOLERATED_EXTRA_CLAIMS = [
  "aud",
  "azp",
  "jti",
  "nbf",
  "sid",
] as const;

/** The only signing algorithm packages/sso-old and packages/api accept. */
export const ACCESS_TOKEN_ALG = "RS256";
