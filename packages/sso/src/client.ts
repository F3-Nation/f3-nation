import * as oidc from "openid-client";

import { SsoError } from "./errors.ts";
import { findCause, markingFetch, parseIssuer, Unreachable } from "./http.ts";
import { isSafeReturnPath } from "./return-path.ts";

export interface SsoClientOptions {
  /** The provider's issuer, exactly as its discovery document states it. */
  issuer: string;
  clientId: string;
  /** Leave out for a public client, which then relies on PKCE alone. */
  clientSecret?: string;
  /** Must match a redirect URI registered for the client, character for character. */
  redirectUri: string;
  /** Must match a post-logout redirect URI registered for the client. */
  postLogoutRedirectUri: string;
  /** Space-separated; must include `openid`. Defaults to `openid profile email`. */
  scope?: string;
  /**
   * The API the access token is for. When set, it is sent on every
   * authorization and token request, and the access token's `aud` is this
   * value; the client must be linked to it on the provider.
   */
  resource?: string;
  /** Replaces `fetch` for every request to the provider. */
  fetch?: typeof fetch;
}

export type Prompt = "none" | "login" | "consent" | "select_account";

/**
 * What a login must remember between `beginLogin` and `completeLogin`. Keep
 * it server-side or sealed (`sealSession`): the code verifier lets whoever
 * holds it redeem the authorization code.
 */
export interface LoginTransaction {
  state: string;
  nonce: string;
  codeVerifier: string;
  /** A same-origin path to send the user to once signed in. */
  returnTo: string;
}

export interface SsoUser {
  /** The provider's stable user id. */
  sub: string;
  name?: string;
  email?: string;
  /** False when the provider didn't say the email is verified. */
  emailVerified: boolean;
  picture?: string;
}

export interface SsoTokens {
  accessToken: string;
  /** Needed as `id_token_hint` when signing out. */
  idToken: string;
  /** When the access token expires, in seconds since the epoch. */
  expiresAt: number;
  /** Present only when `offline_access` was requested and granted. */
  refreshToken?: string;
}

export interface SsoLogin extends SsoTokens {
  user: SsoUser;
}

export interface SsoRefresh {
  accessToken: string;
  expiresAt: number;
  idToken?: string;
  refreshToken?: string;
}

export interface SsoClient {
  beginLogin(options?: {
    returnTo?: string;
    prompt?: Prompt;
  }): Promise<{ url: string; transaction: LoginTransaction }>;
  completeLogin(
    callbackUrl: URL | string,
    transaction: LoginTransaction,
  ): Promise<SsoLogin>;
  refresh(refreshToken: string): Promise<SsoRefresh>;
  endSessionUrl(options: {
    idTokenHint: string;
    state?: string;
  }): Promise<string>;
}

const DEFAULT_SCOPE = "openid profile email";

/**
 * An OpenID Connect relying party for one client. Every endpoint comes from
 * the issuer's discovery document, read on first use and kept for the life
 * of the client; a failed read is retried on the next call.
 */
export function createSsoClient(options: SsoClientOptions): SsoClient {
  const { url: issuerUrl, allowHttp } = parseIssuer(options.issuer);
  const scope = options.scope ?? DEFAULT_SCOPE;
  if (!scope.split(" ").includes("openid")) {
    throw new TypeError('scope must include "openid"');
  }
  const redirectUri = new URL(options.redirectUri);
  const resourceParams: Record<string, string> = options.resource
    ? { resource: options.resource }
    : {};
  const fetchImpl = markingFetch(options.fetch);

  let pending: Promise<oidc.Configuration> | undefined;
  function configuration(): Promise<oidc.Configuration> {
    pending ??= discover().catch((err: unknown) => {
      pending = undefined;
      throw err;
    });
    return pending;
  }

  async function discover(): Promise<oidc.Configuration> {
    try {
      return await oidc.discovery(
        issuerUrl,
        options.clientId,
        {
          redirect_uris: [options.redirectUri],
          post_logout_redirect_uris: [options.postLogoutRedirectUri],
          response_types: ["code"],
          id_token_signed_response_alg: "RS256",
        },
        options.clientSecret
          ? oidc.ClientSecretBasic(options.clientSecret)
          : oidc.None(),
        {
          [oidc.customFetch]: (url, init) =>
            fetchImpl(url, init as RequestInit),
          execute: [
            // Verify the id_token's signature against jwks_uri too, rather
            // than trusting the TLS connection to the token endpoint alone.
            oidc.enableNonRepudiationChecks,
            // openid-client marks this deprecated only to flag it for review;
            // parseIssuer allows it for loopback issuers alone.
            // eslint-disable-next-line @typescript-eslint/no-deprecated
            ...(allowHttp ? [oidc.allowInsecureRequests] : []),
          ],
        },
      );
    } catch (err) {
      throw toSsoError(err, "discovery_failed");
    }
  }

  return {
    async beginLogin({ returnTo, prompt } = {}) {
      const config = await configuration();
      const transaction: LoginTransaction = {
        state: oidc.randomState(),
        nonce: oidc.randomNonce(),
        codeVerifier: oidc.randomPKCECodeVerifier(),
        returnTo: isSafeReturnPath(returnTo) ? returnTo : "/",
      };
      const url = oidc.buildAuthorizationUrl(config, {
        redirect_uri: options.redirectUri,
        scope,
        state: transaction.state,
        nonce: transaction.nonce,
        code_challenge: await oidc.calculatePKCECodeChallenge(
          transaction.codeVerifier,
        ),
        code_challenge_method: "S256",
        ...(prompt ? { prompt } : {}),
        ...resourceParams,
      });
      return { url: url.href, transaction };
    },

    async completeLogin(callbackUrl, transaction) {
      const params = new URL(callbackUrl).searchParams;
      // Checked before anything else, an error response included: a
      // response for another login must never sign this browser in.
      if (params.get("state") !== transaction.state) {
        throw new SsoError(
          "state_mismatch",
          "the callback's state does not match this login",
        );
      }
      const config = await configuration();
      // The callback is rebuilt on the registered redirect URI, so a proxy
      // that changes the host the app sees still sends the URI the provider
      // expects.
      const current = new URL(redirectUri);
      current.search = params.toString();

      let tokens: oidc.TokenEndpointResponse &
        oidc.TokenEndpointResponseHelpers;
      try {
        tokens = await oidc.authorizationCodeGrant(
          config,
          current,
          {
            pkceCodeVerifier: transaction.codeVerifier,
            expectedState: transaction.state,
            expectedNonce: transaction.nonce,
            idTokenExpected: true,
          },
          resourceParams,
        );
      } catch (err) {
        throw toSsoError(err, "invalid_response");
      }
      // idTokenExpected makes openid-client refuse a response without one.
      const claims = tokens.claims()!;
      const idToken = tokens.id_token!;

      let info: oidc.UserInfoResponse;
      try {
        // Better Auth puts profile claims in userinfo, not the id_token.
        info = await oidc.fetchUserInfo(
          config,
          tokens.access_token,
          claims.sub,
        );
      } catch (err) {
        throw toSsoError(err, "invalid_response");
      }

      return {
        accessToken: tokens.access_token,
        idToken,
        expiresAt: expiresAt(tokens),
        ...(tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {}),
        user: toUser(info),
      };
    },

    async refresh(refreshToken) {
      const config = await configuration();
      try {
        const tokens = await oidc.refreshTokenGrant(
          config,
          refreshToken,
          resourceParams,
        );
        return {
          accessToken: tokens.access_token,
          expiresAt: expiresAt(tokens),
          ...(tokens.id_token ? { idToken: tokens.id_token } : {}),
          ...(tokens.refresh_token
            ? { refreshToken: tokens.refresh_token }
            : {}),
        };
      } catch (err) {
        throw toSsoError(err, "invalid_response");
      }
    },

    async endSessionUrl({ idTokenHint, state }) {
      const config = await configuration();
      try {
        return oidc.buildEndSessionUrl(config, {
          id_token_hint: idTokenHint,
          post_logout_redirect_uri: options.postLogoutRedirectUri,
          ...(state ? { state } : {}),
        }).href;
      } catch (err) {
        throw toSsoError(err, "discovery_failed");
      }
    },
  };
}

function expiresAt(tokens: oidc.TokenEndpointResponseHelpers): number {
  const seconds = tokens.expiresIn();
  if (seconds === undefined) {
    throw new SsoError("invalid_response", "the provider sent no expires_in");
  }
  return Math.floor(Date.now() / 1000) + seconds;
}

function toUser(info: oidc.UserInfoResponse): SsoUser {
  return {
    sub: info.sub,
    emailVerified: info.email_verified === true,
    ...(typeof info.name === "string" ? { name: info.name } : {}),
    ...(typeof info.email === "string" ? { email: info.email } : {}),
    ...(typeof info.picture === "string" ? { picture: info.picture } : {}),
  };
}

/**
 * Maps an openid-client failure to an `SsoError`: the provider's own OIDC
 * error code when it sent one, `provider_unavailable` when no response came
 * back, and `fallback` for anything that failed validation.
 */
function toSsoError(
  err: unknown,
  fallback: "invalid_response" | "discovery_failed",
): SsoError {
  if (err instanceof SsoError) return err;
  const oauthError =
    findCause(err, oidc.AuthorizationResponseError) ??
    findCause(err, oidc.ResponseBodyError);
  if (oauthError) {
    return new SsoError(oauthError.error, "the provider returned an error", {
      cause: err,
      ...(oauthError.error_description
        ? { description: oauthError.error_description }
        : {}),
    });
  }
  if (findCause(err, Unreachable) || isTransient(err)) {
    return new SsoError(
      "provider_unavailable",
      "the provider could not be reached",
      {
        cause: err,
      },
    );
  }
  return new SsoError(fallback, "the provider's response failed validation", {
    cause: err,
  });
}

/** A timeout, or a 5xx from one of the provider's endpoints. */
function isTransient(err: unknown): boolean {
  if (!(err instanceof oidc.ClientError)) return false;
  if (err.code === "OAUTH_TIMEOUT" || err.code === "OAUTH_ABORT") return true;
  return (
    err.code === "OAUTH_RESPONSE_IS_NOT_CONFORM" &&
    err.cause instanceof Response &&
    err.cause.status >= 500
  );
}
