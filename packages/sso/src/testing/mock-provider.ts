import { createHash, randomBytes } from "node:crypto";
import type { JWK, JWTPayload } from "jose";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { getGlobalDispatcher, MockAgent, setGlobalDispatcher } from "undici";

const ORIGIN = "https://auth.test";
export const ISSUER = `${ORIGIN}/api/auth`;
export const CLIENT_ID = "test-client";
export const REDIRECT_URI = "https://app.test/callback";
export const POST_LOGOUT_URI = "https://app.test/signed-out";
export const API_AUDIENCE = "https://api.test";

type KeyPair = Awaited<ReturnType<typeof generateKeyPair>>;

interface IssuedCode {
  challenge: string;
  nonce: string;
  sub: string;
  resource?: string;
}

export interface MockProviderOptions {
  /** Claims merged into every id_token. */
  idTokenClaims?: JWTPayload;
  /** Signs id_tokens with this algorithm (and a matching fresh key). */
  idTokenAlg?: "RS256" | "ES256" | "PS256";
  /** Signs id_tokens with a key that isn't published at jwks_uri. */
  idTokenUnpublishedKey?: boolean;
  /** Answers every JWKS request with this status. */
  jwksStatus?: number;
  /** Fails every JWKS request at the network level. */
  jwksNetworkError?: boolean;
  /** Overrides fields of the discovery document. */
  discovery?: Record<string, unknown>;
  /** The userinfo response body. */
  userinfo?: Record<string, unknown>;
  /** Issues a refresh token from the code grant. */
  refreshToken?: boolean;
  /** Leaves expires_in out of token responses. */
  omitExpiresIn?: boolean;
}

/**
 * A fake OpenID Connect provider answering through undici's `MockAgent`, so
 * the package's own `fetch` calls reach it unchanged. Tokens are real JWTs
 * signed with a fresh RSA key published at its `jwks_uri`.
 */
export async function startMockProvider(options: MockProviderOptions = {}) {
  const key = await generateKeyPair("RS256");
  const kid = randomBytes(4).toString("hex");
  const publicJwk: JWK = {
    ...(await exportJWK(key.publicKey)),
    kid,
    alg: "RS256",
    use: "sig",
  };
  const codes = new Map<string, IssuedCode>();
  const refreshTokens = new Set<string>();
  const tokenRequests: URLSearchParams[] = [];

  const previous = getGlobalDispatcher();
  const agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  const pool = agent.get(ORIGIN);

  const discovery = {
    issuer: ISSUER,
    authorization_endpoint: `${ISSUER}/oauth2/authorize`,
    token_endpoint: `${ISSUER}/oauth2/token`,
    userinfo_endpoint: `${ISSUER}/oauth2/userinfo`,
    jwks_uri: `${ISSUER}/jwks`,
    end_session_endpoint: `${ISSUER}/oauth2/end-session`,
    response_types_supported: ["code"],
    subject_types_supported: ["public"],
    id_token_signing_alg_values_supported: ["RS256"],
    code_challenge_methods_supported: ["S256"],
    ...options.discovery,
  };
  const json = { headers: { "content-type": "application/json" } };

  pool
    .intercept({
      path: "/api/auth/.well-known/openid-configuration",
      method: "GET",
    })
    .reply(200, discovery, json)
    .persist();

  const jwks = pool.intercept({ path: "/api/auth/jwks", method: "GET" });
  if (options.jwksNetworkError)
    jwks.replyWithError(new Error("connection refused")).persist();
  else
    jwks
      .reply(options.jwksStatus ?? 200, { keys: [publicJwk] }, json)
      .persist();

  pool
    .intercept({ path: "/api/auth/oauth2/token", method: "POST" })
    .reply<object>(async ({ body }) => {
      const form = new URLSearchParams(typeof body === "string" ? body : "");
      tokenRequests.push(form);
      return tokenResponse(form);
    })
    .persist();

  pool
    .intercept({ path: "/api/auth/oauth2/userinfo", method: "GET" })
    .reply(() => ({
      statusCode: 200,
      data: options.userinfo ?? {
        sub: "42",
        name: "Pat",
        email: "pat@example.com",
        email_verified: true,
        picture: "https://img.test/pat.png",
      },
      responseOptions: json,
    }))
    .persist();

  async function tokenResponse(
    form: URLSearchParams,
  ): Promise<{ statusCode: number; data: object; responseOptions: object }> {
    const error = (code: string) => ({
      statusCode: 400,
      data: { error: code, error_description: `mock ${code}` },
      responseOptions: json,
    });
    if (form.get("grant_type") === "refresh_token") {
      const token = form.get("refresh_token") ?? "";
      if (!refreshTokens.delete(token)) return error("invalid_grant");
      const next = `rt-${randomBytes(8).toString("hex")}`;
      refreshTokens.add(next);
      return {
        statusCode: 200,
        data: {
          access_token: await accessToken({
            sub: "42",
            resource: form.get("resource") ?? undefined,
          }),
          token_type: "Bearer",
          expires_in: 3600,
          refresh_token: next,
        },
        responseOptions: json,
      };
    }
    const issued = codes.get(form.get("code") ?? "");
    if (!issued) return error("invalid_grant");
    codes.delete(form.get("code")!);
    const verifier = form.get("code_verifier") ?? "";
    if (
      createHash("sha256").update(verifier).digest("base64url") !==
      issued.challenge
    ) {
      return error("invalid_grant");
    }
    const refresh = options.refreshToken
      ? `rt-${randomBytes(8).toString("hex")}`
      : undefined;
    if (refresh) refreshTokens.add(refresh);
    return {
      statusCode: 200,
      data: {
        access_token: await accessToken({
          sub: issued.sub,
          resource: issued.resource,
        }),
        token_type: "Bearer",
        ...(options.omitExpiresIn ? {} : { expires_in: 3600 }),
        id_token: await idToken(issued),
        scope: "openid profile email",
        ...(refresh ? { refresh_token: refresh } : {}),
      },
      responseOptions: json,
    };
  }

  async function idToken(issued: IssuedCode) {
    let signer: KeyPair["privateKey"] = key.privateKey;
    const alg: string = options.idTokenAlg ?? "RS256";
    if (options.idTokenUnpublishedKey || alg !== "RS256") {
      signer = (await generateKeyPair(alg)).privateKey;
    }
    const { iss, aud, exp, ...claims } = options.idTokenClaims ?? {};
    return new SignJWT({ nonce: issued.nonce, sid: "session-1", ...claims })
      .setProtectedHeader({ alg, kid })
      .setIssuer(iss ?? ISSUER)
      .setSubject(issued.sub)
      .setAudience(aud ?? CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime(exp ?? "10h")
      .sign(signer);
  }

  /** Signs an access token the way the provider does; override any claim. */
  async function accessToken(
    claims: { sub?: string; resource?: string } & JWTPayload = {},
    header: {
      alg?: string;
      kid?: string;
      signWith?: KeyPair["privateKey"];
    } = {},
  ) {
    const { resource, sub = "42", aud, iss, exp, ...rest } = claims;
    return new SignJWT({
      scope: "openid profile email",
      client_id: CLIENT_ID,
      azp: CLIENT_ID,
      sid: "session-1",
      ...rest,
    })
      .setProtectedHeader({
        alg: header.alg ?? "RS256",
        kid: header.kid ?? kid,
      })
      .setIssuer(iss ?? ISSUER)
      .setSubject(sub)
      .setAudience(aud ?? resource ?? CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime(exp ?? "1h")
      .sign(header.signWith ?? key.privateKey);
  }

  /**
   * Plays the browser's trip through the authorization endpoint: reads the
   * request `beginLogin` built and returns the callback URL the provider
   * would redirect to.
   */
  function authorize(authorizationUrl: string, sub = "42") {
    const url = new URL(authorizationUrl);
    const code = `code-${randomBytes(8).toString("hex")}`;
    const resource = url.searchParams.get("resource") ?? undefined;
    codes.set(code, {
      challenge: url.searchParams.get("code_challenge") ?? "",
      nonce: url.searchParams.get("nonce") ?? "",
      sub,
      ...(resource ? { resource } : {}),
    });
    const callback = new URL(REDIRECT_URI);
    callback.searchParams.set("code", code);
    callback.searchParams.set("state", url.searchParams.get("state") ?? "");
    return callback.href;
  }

  return {
    agent,
    key,
    authorize,
    accessToken,
    tokenRequests,
    async close() {
      setGlobalDispatcher(previous);
      await agent.close();
    },
  };
}

export type MockProvider = Awaited<ReturnType<typeof startMockProvider>>;
