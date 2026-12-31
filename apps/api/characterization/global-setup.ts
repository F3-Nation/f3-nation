import { createServer } from "node:http";
import type { Server } from "node:http";
import { exportJWK, generateKeyPair } from "jose";

import { logInfo } from "../src/lib/logging";

/** Must match the kid apps/auth/src/lib/jwt.ts stamps on real tokens. */
export const FIXTURE_KID = "f3-auth-1";

/** The client_id signFixtureJwt signs; the API must trust it. */
export const FIXTURE_CLIENT_ID = "characterization";

/**
 * Where the fixture server plays the OpenID Connect provider: its issuer is
 * `<server origin>${PROVIDER_ISSUER_PATH}`, with discovery under it and keys
 * at PROVIDER_JWKS_PATH, outside the issuer path, so a relying party that
 * computes the key path instead of reading discovery fails.
 */
const PROVIDER_ISSUER_PATH = "/api/auth";
const PROVIDER_JWKS_PATH = "/provider/jwks";

/** Stable synthetic origin, matched to transport.ts's CHAR_BASE. */
const CHAR_BASE = "http://api.characterization.test";

let server: Server | undefined;

/**
 * Resets and seeds the database at TEST_DATABASE_URL, read from the same
 * environment the tests connect with, so the suite can never seed one
 * database and test against another.
 */
async function resetTestDatabase(): Promise<void> {
  // Load-bearing ordering: getDbUrl() reads isTest
  // (packages/shared/src/common/constants.ts), which evaluates
  // process.env.NODE_ENV === "test" at module load. The test config's
  // NODE_ENV=test reaches only the workers; this process keeps whatever
  // NODE_ENV the shell exported (Vitest fills it in only when unset). The
  // dynamic import below defers that evaluation until NODE_ENV is set here,
  // so the reset targets TEST_DATABASE_URL and never DATABASE_URL.
  //
  // Object.assign, not direct assignment: `next`'s peer-dependency types
  // declare NODE_ENV readonly on NodeJS.ProcessEnv.
  Object.assign(process.env, { NODE_ENV: "test" });

  // Scoped to the reset, so @acme/env still validates for the tests.
  const prevSkipEnvValidation = process.env.SKIP_ENV_VALIDATION;
  Object.assign(process.env, { SKIP_ENV_VALIDATION: "1" });

  try {
    const { resetTestDb, createDbClient } = await import("@acme/db/testing");
    // isTest is fixed when @acme/shared first loads; if anything loaded it
    // before NODE_ENV was set above, getDbUrl() would return DATABASE_URL.
    const { isTest } = await import("@acme/shared/common/constants");
    if (!isTest) {
      throw new Error(
        "characterization reset: @acme/shared loaded before NODE_ENV=test; refusing to reset",
      );
    }
    const { db, close } = createDbClient();
    try {
      await resetTestDb({ db, shouldReset: true, shouldSeed: true });
    } finally {
      await close();
    }
  } finally {
    if (prevSkipEnvValidation === undefined) {
      delete process.env.SKIP_ENV_VALIDATION;
    } else {
      Object.assign(process.env, {
        SKIP_ENV_VALIDATION: prevSkipEnvValidation,
      });
    }
  }
}

export async function setup(): Promise<void> {
  const kind = process.env.CHAR_TEST_TARGET ?? "hono";

  // Only the in-process target is sure to use this database. A live target
  // tests a server that reads its own database, which a run sharing this one
  // must reset before booting the server; resetting here would wipe tables
  // under a server that is already connected.
  if (kind === "hono") {
    await resetTestDatabase();
  }

  // Generated per run; nothing is ever written to disk or committed.
  const { publicKey, privateKey } = await generateKeyPair("RS256", {
    extractable: true,
  });

  const publicJwk = await exportJWK(publicKey);
  const jwks = {
    keys: [{ ...publicJwk, alg: "RS256", use: "sig", kid: FIXTURE_KID }],
  };

  // Set once the server listens and its origin is known.
  let providerDiscovery: Record<string, unknown> = {};
  server = createServer((req, res) => {
    const json = (body: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    // One key pair serves both the earlier server and the provider.
    if (
      req.url === "/.well-known/jwks.json" ||
      req.url === PROVIDER_JWKS_PATH
    ) {
      json(jwks);
      return;
    }
    if (
      req.url === `${PROVIDER_ISSUER_PATH}/.well-known/openid-configuration`
    ) {
      json(providerDiscovery);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve, reject) => {
    server!.once("error", (err) =>
      reject(new Error("JWKS fixture server failed to listen", { cause: err })),
    );
    server!.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (typeof address === "string" || address === null) {
    throw new Error("JWKS fixture server failed to bind a port");
  }

  // packages/api/src/shared.ts builds createRemoteJWKSet from this at module
  // import time; workers fork from this process, so it must be set here and
  // not in a setupFile.
  process.env.NEXT_PUBLIC_AUTH_URL = `http://127.0.0.1:${address.port}`;
  process.env.AUTH_TRUSTED_ISSUERS = process.env.NEXT_PUBLIC_AUTH_URL;
  process.env.AUTH_TRUSTED_CLIENT_IDS = FIXTURE_CLIENT_ID;
  const origin = `http://127.0.0.1:${address.port}`;
  process.env.AUTH_ISSUER = `${origin}${PROVIDER_ISSUER_PATH}`;
  // The API's resource identifier is its own (synthetic) base URL.
  process.env.F3_API_AUDIENCE = CHAR_BASE;
  providerDiscovery = {
    issuer: process.env.AUTH_ISSUER,
    jwks_uri: `${origin}${PROVIDER_JWKS_PATH}`,
  };
  // Pin the API base so the `/` redirect target and the OpenAPI servers[0].url
  // are identical across developers and targets instead of leaking a per-dev
  // NEXT_PUBLIC_API_URL from apps/api/.env into goldens.
  process.env.NEXT_PUBLIC_API_URL = CHAR_BASE;
  process.env.CHAR_TEST_SIGNING_JWK = JSON.stringify(
    await exportJWK(privateKey),
  );

  // Make a reduced (e.g. live) run visible so a stray CHAR_TEST_TARGET in .env
  // can't be mistaken for a full run.
  // Origin only — a configured base URL can carry credentials or a query token.
  const base = URL.parse(process.env.CHAR_TEST_BASE_URL ?? CHAR_BASE)?.origin;
  // The auth-provider live target (targets/auth-live.ts) is configured
  // separately; log it too so a stray value is just as visible. Keep the path,
  // which tells a root issuer from Better Auth's /api/auth2, but not the rest.
  const authIssuer = URL.parse(process.env.CHAR_TEST_AUTH_ISSUER ?? "");
  logInfo("characterization.setup.target_selected", {
    kind,
    base: base ?? "<invalid>",
    authIssuer: process.env.CHAR_TEST_AUTH_ISSUER
      ? authIssuer
        ? `${authIssuer.origin}${authIssuer.pathname.replace(/\/$/, "")}`
        : "<invalid>"
      : "<unset>",
  });
}

export async function teardown(): Promise<void> {
  await new Promise<void>((resolve, reject) =>
    server ? server.close((e) => (e ? reject(e) : resolve())) : resolve(),
  );
  // Drop the handle so a second setup() cannot close a stale server.
  server = undefined;
}
