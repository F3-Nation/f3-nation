import type { JWK } from "jose";
import { generateKeyPair, importJWK, SignJWT } from "jose";

import { FIXTURE_CLIENT_ID, FIXTURE_KID } from "../global-setup";

let cachedKey: CryptoKey | undefined;

async function signingKey(): Promise<CryptoKey> {
  if (!cachedKey) {
    const jwk = process.env.CHAR_TEST_SIGNING_JWK;
    if (!jwk) throw new Error("global-setup did not publish a signing JWK");
    cachedKey = (await importJWK(JSON.parse(jwk) as JWK, "RS256")) as CryptoKey;
  }
  return cachedKey;
}

/** A second keypair, for bad-signature cases. */
export async function generateForeignKey(): Promise<CryptoKey> {
  const { privateKey } = await generateKeyPair("RS256", { extractable: true });
  return privateKey;
}

/** Mirrors signAccessToken's claim shape (apps/auth/src/lib/jwt.ts); values differ.
 *  Producer pinned by apps/auth/__tests__/lib/jwt.test.ts, this side by auth/jwt.char.test.ts. */
export async function signFixtureJwt(opts: {
  sub: number;
  expiresInSeconds?: number;
  issuer?: string;
  kid?: string;
  key?: CryptoKey;
}): Promise<string> {
  const key = opts.key ?? (await signingKey());
  const issuer = opts.issuer ?? process.env.NEXT_PUBLIC_AUTH_URL;
  if (!issuer) throw new Error("NEXT_PUBLIC_AUTH_URL is not set");

  return new SignJWT({
    token_use: "access",
    email: "char-jwt@example.com",
    scope: "openid profile",
    client_id: FIXTURE_CLIENT_ID,
  })
    .setProtectedHeader({ alg: "RS256", kid: opts.kid ?? FIXTURE_KID })
    .setSubject(opts.sub.toString())
    .setIssuer(issuer)
    .setIssuedAt()
    .setExpirationTime(`${opts.expiresInSeconds ?? 3600}s`)
    .sign(key);
}

/** Mirrors signIdToken's claim shape — same key/issuer/kid as an access
 *  token, only the token_use claim (and presence of aud) differs. Used to
 *  prove the API rejects an ID Token used as a bearer credential. */
export async function signFixtureIdToken(opts: {
  sub: number;
  expiresInSeconds?: number;
  issuer?: string;
  kid?: string;
  key?: CryptoKey;
}): Promise<string> {
  const key = opts.key ?? (await signingKey());
  const issuer = opts.issuer ?? process.env.NEXT_PUBLIC_AUTH_URL;
  if (!issuer) throw new Error("NEXT_PUBLIC_AUTH_URL is not set");

  return new SignJWT({
    token_use: "id",
    email: "char-jwt@example.com",
  })
    .setProtectedHeader({ alg: "RS256", kid: opts.kid ?? FIXTURE_KID })
    .setSubject(opts.sub.toString())
    .setIssuer(issuer)
    .setAudience("characterization")
    .setIssuedAt()
    .setExpirationTime(`${opts.expiresInSeconds ?? 3600}s`)
    .sign(key);
}

/** Mirrors the claim set the OpenID Connect provider puts in an access token
 *  issued for the API (docs/specs/sso.md): no `token_use`, an `aud` naming
 *  the API, and `azp`/`client_id` naming the client. */
export async function signFixtureProviderToken(opts: {
  sub: number | string;
  audience?: string | string[];
  issuer?: string;
  expiresInSeconds?: number;
  key?: CryptoKey;
}): Promise<string> {
  const key = opts.key ?? (await signingKey());
  const issuer = opts.issuer ?? process.env.AUTH_ISSUER;
  const audience = opts.audience ?? process.env.F3_API_AUDIENCE;
  if (!issuer || !audience) {
    throw new Error("AUTH_ISSUER and F3_API_AUDIENCE are not set");
  }

  return new SignJWT({
    scope: "openid profile email",
    azp: "characterization-provider-client",
    client_id: "characterization-provider-client",
    sid: "characterization-session",
  })
    .setProtectedHeader({ alg: "RS256", kid: FIXTURE_KID })
    .setSubject(opts.sub.toString())
    .setIssuer(issuer)
    .setAudience(audience)
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime(`${opts.expiresInSeconds ?? 3600}s`)
    .sign(key);
}
