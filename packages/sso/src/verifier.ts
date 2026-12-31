import type { JWTVerifyGetKey } from "jose";
import { createRemoteJWKSet, customFetch, errors, jwtVerify } from "jose";

import { SsoError } from "./errors.ts";
import { parseIssuer } from "./http.ts";

export interface AccessTokenVerifierOptions {
  /** The provider's issuer, exactly as its tokens' `iss` states it. */
  issuer: string;
  /** This API's resource identifier; a token is accepted only when its `aud` includes it. */
  audience: string;
  /** Replaces `fetch` for the discovery and JWKS requests. */
  fetch?: typeof fetch;
}

export interface VerifiedAccessToken {
  /** The user the token was issued for. */
  sub: string;
  scope: string[];
  /** The client the token was issued to. */
  clientId?: string;
  /** The provider session the token belongs to. */
  sid?: string;
  /** Expiry, in seconds since the epoch. */
  exp: number;
}

export interface AccessTokenVerifier {
  verify(token: string): Promise<VerifiedAccessToken>;
}

// Allows for clock drift between the provider and this server.
const CLOCK_TOLERANCE_SECONDS = 60;

// How long the discovery request may take before it fails as
// `jwks_unavailable`. Matches jose's default timeout for the JWKS request.
const DISCOVERY_TIMEOUT_MS = 5000;

// jose errors that mean the token itself is wrong rather than that its keys
// couldn't be fetched.
const KEY_REFUSALS = new Set([
  "ERR_JWKS_NO_MATCHING_KEY",
  "ERR_JWKS_MULTIPLE_MATCHING_KEYS",
  "ERR_JWKS_INVALID",
  "ERR_JOSE_NOT_SUPPORTED",
  "ERR_JWS_INVALID",
]);

/**
 * Verifies access tokens for a resource server. A token passes only when it
 * is an RS256 JWT signed by a key at the issuer's `jwks_uri`, with that `iss`,
 * an `aud` that includes `audience`, an unexpired `exp` and a `sub`.
 *
 * The discovery document and keys are fetched on first use and cached; a
 * token signed by an unknown key triggers a key refetch. A provider outage
 * fails as `jwks_unavailable`, never as a pass.
 */
export function createAccessTokenVerifier(
  options: AccessTokenVerifierOptions,
): AccessTokenVerifier {
  const { url: issuerUrl, allowHttp } = parseIssuer(options.issuer);
  const fetchImpl = options.fetch ?? globalThis.fetch;

  let pending: Promise<JWTVerifyGetKey> | undefined;
  function keySet(): Promise<JWTVerifyGetKey> {
    pending ??= discoverKeys().catch((err: unknown) => {
      pending = undefined;
      throw err;
    });
    return pending;
  }

  async function discoverKeys(): Promise<JWTVerifyGetKey> {
    const base = issuerUrl.href.endsWith("/")
      ? issuerUrl.href
      : `${issuerUrl.href}/`;
    let metadata: { issuer?: unknown; jwks_uri?: unknown };
    try {
      const res = await fetchImpl(
        new URL(".well-known/openid-configuration", base),
        {
          headers: { accept: "application/json" },
          redirect: "error",
          signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
        },
      );
      if (!res.ok) throw new Error(`discovery answered ${res.status}`);
      metadata = (await res.json()) as typeof metadata;
    } catch (cause) {
      throw new SsoError(
        "jwks_unavailable",
        "could not read the provider's discovery document",
        {
          cause,
        },
      );
    }
    if (
      metadata.issuer !== options.issuer ||
      typeof metadata.jwks_uri !== "string"
    ) {
      throw new SsoError(
        "jwks_unavailable",
        "the discovery document names another issuer or no jwks_uri",
      );
    }
    const jwksUri = new URL(metadata.jwks_uri);
    if (
      jwksUri.protocol !== "https:" &&
      !(allowHttp && jwksUri.protocol === "http:")
    ) {
      throw new SsoError("jwks_unavailable", "jwks_uri must use https");
    }
    const remote = createRemoteJWKSet(jwksUri, { [customFetch]: fetchImpl });
    return async (header, token) => {
      try {
        return await remote(header, token);
      } catch (err) {
        if (err instanceof errors.JOSEError && KEY_REFUSALS.has(err.code))
          throw err;
        throw new SsoError(
          "jwks_unavailable",
          "could not fetch the provider's keys",
          {
            cause: err,
          },
        );
      }
    };
  }

  return {
    async verify(token) {
      const keys = await keySet();
      try {
        const { payload } = await jwtVerify(token, keys, {
          issuer: options.issuer,
          audience: options.audience,
          algorithms: ["RS256"],
          clockTolerance: CLOCK_TOLERANCE_SECONDS,
          requiredClaims: ["exp", "sub"],
        });
        const clientId =
          typeof payload.client_id === "string"
            ? payload.client_id
            : typeof payload.azp === "string"
              ? payload.azp
              : undefined;
        return {
          sub: payload.sub!,
          scope:
            typeof payload.scope === "string"
              ? payload.scope.split(" ").filter(Boolean)
              : [],
          exp: payload.exp!,
          ...(clientId ? { clientId } : {}),
          ...(typeof payload.sid === "string" ? { sid: payload.sid } : {}),
        };
      } catch (err) {
        if (err instanceof SsoError) throw err;
        if (err instanceof errors.JOSEError && err.code === "ERR_JWT_EXPIRED") {
          throw new SsoError("expired", "the access token has expired", {
            cause: err,
          });
        }
        throw new SsoError("invalid_token", "the access token was refused", {
          cause: err,
        });
      }
    },
  };
}
