/**
 * Error codes an OpenID Connect provider returns in an authorization or token
 * error response. The named ones are those an app is expected to act on; any
 * other code the provider sends is passed through as is.
 */
export type OidcErrorCode =
  | "login_required"
  | "interaction_required"
  | "consent_required"
  | "account_selection_required"
  | "access_denied"
  | "invalid_request"
  | "invalid_client"
  | "invalid_grant"
  | "invalid_scope"
  | "invalid_target"
  | "unauthorized_client"
  | "unsupported_response_type"
  | "server_error"
  | "temporarily_unavailable"
  | (string & {});

/**
 * Failures this package detects itself.
 *
 * - `state_mismatch`: the callback's `state` is not the one this login
 *   started with, so the response may belong to someone else's login.
 * - `invalid_response`: the provider's response failed validation (id_token
 *   signature, `iss`, `aud`, `exp`, `nonce` or algorithm, or a malformed
 *   body).
 * - `discovery_failed`: the discovery document could not be read, or names a
 *   different issuer.
 * - `provider_unavailable`: the provider could not be reached. Treat it as
 *   transient: it says nothing about whether the user is signed in.
 * - `invalid_token`, `expired`, `jwks_unavailable`: an access token was
 *   refused by the verifier; `jwks_unavailable` is transient, like
 *   `provider_unavailable`.
 */
export type SsoClientErrorCode =
  | "state_mismatch"
  | "invalid_response"
  | "discovery_failed"
  | "provider_unavailable"
  | "invalid_token"
  | "expired"
  | "jwks_unavailable";

export type SsoErrorCode = SsoClientErrorCode | OidcErrorCode;

/**
 * Every failure this package reports. Branch on `code`, never on `message`,
 * which is for logs and may change.
 */
export class SsoError extends Error {
  override readonly name = "SsoError";
  readonly code: SsoErrorCode;
  /** The provider's `error_description`, when the provider sent one. */
  readonly description?: string;

  constructor(
    code: SsoErrorCode,
    message: string,
    options?: { cause?: unknown; description?: string },
  ) {
    super(
      message,
      options?.cause === undefined ? undefined : { cause: options.cause },
    );
    this.code = code;
    if (options?.description !== undefined)
      this.description = options.description;
  }
}
