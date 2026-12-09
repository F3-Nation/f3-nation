import { ORPCError } from "@orpc/server";
import { eq, schema } from "@acme/db";
import { afterEach, describe, expect, it, vi } from "vitest";

import { db, uniqueId } from "../__tests__/test-utils";
import * as logger from "../logger";
import {
  assertStravaConfig,
  exchangeStravaCode,
  getStravaAccessToken,
  refreshStravaToken,
  saveStravaConnectionFromCode,
  stravaCredentialsAreAudited,
} from "./strava-credentials";

const CONFIG = { clientId: "synthetic-id", clientSecret: "synthetic-secret" };
const SECRET_BODY = "synthetic-provider-secret-body";

const bundle = (suffix: string, athleteId: number, expiresAt: number) => ({
  accessToken: `synthetic-access-${suffix}`,
  refreshToken: `synthetic-refresh-${suffix}`,
  expiresAt,
  athleteId,
});

const exchangeOf = (value: ReturnType<typeof bundle>) => () =>
  Promise.resolve(value);

const insertUser = async () => {
  const [user] = await db
    .insert(schema.users)
    .values({ email: `strava-${uniqueId()}@example.com` })
    .returning({ id: schema.users.id });
  if (!user) throw new Error("user insert failed");
  return user.id;
};

const rowFor = (userId: number) =>
  db
    .select()
    .from(schema.userStravaCredentials)
    .where(eq(schema.userStravaCredentials.userId, userId))
    .limit(1);

describe("Strava credential storage", () => {
  const userIds: number[] = [];

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const userId of userIds) {
      await db.delete(schema.users).where(eq(schema.users.id, userId));
    }
    userIds.length = 0;
  });

  it("fails closed when the client id or secret is missing", () => {
    expect(() =>
      assertStravaConfig({ clientId: undefined, clientSecret: "s" }),
    ).toThrow(ORPCError);
    expect(() =>
      assertStravaConfig({ clientId: "id", clientSecret: undefined }),
    ).toThrow(ORPCError);
  });

  it("stores a connection and returns no tokens from the save", async () => {
    const userId = await insertUser();
    userIds.push(userId);
    const info = vi.spyOn(logger, "logInfo");

    await saveStravaConnectionFromCode({
      db,
      userId,
      code: "auth-code",
      exchange: exchangeOf(bundle("saved", 35, 400)),
    });

    const [row] = await rowFor(userId);
    expect(row).toMatchObject({
      userId,
      athleteId: 35,
      accessToken: "synthetic-access-saved",
      refreshToken: "synthetic-refresh-saved",
      expiresAt: 400,
    });
    const logged = JSON.stringify(info.mock.calls);
    expect(logged).not.toContain("synthetic-access-saved");
    expect(logged).not.toContain("synthetic-refresh-saved");
    expect(logged).not.toContain("auth-code");
  });

  it("refuses an athlete that already belongs to someone else", async () => {
    const owner = await insertUser();
    const other = await insertUser();
    userIds.push(owner, other);
    await saveStravaConnectionFromCode({
      db,
      userId: owner,
      code: "first",
      exchange: exchangeOf(bundle("owner", 35, 400)),
    });

    await expect(
      saveStravaConnectionFromCode({
        db,
        userId: other,
        code: "second",
        exchange: exchangeOf(bundle("other", 35, 500)),
      }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "strava_ownership_conflict",
    });

    const [kept] = await rowFor(owner);
    expect(kept?.accessToken).toBe("synthetic-access-owner");
    expect(await rowFor(other)).toEqual([]);
  });

  it("reports a missing F3 user without the provider bundle", async () => {
    await expect(
      saveStravaConnectionFromCode({
        db,
        userId: 2_000_000_000,
        code: "auth-code",
        exchange: exchangeOf(bundle("missing", 35, 400)),
      }),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "F3 user was not found",
    });
  });

  it("returns a stored token that is still valid and does not refresh", async () => {
    const userId = await insertUser();
    userIds.push(userId);
    await saveStravaConnectionFromCode({
      db,
      userId,
      code: "auth-code",
      exchange: exchangeOf(bundle("live", 36, 500)),
    });

    const token = await getStravaAccessToken({
      db,
      userId,
      now: 100,
      refresh: () => Promise.reject(new Error("must not refresh")),
    });

    expect(token).toBe("synthetic-access-live");
  });

  it("refreshes an expired token and lets a reconnect replace that row", async () => {
    const userId = await insertUser();
    userIds.push(userId);
    await saveStravaConnectionFromCode({
      db,
      userId,
      code: "auth-code",
      exchange: exchangeOf(bundle("old", 35, 50)),
    });

    let releaseRefresh: () => void = () => undefined;
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    let markRefreshStarted: () => void = () => undefined;
    const refreshStarted = new Promise<void>((resolve) => {
      markRefreshStarted = resolve;
    });

    const refreshed = getStravaAccessToken({
      db,
      userId,
      now: 100,
      refresh: async (refreshToken) => {
        expect(refreshToken).toBe("synthetic-refresh-old");
        markRefreshStarted();
        await refreshGate;
        return {
          accessToken: "synthetic-rotated-access",
          refreshToken: "synthetic-rotated-refresh",
          expiresAt: 500,
        };
      },
    });

    await refreshStarted;
    const saved = saveStravaConnectionFromCode({
      db,
      userId,
      code: "reconnect",
      exchange: exchangeOf(bundle("reconnected", 35, 400)),
    });
    releaseRefresh();

    await expect(refreshed).resolves.toBe("synthetic-rotated-access");
    await saved;
    const [row] = await rowFor(userId);
    expect(row).toMatchObject({
      athleteId: 35,
      accessToken: "synthetic-access-reconnected",
      refreshToken: "synthetic-refresh-reconnected",
      expiresAt: 400,
    });
  });

  it("is not connected when the user has no row", async () => {
    const userId = await insertUser();
    userIds.push(userId);
    await expect(
      getStravaAccessToken({
        db,
        userId,
        now: 100,
        refresh: () => {
          throw new Error("must not refresh");
        },
      }),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "strava_not_connected",
    });
  });

  it("does not put the credential table on the audit trigger", async () => {
    const result = await stravaCredentialsAreAudited(db);
    expect(result).toEqual([]);
  });

  it("drops a rejected Strava body instead of logging it", async () => {
    const warn = vi.spyOn(logger, "logWarn");
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response(SECRET_BODY, { status: 400 }))),
    );

    await expect(exchangeStravaCode("auth-code", CONFIG)).rejects.toMatchObject(
      {
        code: "BAD_GATEWAY",
        message: "strava_provider_failed",
      },
    );
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain(SECRET_BODY);
    expect(logged).not.toContain("synthetic-secret");
    expect(logged).not.toContain("auth-code");
  });

  it("refreshes with the stored token and keeps the athlete unchanged", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        const body =
          typeof init.body === "string"
            ? init.body
            : init.body instanceof URLSearchParams
              ? init.body.toString()
              : "";
        expect(body).toContain("grant_type=refresh_token");
        expect(body).toContain("refresh_token=synthetic-refresh-old");
        expect(body).not.toContain("athlete");
        return Response.json({
          access_token: "synthetic-rotated-access",
          refresh_token: "synthetic-rotated-refresh",
          expires_at: 500,
        });
      }),
    );

    await expect(
      refreshStravaToken("synthetic-refresh-old", CONFIG),
    ).resolves.toEqual({
      accessToken: "synthetic-rotated-access",
      refreshToken: "synthetic-rotated-refresh",
      expiresAt: 500,
    });
  });
});
