import { ORPCError } from "@orpc/server";

import type { AppDb } from "@acme/db/client";
import { and, eq, schema, sql } from "@acme/db";
import { env } from "@acme/env";

import * as logger from "../logger";
import { getPgError } from "./user";

/** The role an API key holds to store and refresh Strava connections. */
export const STRAVA_CREDENTIALS_ROLE = "strava_credentials";

const OWNERSHIP_CONSTRAINT = "user_strava_credentials_athlete_id_key";
const EXCHANGE_URL = "https://www.strava.com/oauth/token";
const REFRESH_URL = "https://www.strava.com/api/v3/oauth/token";
const STRAVA_TIMEOUT_MS = 10_000;

export interface StravaClientConfig {
  clientId: string;
  clientSecret: string;
}

interface StravaBundle {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  athleteId: number;
}

type RefreshBundle = Omit<StravaBundle, "athleteId">;

export type StravaExchange = (code: string) => Promise<StravaBundle>;
export type StravaRefresh = (refreshToken: string) => Promise<RefreshBundle>;

/**
 * Fail closed when either value is missing. Callers pass the env values in
 * so a test can cover the empty case without changing the process env.
 */
export const assertStravaConfig = (config: {
  clientId: string | undefined;
  clientSecret: string | undefined;
}): StravaClientConfig => {
  if (!config.clientId || !config.clientSecret) {
    throw new ORPCError("INTERNAL_SERVER_ERROR", {
      message: "strava_not_configured",
    });
  }
  return { clientId: config.clientId, clientSecret: config.clientSecret };
};

export const readStravaConfig = (): StravaClientConfig =>
  assertStravaConfig({
    clientId: env.STRAVA_CLIENT_ID,
    clientSecret: env.STRAVA_CLIENT_SECRET,
  });

const providerFailed = (): never => {
  throw new ORPCError("BAD_GATEWAY", { message: "strava_provider_failed" });
};

const positiveInt = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : undefined;

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

const parseBundle = (
  body: unknown,
  requireAthlete: boolean,
): StravaBundle | RefreshBundle => {
  if (typeof body !== "object" || body === null) {
    logger.logWarn("api.strava.provider_invalid_response", { field: "body" });
    return providerFailed();
  }
  const record = body as Record<string, unknown>;
  const accessToken = nonEmpty(record.access_token);
  const refreshToken = nonEmpty(record.refresh_token);
  const expiresAt = positiveInt(record.expires_at);
  if (!accessToken || !refreshToken || expiresAt === undefined) {
    logger.logWarn("api.strava.provider_invalid_response", { field: "tokens" });
    return providerFailed();
  }
  if (!requireAthlete) {
    return { accessToken, refreshToken, expiresAt };
  }
  const athlete = record.athlete;
  const athleteId =
    typeof athlete === "object" && athlete !== null
      ? positiveInt((athlete as Record<string, unknown>).id)
      : undefined;
  if (athleteId === undefined) {
    logger.logWarn("api.strava.provider_invalid_response", {
      field: "athlete",
    });
    return providerFailed();
  }
  return { accessToken, refreshToken, expiresAt, athleteId };
};

const postForm = async (
  url: string,
  fields: Record<string, string>,
): Promise<unknown> => {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields),
      signal: AbortSignal.timeout(STRAVA_TIMEOUT_MS),
    });
  } catch (error) {
    logger.logWarn("api.strava.provider_unreachable", {
      errorClass: error instanceof Error ? error.name : "unknown",
    });
    return providerFailed();
  }
  if (!response.ok) {
    // Drop the body. Strava's error page is not a token, and it is not ours to log.
    await response.arrayBuffer().catch(() => undefined);
    logger.logWarn("api.strava.provider_rejected", { status: response.status });
    return providerFailed();
  }
  try {
    return (await response.json()) as unknown;
  } catch {
    logger.logWarn("api.strava.provider_invalid_response", { field: "json" });
    return providerFailed();
  }
};

export const exchangeStravaCode = async (
  code: string,
  config: StravaClientConfig,
): Promise<StravaBundle> => {
  const body = await postForm(EXCHANGE_URL, {
    client_id: config.clientId,
    client_secret: config.clientSecret,
    code,
    grant_type: "authorization_code",
  });
  return parseBundle(body, true) as StravaBundle;
};

export const refreshStravaToken = async (
  refreshToken: string,
  config: StravaClientConfig,
): Promise<RefreshBundle> => {
  const body = await postForm(REFRESH_URL, {
    client_id: config.clientId,
    client_secret: config.clientSecret,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });
  return parseBundle(body, false);
};

const storageFailed = (
  userId: number,
  operation: string,
  error: unknown,
): never => {
  const pg = getPgError(error);
  logger.logError("api.strava.storage_failed", {
    userId,
    operation,
    errorClass: error instanceof Error ? error.name : "unknown",
    pgCode: pg?.code,
  });
  throw new ORPCError("INTERNAL_SERVER_ERROR", {
    message: "Strava credential storage failed",
  });
};

/**
 * Store the bundle Strava returned for `code`. The user is checked first so
 * a bad id does not spend the one-time authorization code. A refresh that
 * started earlier cannot overwrite this write: its update matches the
 * refresh token it read, and a reconnect always stores a new one.
 */
export const saveStravaConnectionFromCode = async ({
  db,
  userId,
  code,
  exchange,
}: {
  db: AppDb;
  userId: number;
  code: string;
  exchange: StravaExchange;
}): Promise<void> => {
  let user: { id: number } | undefined;
  try {
    [user] = await db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.id, userId))
      .limit(1);
  } catch (error) {
    storageFailed(userId, "find_user", error);
  }
  if (!user) {
    logger.logWarn("api.strava.user_missing", { userId });
    throw new ORPCError("NOT_FOUND", { message: "F3 user was not found" });
  }
  const bundle = await exchange(code);
  try {
    await db
      .insert(schema.userStravaCredentials)
      .values({
        userId,
        athleteId: bundle.athleteId,
        accessToken: bundle.accessToken,
        refreshToken: bundle.refreshToken,
        expiresAt: bundle.expiresAt,
      })
      .onConflictDoUpdate({
        target: schema.userStravaCredentials.userId,
        set: {
          athleteId: bundle.athleteId,
          accessToken: bundle.accessToken,
          refreshToken: bundle.refreshToken,
          expiresAt: bundle.expiresAt,
        },
      });
  } catch (error) {
    if (error instanceof ORPCError) throw error;
    const pg = getPgError(error);
    if (pg?.code === "23505" && pg.constraint_name === OWNERSHIP_CONSTRAINT) {
      logger.logWarn("api.strava.ownership_conflict", { userId });
      throw new ORPCError("CONFLICT", {
        message: "strava_ownership_conflict",
      });
    }
    if (pg?.code === "23503") {
      logger.logWarn("api.strava.user_missing", { userId });
      throw new ORPCError("NOT_FOUND", { message: "F3 user was not found" });
    }
    storageFailed(userId, "save", error);
  }
  logger.logInfo("api.strava.connection_saved", { userId });
};

export const getStravaAccessToken = async ({
  db,
  userId,
  now,
  refresh,
}: {
  db: AppDb;
  userId: number;
  now: number;
  refresh: StravaRefresh;
}): Promise<string> => {
  const readRow = async () => {
    const [row] = await db
      .select({
        accessToken: schema.userStravaCredentials.accessToken,
        refreshToken: schema.userStravaCredentials.refreshToken,
        expiresAt: schema.userStravaCredentials.expiresAt,
      })
      .from(schema.userStravaCredentials)
      .where(eq(schema.userStravaCredentials.userId, userId))
      .limit(1);
    return row;
  };

  try {
    const row = await readRow();
    if (!row) {
      logger.logInfo("api.strava.not_connected", { userId });
      throw new ORPCError("NOT_FOUND", { message: "strava_not_connected" });
    }
    if (row.expiresAt > now) return row.accessToken;
    // Strava invalidates a refresh token as soon as it rotates it. If this
    // call loses the race, the winner's newer bundle is already stored.
    let bundle: RefreshBundle;
    try {
      bundle = await refresh(row.refreshToken);
    } catch (error) {
      const current = await readRow();
      if (current && current.expiresAt > now) {
        logger.logInfo("api.strava.refresh_recovered", { userId });
        return current.accessToken;
      }
      throw error;
    }
    // Match the refresh token this call read. A reconnect, or a refresh that
    // finished first, stored a different one and must not be overwritten.
    const [written] = await db
      .update(schema.userStravaCredentials)
      .set({
        accessToken: bundle.accessToken,
        refreshToken: bundle.refreshToken,
        expiresAt: bundle.expiresAt,
      })
      .where(
        and(
          eq(schema.userStravaCredentials.userId, userId),
          eq(schema.userStravaCredentials.refreshToken, row.refreshToken),
        ),
      )
      .returning({
        accessToken: schema.userStravaCredentials.accessToken,
      });
    if (written) return written.accessToken;
    logger.logInfo("api.strava.refresh_superseded", { userId });
    const current = await readRow();
    if (!current) {
      logger.logInfo("api.strava.not_connected", { userId });
      throw new ORPCError("NOT_FOUND", { message: "strava_not_connected" });
    }
    return current.accessToken;
  } catch (error) {
    if (error instanceof ORPCError) throw error;
    return storageFailed(userId, "read", error);
  }
};

/** Trigger rows for this table. Empty means the tokens are not copied into history. */
export const stravaCredentialsAreAudited = (db: AppDb) =>
  db.execute(
    sql`SELECT tgname FROM pg_trigger WHERE tgname = 'zz_audit_user_strava_credentials'`,
  );
