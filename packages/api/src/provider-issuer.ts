/**
 * The OpenID Connect provider whose access tokens packages/api accepts by
 * issuer and audience (docs/specs/sso.md, "API").
 *
 * AUTH_ISSUER is the provider's issuer, exactly as its tokens' `iss` states
 * it (`<origin>/api/auth`). F3_API_AUDIENCE is this API's resource
 * identifier, which a token's `aud` must include. The provider's keys are
 * found through `<issuer>/.well-known/openid-configuration`, never at a
 * hard-coded path.
 *
 * Which apps may call the API is decided at the provider: only clients linked
 * to the API resource get a token with this `aud`. So, unlike the issuers in
 * AUTH_TRUSTED_ISSUERS, this path has no client allowlist and no `token_use`
 * check (an id_token's `aud` is a client id, never the API).
 */

interface ProviderIssuer {
  issuer: string;
  audience: string;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Parse AUTH_ISSUER and F3_API_AUDIENCE. Both unset (or empty) turns the
 * provider path off. One without the other, a value that isn't a URL, or an
 * issuer that isn't https (http only for loopback hosts, since its keys are
 * fetched from it) throws, so a typo fails the deploy at startup instead of
 * turning every provider token into a 401. The audience is only an
 * identifier compared to `aud`, so any URL scheme is accepted.
 */
export function providerIssuer(
  rawIssuer: string | undefined,
  rawAudience: string | undefined,
): ProviderIssuer | null {
  const issuer = rawIssuer?.trim() ?? "";
  const audience = rawAudience?.trim() ?? "";
  if (!issuer && !audience) return null;
  if (!issuer || !audience) {
    throw new Error(
      `AUTH_ISSUER and F3_API_AUDIENCE must be set together (${issuer ? "F3_API_AUDIENCE" : "AUTH_ISSUER"} is missing)`,
    );
  }
  checkUrl("AUTH_ISSUER", issuer, { requireHttps: true });
  checkUrl("F3_API_AUDIENCE", audience, { requireHttps: false });
  // Compared to `iss` and `aud` exactly, so the values are kept as written.
  return { issuer, audience };
}

function checkUrl(
  name: string,
  value: string,
  { requireHttps }: { requireHttps: boolean },
): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Invalid ${name} "${value}": not a URL`);
  }
  if (
    requireHttps &&
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname))
  ) {
    throw new Error(
      `Invalid ${name} "${value}": must use https (http is allowed only for localhost)`,
    );
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(
      `Invalid ${name} "${value}": must not carry credentials, a query or a fragment`,
    );
  }
}
