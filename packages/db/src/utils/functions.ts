import { drizzle } from "drizzle-orm/postgres-js";
import pgConnectionString from "pg-connection-string";
import postgres from "postgres";

import { env } from "@acme/env";
import { isTest } from "@acme/shared/common/constants";

import { schema } from "..";
import { withAuditContext } from "./audit-context";
import { withQueryTimeout } from "./query-timeout";
import { createRecoveringPool } from "./pool-recovery";
import type { QueryObserver } from "./pool-recovery";

// A hang backstop, not a latency budget: leave headroom for slow statements.
// Native transactions are excluded; see withQueryTimeout.
// QUERY_TIMEOUT_MS=0 lets long-running CLI work opt out.
// Parse process.env here so this fallback also applies when environment
// validation is skipped.
const DEFAULT_QUERY_TIMEOUT_MS = 60_000;
// Node coerces setTimeout delays above 2^31 - 1 ms (~24.8 days) to 1ms, so
// an oversized value would instantly time out every query — cap it.
const MAX_QUERY_TIMEOUT_MS = 2_147_483_647;

// Exported for tests. Blank/whitespace/invalid/oversized values fall through
// to the default: Number("") is 0, which would silently disable the wrapper
// on an empty deployment variable — disabling must be an explicit "0".
export const resolveQueryTimeoutMs = (raw: string | undefined): number => {
  const trimmed = raw?.trim();
  const parsed =
    trimmed === undefined || trimmed === "" ? Number.NaN : Number(trimmed);
  return Number.isFinite(parsed) &&
    parsed >= 0 &&
    parsed <= MAX_QUERY_TIMEOUT_MS
    ? parsed
    : DEFAULT_QUERY_TIMEOUT_MS;
};

const QUERY_TIMEOUT_MS = resolveQueryTimeoutMs(process.env.QUERY_TIMEOUT_MS);

const decodeQueryPart = (part: string) => {
  try {
    return decodeURIComponent(part.replace(/\+/g, " "));
  } catch {
    return part;
  }
};

// A `host=` value that is clearly meant as a Cloud SQL socket but lacks the
// leading slash: `cloudsql/<connection name>`, or a bare
// `<project>:<region>:<instance>` connection name.
const looksLikeSocketTypo = (value: string) =>
  value.includes("cloudsql") || /^[^/:\s]+:[^/:\s]+:[^/:\s]+$/.test(value);

/**
 * Split a Cloud SQL Unix-socket host out of a connection string.
 *
 * Cloud Run's built-in Cloud SQL connection exposes the database as a socket
 * under `/cloudsql/<project>:<region>:<instance>` (how `auth` and the Slack
 * bot connect). The libpq spelling of that is a `host=` query parameter
 * holding the socket directory, e.g.
 * `postgres://user:pass@/f3_prod?host=/cloudsql/f3data:us-central1:f3data`.
 * postgres.js can't take it as written: an empty host (`@/`) throws
 * `Invalid URL`, and with any other host the `host=` parameter is silently
 * ignored and it connects over TCP to that host instead. So a socket `host=`
 * (an absolute path) is removed from the URL and returned separately, to be
 * passed as the options-form `host` (which postgres.js resolves to the socket
 * path). With several socket `host=` parameters, the last one wins.
 *
 * Keeping the socket inside `DATABASE_URL` means switching a service between
 * TCP and the socket stays a swap of that one secret. URLs without a socket
 * `host=` (every TCP URL) are returned unchanged, including a TCP-style
 * `host=` value. Two likely mistakes fail loudly instead of falling
 * back to TCP or an opaque `Invalid URL`: a socket path missing its leading
 * slash, and an empty URL host (`user:pass@/db`) without a socket `host=`.
 * Neither error message includes the URL, which carries credentials.
 */
export const splitSocketHost = (
  databaseUrl: string,
): { url: string; socketHost?: string } => {
  const queryStart = databaseUrl.indexOf("?");
  const base = queryStart < 0 ? databaseUrl : databaseUrl.slice(0, queryStart);
  // Filter the raw `key=value` pairs rather than parsing and re-serializing
  // the query: every other parameter must survive byte-for-byte (e.g.
  // `%20` must not become `+`), because migrationsDatabaseName names the
  // migrations table after this text.
  let host: string | undefined;
  const kept =
    queryStart < 0
      ? []
      : databaseUrl
          .slice(queryStart + 1)
          .split("&")
          .filter((pair) => {
            const eq = pair.indexOf("=");
            if (decodeQueryPart(eq < 0 ? pair : pair.slice(0, eq)) !== "host") {
              return true;
            }
            const value = decodeQueryPart(eq < 0 ? "" : pair.slice(eq + 1));
            if (!value.startsWith("/")) {
              if (looksLikeSocketTypo(value)) {
                throw new Error(
                  "DATABASE_URL host= looks like a Cloud SQL socket path but does not start with '/'; use host=/cloudsql/<project>:<region>:<instance>",
                );
              }
              return true;
            }
            host = value;
            return false;
          });
  if (!host) {
    if (base.includes("@/")) {
      throw new Error(
        "DATABASE_URL has no host after '@'; for a Cloud SQL socket add host=/cloudsql/<project>:<region>:<instance>",
      );
    }
    return { url: databaseUrl };
  }
  const query = kept.join("&");
  // postgres.js rejects an empty host; any placeholder works, since the
  // options-form host overrides it.
  const tcpBase = base
    .replace(/@\//, "@localhost/")
    .replace(/^(postgres(?:ql)?:)\/\/\//, "$1//localhost/");
  return { url: query ? `${tcpBase}?${query}` : tcpBase, socketHost: host };
};

/**
 * `postgres(url, options)` arguments for a connection string: the URL with
 * any socket `host=` split out, plus the options-form `host` that makes
 * postgres.js connect to `<dir>/.s.PGSQL.5432`. Used by createDbClient and
 * createDatabaseIfNotExists. drizzle-kit (`drizzle.config.ts`) is given the
 * raw URL instead: it connects through node-postgres, whose connection-string
 * parser reads a socket `host=` natively.
 */
export const postgresArgs = (
  databaseUrl: string,
): { url: string; hostOptions: { host?: string } } => {
  const { url, socketHost } = splitSocketHost(databaseUrl);
  return { url, hostOptions: socketHost ? { host: socketHost } : {} };
};

/**
 * The database name migrate.ts suffixes its migrations table with
 * (`__drizzle_migrations_<name>`). Deliberately the legacy
 * `split("/").pop()` value — query string included — so every existing
 * environment keeps finding its migration history; renaming it would re-run
 * every migration. The only change is that a Cloud SQL socket `host=` is
 * removed first, so a socket URL names the same table as the TCP URL for
 * the same database with the same other parameters
 * (`…@/f3_prod?host=/cloudsql/…` → `f3_prod`,
 * `…?host=/cloudsql/…&sslmode=disable` → `f3_prod?sslmode=disable`).
 */
export const migrationsDatabaseName = (databaseUrl: string) =>
  splitSocketHost(databaseUrl).url.split("/").slice(-1)[0];

export const getDatabaseNameFromUri = (uri: string) => {
  const databaseNameRegex = /\/([^/?]+)(\?|$)/;
  const databaseNameMatch = databaseNameRegex.exec(uri);
  return databaseNameMatch ? databaseNameMatch[1] : undefined;
};

export const getDbUrl = () => {
  const databaseUrl = isTest ? env.TEST_DATABASE_URL : env.DATABASE_URL;
  if (!databaseUrl)
    throw new Error(
      "DATABASE_URL is not defined (or TEST_DATABASE_URL when NODE_ENV=test)",
    );
  const databaseName = getDatabaseNameFromUri(databaseUrl);
  // SSL is off. No pooler sits in front of Postgres any more, so nothing
  // requires that; it stays off because turning SSL on changes how every
  // connection is made (Cloud SQL socket, proxy, local) and must ship as its
  // own tested change. The Cloud SQL connector already encrypts the socket.
  const useSsl = false; //  isProduction || (databaseName?.includes("_prod") ?? false);
  return { databaseUrl, useSsl, databaseName };
};

/**
 * Idle timeout (s) for TCP connections: local Postgres, tests and the Cloud
 * SQL proxy, where reopening a connection is cheap. The name is left over from
 * a TCP connection pooler that no longer sits in front of production.
 */
export const IDLE_TIMEOUT_POOLER_S = 20;
/**
 * Idle timeout (s) over the Cloud SQL socket, where every reopen is a new
 * Cloud SQL connection and login; a short timeout makes quiet periods
 * reconnect constantly and raises tail latency. Costs at most `max` idle
 * connections per instance, within ADR 0004's budget, which already assumes
 * every pool slot is open.
 */
export const IDLE_TIMEOUT_SOCKET_S = 600;

/** postgres() pool options for a URL's host options (see postgresArgs). */
export const poolOptions = (hostOptions: { host?: string }) => ({
  // Cloud SQL Unix socket (see splitSocketHost); empty for TCP URLs.
  ...hostOptions,
  // Cloud Run scales to many instances, each holding its own pool (see
  // client.ts), and no pooler caps connections into Postgres — an untuned
  // client defaults to `max: 10` per instance, which breaks ADR 0004's
  // whole-instance connection budget under autoscaling.
  // connect_timeout tightens postgres-js's 30s default to 10s so a
  // saturated database surfaces as a fast failure instead of a slow one.
  // Sizing rationale: docs/AI_DEVELOPMENT_GUIDE.md ("Data layer").
  // max_lifetime is deliberately left on its postgres-js default — a
  // jittered 30–60min per connection; a fixed value would synchronize
  // expiry across every connection of a deploy into periodic reconnect
  // stampedes against Cloud SQL.
  max: 5,
  idle_timeout: hostOptions.host
    ? IDLE_TIMEOUT_SOCKET_S
    : IDLE_TIMEOUT_POOLER_S,
  connect_timeout: 10,
  // Not required: no transaction-pooling PgBouncer sits in front of the
  // database any more. Kept as is. This flag gates every prepared statement
  // on the client. Drizzle's unnamed queries stay unprepared either way, but
  // on the default, Drizzle queries built with `.prepare(name)` and
  // tagged-template calls on the raw client would start preparing, so find
  // and exercise those before changing it.
  prepare: false,
});

export const createDbClient = (options: { recover?: boolean } = {}) => {
  const { databaseUrl, useSsl } = getDbUrl();
  const { url, hostOptions } = postgresArgs(databaseUrl);
  const sslOptions = useSsl ? { ssl: "require" as const } : undefined;
  let probe!: () => Promise<void>;
  let outstandingProbe: Promise<void> | undefined;
  const check = () => {
    outstandingProbe ??= probe().finally(() => {
      outstandingProbe = undefined;
    });
    return outstandingProbe;
  };
  const create = (observer?: QueryObserver) => {
    const client = postgres(url, {
      ...sslOptions,
      ...poolOptions(hostOptions),
    });
    // Health owns a physical query until settlement, including forced pool
    // closure. A caller-facing query timeout cannot release that ownership.
    const nativeUnsafe = client.unsafe.bind(client);
    probe = async () => {
      await nativeUnsafe("select 1");
    };
    // Audit must wrap the timeout: timing out a begin-backed write could reject
    // it while its transaction later commits.
    if (QUERY_TIMEOUT_MS > 0)
      withQueryTimeout(client, QUERY_TIMEOUT_MS, observer);
    withAuditContext(client);
    return {
      db: drizzle(client, { schema }),
      close: (settings?: { timeout: number }) => client.end(settings),
    };
  };
  if (options.recover) return { ...createRecoveringPool(create), check };
  return { ...create(), isLive: () => true, check };
};

export const getDb = () => createDbClient().db;

export async function createDatabaseIfNotExists(
  connectionString: string,
): Promise<void> {
  const config = pgConnectionString.parse(connectionString);
  const dbName = config.database;
  if (!dbName) {
    throw new Error("Database name not found in connection string");
  }

  // Remove the database name from the connection string
  const newConnectionString = connectionString.replace(
    `/${dbName}`,
    "/postgres",
  );
  const useSsl = false; // dbName?.includes("_prod") ?? false;

  // Connect to the default 'postgres' database (over the socket, if the
  // URL names one — see postgresArgs)
  const { url, hostOptions } = postgresArgs(newConnectionString);
  const sql = postgres(url, {
    ssl: useSsl,
    ...hostOptions,
  });

  try {
    // Check if the database exists
    const result = await sql`
      SELECT 1 FROM pg_database WHERE datname = ${dbName}
    `;

    if (result.length === 0) {
      console.log(`Database ${dbName} does not exist. Creating it now...`);
      // Create the database
      await sql`CREATE DATABASE ${sql(dbName)}`;
      console.log(`Database ${dbName} created successfully.`);
    } else {
      console.log(`Database ${dbName} already exists.`);
    }
  } catch (error) {
    console.error("Error creating database:", error);
    throw error;
  } finally {
    await sql.end();
  }
}
