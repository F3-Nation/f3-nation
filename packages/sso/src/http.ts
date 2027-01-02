const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Parses an issuer and decides whether plain HTTP is allowed for it. Only a
 * loopback issuer may use HTTP, so a local provider works in development and
 * a typo can never send tokens over the network unencrypted.
 */
export function parseIssuer(issuer: string): { url: URL; allowHttp: boolean } {
  const url = new URL(issuer);
  if (url.protocol === "https:") return { url, allowHttp: false };
  if (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)) {
    return { url, allowHttp: true };
  }
  throw new TypeError(
    `issuer must use https (http is allowed only for localhost): ${issuer}`,
  );
}

/** Marks a request that never got a response, so callers can tell an outage from a refusal. */
export class Unreachable extends Error {
  override readonly name = "Unreachable";
}

/**
 * Wraps `fetch` so a request that fails before any response arrives (DNS,
 * connection, TLS, timeout) throws `Unreachable`, whatever the library
 * calling it wraps that in.
 */
export function markingFetch(
  base: typeof fetch = globalThis.fetch,
): typeof fetch {
  return async (input, init) => {
    try {
      return await base(input, init);
    } catch (cause) {
      throw new Unreachable("request to the provider failed", { cause });
    }
  };
}

/** Finds an error of `type` in `err` or its `cause` chain. */
export function findCause<T extends Error>(
  err: unknown,
  type: abstract new (...args: never[]) => T,
): T | undefined {
  for (let cur = err, depth = 0; cur && depth < 8; depth++) {
    if (cur instanceof type) return cur;
    cur = cur instanceof Error ? cur.cause : undefined;
  }
  return undefined;
}
