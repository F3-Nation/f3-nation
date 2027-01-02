import { EncryptJWT, errors, jwtDecrypt } from "jose";

const MIN_SECRET_BYTES = 32;
// Domain-separates this key from anything else derived from the same secret.
const HKDF_INFO = new TextEncoder().encode("@f3nation/sso session v1");
const HKDF_SALT = new Uint8Array(32);
const PAYLOAD_CLAIM = "d";

export interface SealOptions {
  /** Seconds the sealed value stays readable. */
  maxAge: number;
}

const keys = new Map<string, Promise<Uint8Array>>();

/** A 256-bit key derived from `secret` with HKDF-SHA-256, cached per secret. */
function deriveKey(secret: string): Promise<Uint8Array> {
  const bytes = new TextEncoder().encode(secret);
  if (bytes.byteLength < MIN_SECRET_BYTES) {
    throw new TypeError(
      `the session secret must be at least ${MIN_SECRET_BYTES} bytes`,
    );
  }
  let key = keys.get(secret);
  if (!key) {
    key = crypto.subtle
      .importKey("raw", bytes, "HKDF", false, ["deriveBits"])
      .then((material) =>
        crypto.subtle.deriveBits(
          { name: "HKDF", hash: "SHA-256", salt: HKDF_SALT, info: HKDF_INFO },
          material,
          256,
        ),
      )
      .then((bits) => new Uint8Array(bits));
    keys.set(secret, key);
  }
  return key;
}

/**
 * Encrypts and authenticates `data` as a compact JWE (`dir`, `A256GCM`) that
 * only the holder of `secret` can read or forge, readable for
 * `options.maxAge` seconds. Use it for the session cookie and the login
 * transaction alike.
 */
export async function sealSession(
  data: unknown,
  secret: string,
  options: SealOptions,
): Promise<string> {
  if (!Number.isInteger(options.maxAge) || options.maxAge <= 0) {
    throw new TypeError("maxAge must be a positive whole number of seconds");
  }
  const key = await deriveKey(secret);
  const now = Math.floor(Date.now() / 1000);
  return new EncryptJWT({ [PAYLOAD_CLAIM]: data })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setIssuedAt(now)
    .setExpirationTime(now + options.maxAge)
    .encrypt(key);
}

/**
 * Reads a value sealed by `sealSession`. Returns `null` when it was altered,
 * sealed with another secret, has expired, or isn't a sealed value at all, so
 * a caller treats every one of those as "no session".
 */
export async function unsealSession<T = unknown>(
  value: string,
  secret: string,
): Promise<T | null> {
  const key = await deriveKey(secret);
  try {
    const { payload } = await jwtDecrypt(value, key, {
      keyManagementAlgorithms: ["dir"],
      contentEncryptionAlgorithms: ["A256GCM"],
      requiredClaims: ["exp"],
    });
    return PAYLOAD_CLAIM in payload ? (payload[PAYLOAD_CLAIM] as T) : null;
  } catch (err) {
    // jose reports every refusal (bad format, wrong key, tampering, expiry)
    // as a JOSEError; anything else is a bug and must surface.
    if (err instanceof errors.JOSEError) return null;
    throw err;
  }
}
