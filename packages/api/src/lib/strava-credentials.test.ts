import { ORPCError } from "@orpc/server";
import type { AppDb } from "@acme/db/client";
import { eq, schema } from "@acme/db";
import { afterEach, describe, expect, it, vi } from "vitest";

import { db, uniqueId } from "../__tests__/test-utils";
import * as logger from "../logger";
import {
  assertStravaConfig,
  exchangeStravaCode,
  getStravaAccessToken,
  readStravaConfig,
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

/** A fake `db.select()` chain that resolves to `rows`. */
const selectResolving = (rows: unknown[]) => ({
  from: () => ({ where: () => ({ limit: () => Promise.resolve(rows) }) }),
});

/** Each `db.select()` returns the next row list, then an empty one. */
const selectSequence = (reads: unknown[][]) => {
  let n = 0;
  return () => {
    const rows = reads[n] ?? [];
    n += 1;
    return selectResolving(rows);
  };
};

const storedBundle = (
  suffix: string,
  expiresAt: number,
): {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
} => ({
  accessToken: `synthetic-access-${suffix}`,
  refreshToken: `synthetic-refresh-${suffix}`,
  expiresAt,
});

/**
 * A fake `db.select()` chain whose query fails with `reason`, which need not
 * be an Error: drizzle passes on whatever the driver rejects with. Like a
 * drizzle query, the chain's end is a thenable rather than a Promise.
 */
const selectRejecting = (reason: unknown) => ({
  from: () => ({
    where: () => ({
      limit: () => ({
        then: (_onFulfilled: unknown, onRejected: (why: unknown) => void) => {
          onRejected(reason);
        },
      }),
    }),
  }),
});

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
    const info = vi.spyOn(logger, "logInfo");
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
    await saveStravaConnectionFromCode({
      db,
      userId,
      code: "reconnect",
      exchange: exchangeOf(bundle("reconnected", 35, 400)),
    });
    releaseRefresh();

    await expect(refreshed).resolves.toBe("synthetic-access-reconnected");
    expect(info).toHaveBeenCalledWith("api.strava.refresh_superseded", {
      userId,
    });
    expect(JSON.stringify(info.mock.calls)).not.toContain("synthetic-");
    const [row] = await rowFor(userId);
    expect(row).toMatchObject({
      athleteId: 35,
      accessToken: "synthetic-access-reconnected",
      refreshToken: "synthetic-refresh-reconnected",
      expiresAt: 400,
    });
  });

  it("saves a refresh on that member only", async () => {
    const userA = await insertUser();
    const userB = await insertUser();
    userIds.push(userA, userB);
    await saveStravaConnectionFromCode({
      db,
      userId: userA,
      code: "a",
      exchange: exchangeOf(bundle("old", 35, 50)),
    });
    await saveStravaConnectionFromCode({
      db,
      userId: userB,
      code: "b",
      exchange: exchangeOf(bundle("live", 36, 500)),
    });

    const token = await getStravaAccessToken({
      db,
      userId: userA,
      now: 100,
      refresh: () =>
        Promise.resolve({
          accessToken: "synthetic-rotated-access",
          refreshToken: "synthetic-rotated-refresh",
          expiresAt: 500,
        }),
    });

    expect(token).toBe("synthetic-rotated-access");
    const [rowA] = await rowFor(userA);
    const [rowB] = await rowFor(userB);
    expect(rowA).toMatchObject({
      accessToken: "synthetic-rotated-access",
      refreshToken: "synthetic-rotated-refresh",
      expiresAt: 500,
    });
    expect(rowB).toMatchObject({
      accessToken: "synthetic-access-live",
      refreshToken: "synthetic-refresh-live",
      expiresAt: 500,
    });
  });

  it("leaves the stored bundle when the refresh is refused", async () => {
    const userId = await insertUser();
    userIds.push(userId);
    await saveStravaConnectionFromCode({
      db,
      userId,
      code: "a",
      exchange: exchangeOf(bundle("old", 35, 50)),
    });

    await expect(
      getStravaAccessToken({
        db,
        userId,
        now: 100,
        refresh: () =>
          Promise.reject(
            new ORPCError("BAD_GATEWAY", { message: "strava_provider_failed" }),
          ),
      }),
    ).rejects.toMatchObject({ code: "BAD_GATEWAY" });
    const [row] = await rowFor(userId);
    expect(row).toMatchObject({
      accessToken: "synthetic-access-old",
      refreshToken: "synthetic-refresh-old",
      expiresAt: 50,
    });
  });

  it("keeps one complete bundle when two refreshes overlap", async () => {
    const userId = await insertUser();
    userIds.push(userId);
    await saveStravaConnectionFromCode({
      db,
      userId,
      code: "a",
      exchange: exchangeOf(bundle("old", 35, 50)),
    });
    const rotated = [
      {
        accessToken: "synthetic-access-first",
        refreshToken: "synthetic-refresh-first",
        expiresAt: 500,
      },
      {
        accessToken: "synthetic-access-second",
        refreshToken: "synthetic-refresh-second",
        expiresAt: 600,
      },
    ] as const;
    let calls = 0;
    const refresh = () => {
      const bundle = rotated[calls] ?? rotated[1];
      calls += 1;
      return Promise.resolve(bundle);
    };

    const [first, second] = await Promise.all([
      getStravaAccessToken({ db, userId, now: 100, refresh }),
      getStravaAccessToken({ db, userId, now: 100, refresh }),
    ]);

    const [row] = await rowFor(userId);
    if (!row) throw new Error("refresh stored no row");
    const stored = rotated.find((item) => item.accessToken === row.accessToken);
    if (!stored) throw new Error("refresh stored a bundle it did not return");
    expect(row).toMatchObject({
      refreshToken: stored.refreshToken,
      expiresAt: stored.expiresAt,
    });
    expect(first).toBe(row.accessToken);
    expect(second).toBe(row.accessToken);
  });

  it("does not spend the code when the user does not exist", async () => {
    const warn = vi.spyOn(logger, "logWarn");
    const exchange = vi.fn(exchangeOf(bundle("missing", 35, 400)));
    await expect(
      saveStravaConnectionFromCode({
        db,
        userId: 2_000_000_000,
        code: "auth-code",
        exchange,
      }),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "F3 user was not found",
    });
    expect(exchange).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith("api.strava.user_missing", {
      userId: 2_000_000_000,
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

  it("reads the client id and secret from the environment", () => {
    try {
      const config = readStravaConfig();
      expect(config.clientId.length).toBeGreaterThan(0);
      expect(config.clientSecret.length).toBeGreaterThan(0);
    } catch (error) {
      expect(error).toMatchObject({ message: "strava_not_configured" });
    }
  });

  it("logs an invalid Strava body without the token values", async () => {
    const warn = vi.spyOn(logger, "logWarn");
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          Response.json({
            access_token: "",
            refresh_token: "synthetic-refresh-secret",
            expires_at: 400,
          }),
        ),
      ),
    );

    await expect(exchangeStravaCode("auth-code", CONFIG)).rejects.toMatchObject(
      { code: "BAD_GATEWAY", message: "strava_provider_failed" },
    );
    expect(warn).toHaveBeenCalledWith("api.strava.provider_invalid_response", {
      field: "tokens",
    });
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain("synthetic-refresh-secret");
    expect(logged).not.toContain("auth-code");
  });

  it("exchanges a code into a stored bundle", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          Response.json({
            access_token: "synthetic-access-exchanged",
            refresh_token: "synthetic-refresh-exchanged",
            expires_at: 400,
            athlete: { id: 35 },
          }),
        ),
      ),
    );

    await expect(exchangeStravaCode("auth-code", CONFIG)).resolves.toEqual({
      accessToken: "synthetic-access-exchanged",
      refreshToken: "synthetic-refresh-exchanged",
      expiresAt: 400,
      athleteId: 35,
    });
  });

  it.each([
    ["unreachable", () => Promise.reject(new Error("synthetic-down"))],
    [
      "not json",
      () =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.reject(new Error("synthetic-body")),
        } as Response),
    ],
    [
      "unreadable rejection",
      () =>
        Promise.resolve({
          ok: false,
          status: 502,
          arrayBuffer: () => Promise.reject(new Error(SECRET_BODY)),
        } as Response),
    ],
    ["not an object", () => Promise.resolve(Response.json([1, 2]))],
    [
      "missing fields",
      () => Promise.resolve(Response.json({ access_token: "" })),
    ],
    [
      "missing athlete",
      () =>
        Promise.resolve(
          Response.json({
            access_token: "a",
            refresh_token: "r",
            expires_at: 1,
            athlete: { id: "35" },
          }),
        ),
    ],
  ])(
    "treats a %s Strava response as a provider failure",
    async (_label, respond) => {
      const warn = vi.spyOn(logger, "logWarn");
      vi.stubGlobal("fetch", vi.fn(respond));

      await expect(
        exchangeStravaCode("auth-code", CONFIG),
      ).rejects.toMatchObject({
        code: "BAD_GATEWAY",
        message: "strava_provider_failed",
      });
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).not.toContain(SECRET_BODY);
      expect(logged).not.toContain("auth-code");
      expect(logged).not.toContain("synthetic-secret");
    },
  );

  it("reports storage failures without the tokens", async () => {
    const errorLog = vi.spyOn(logger, "logError");
    const pg = Object.assign(new Error("synthetic-secret-disk"), {
      code: "23505",
      constraint_name: "some_other_key",
    });
    const failingDb = {
      select: () => selectResolving([{ id: 12 }]),
      insert: () => ({
        values: () => ({
          onConflictDoUpdate: () => Promise.reject(pg),
        }),
      }),
    } as unknown as AppDb;

    await expect(
      saveStravaConnectionFromCode({
        db: failingDb,
        userId: 12,
        code: "auth-code",
        exchange: exchangeOf(bundle("saved", 35, 400)),
      }),
    ).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "Strava credential storage failed",
    });
    const logged = JSON.stringify(errorLog.mock.calls);
    expect(logged).toContain("23505");
    expect(logged).not.toContain("synthetic-secret-disk");
    expect(logged).not.toContain("synthetic-access-saved");
    expect(logged).not.toContain("auth-code");
  });

  it("reports a failed user lookup without spending the code", async () => {
    const errorLog = vi.spyOn(logger, "logError");
    const pg = Object.assign(new Error("synthetic-secret-lookup"), {
      code: "57P01",
    });
    const exchange = vi.fn(exchangeOf(bundle("saved", 35, 400)));
    const failingDb = {
      select: () => selectRejecting(pg),
    } as unknown as AppDb;

    await expect(
      saveStravaConnectionFromCode({
        db: failingDb,
        userId: 12,
        code: "auth-code",
        exchange,
      }),
    ).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "Strava credential storage failed",
    });
    expect(exchange).not.toHaveBeenCalled();
    const logged = JSON.stringify(errorLog.mock.calls);
    expect(logged).toContain("api.strava.storage_failed");
    expect(logged).toContain("57P01");
    expect(logged).toContain("find_user");
    expect(logged).not.toContain("synthetic-secret-lookup");
    expect(logged).not.toContain("auth-code");
  });

  it("reports a read failure without a token", async () => {
    const errorLog = vi.spyOn(logger, "logError");
    const failingDb = {
      // A non-Error rejection is the case the log must still refuse to record.
      select: () => selectRejecting("synthetic-secret-read"),
    } as unknown as AppDb;

    await expect(
      getStravaAccessToken({
        db: failingDb,
        userId: 12,
        now: 100,
        refresh: () => Promise.reject(new Error("must not refresh")),
      }),
    ).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "Strava credential storage failed",
    });
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain(
      "synthetic-secret-read",
    );
  });

  it("uses a newer unexpired bundle that kept the same refresh token", async () => {
    const first = storedBundle("old", 50);
    const newer = {
      accessToken: "synthetic-access-same-refresh",
      refreshToken: first.refreshToken,
      expiresAt: 500,
    };
    const fakeDb = {
      select: selectSequence([[first], [newer]]),
    } as unknown as AppDb;

    await expect(
      getStravaAccessToken({
        db: fakeDb,
        userId: 12,
        now: 100,
        refresh: () =>
          Promise.reject(
            new ORPCError("BAD_GATEWAY", { message: "strava_provider_failed" }),
          ),
      }),
    ).resolves.toBe("synthetic-access-same-refresh");
  });

  it("logs a lost refresh when the stored row is gone", async () => {
    const info = vi.spyOn(logger, "logInfo");
    const fakeDb = {
      select: selectSequence([[storedBundle("old", 50)], []]),
      update: () => ({
        set: () => ({
          where: () => ({
            returning: () => Promise.resolve([]),
          }),
        }),
      }),
    } as unknown as AppDb;

    await expect(
      getStravaAccessToken({
        db: fakeDb,
        userId: 12,
        now: 100,
        refresh: () =>
          Promise.resolve({
            accessToken: "synthetic-access-lost",
            refreshToken: "synthetic-refresh-lost",
            expiresAt: 500,
          }),
      }),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "strava_not_connected",
    });
    const logged = JSON.stringify(info.mock.calls);
    expect(logged).toContain("api.strava.refresh_superseded");
    expect(logged).toContain("api.strava.not_connected");
    expect(logged).not.toContain("synthetic-");
  });

  it("uses a newer bundle when this refresh is refused", async () => {
    const info = vi.spyOn(logger, "logInfo");
    const fakeDb = {
      select: selectSequence([
        [storedBundle("old", 50)],
        [storedBundle("winner", 500)],
      ]),
    } as unknown as AppDb;

    await expect(
      getStravaAccessToken({
        db: fakeDb,
        userId: 12,
        now: 100,
        refresh: () =>
          Promise.reject(
            new ORPCError("BAD_GATEWAY", { message: "strava_provider_failed" }),
          ),
      }),
    ).resolves.toBe("synthetic-access-winner");
    const logged = JSON.stringify(info.mock.calls);
    expect(logged).toContain("api.strava.refresh_recovered");
    expect(logged).not.toContain("synthetic-access");
    expect(logged).not.toContain("synthetic-refresh");
  });

  it("keeps the provider error when a refused refresh has no newer bundle", async () => {
    const expired = storedBundle("old", 50);
    const fakeDb = {
      select: selectSequence([[expired], [expired]]),
    } as unknown as AppDb;

    await expect(
      getStravaAccessToken({
        db: fakeDb,
        userId: 12,
        now: 100,
        refresh: () =>
          Promise.reject(
            new ORPCError("BAD_GATEWAY", { message: "strava_provider_failed" }),
          ),
      }),
    ).rejects.toMatchObject({
      code: "BAD_GATEWAY",
      message: "strava_provider_failed",
    });
  });

  it("keeps the provider error when the newer bundle is already expired", async () => {
    const fakeDb = {
      select: selectSequence([
        [storedBundle("old", 50)],
        [storedBundle("other", 80)],
      ]),
    } as unknown as AppDb;

    await expect(
      getStravaAccessToken({
        db: fakeDb,
        userId: 12,
        now: 100,
        refresh: () =>
          Promise.reject(
            new ORPCError("BAD_GATEWAY", { message: "strava_provider_failed" }),
          ),
      }),
    ).rejects.toMatchObject({
      code: "BAD_GATEWAY",
      message: "strava_provider_failed",
    });
  });
});
