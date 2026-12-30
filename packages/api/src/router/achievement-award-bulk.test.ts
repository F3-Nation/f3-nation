import { createRouterClient } from "@orpc/server";
import { vi } from "vitest";

const mockLimit = vi.hoisted(() => vi.fn());

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: mockLimit };
  }),
}));

import type { Session } from "@acme/auth";
import type { InferInsertModel } from "@acme/db";
import { asc, eq, inArray, schema, sql } from "@acme/db";
import { F3_NATION_ORG_ID } from "@acme/shared/app/constants";
import { Client, Header } from "@acme/shared/common/enums";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";

import {
  cleanup,
  createNationAdminSession,
  createTestClient,
  db,
  getOrCreateRoles,
  mockAuthWithSession,
  uniqueId,
} from "../__tests__/test-utils";
import { router } from "../index";

const MISSING_ID = 2147483000;

/** A session holding the achievement awards role on `orgId`. */
const awardsSession = (orgId = F3_NATION_ORG_ID, apiKey = true): Session =>
  ({
    ...(apiKey ? { apiKey: { id: 1 } } : {}),
    id: 6262,
    roles: [{ orgId, orgName: `org ${orgId}`, roleName: "achievement_awards" }],
    expires: new Date(Date.now() + 60_000).toISOString(),
  }) as unknown as Session;

describe("automatic achievement awards", () => {
  const createdAchievementIds: number[] = [];
  const createdUserIds: number[] = [];
  const createdKeyIds: number[] = [];
  let regionId: number;

  const insertAchievement = async (
    values: Partial<InferInsertModel<typeof schema.achievements>> = {},
  ) => {
    const [row] = await db
      .insert(schema.achievements)
      .values({
        name: `Bulk ${uniqueId()}`,
        autoAward: true,
        autoCadence: "monthly",
        autoThresholdType: "posts",
        autoThreshold: 12,
        ...values,
      })
      .returning();
    if (!row) throw new Error("achievement insert failed");
    createdAchievementIds.push(row.id);
    return row;
  };

  const createUsers = async (count: number) => {
    const rows = await db
      .insert(schema.users)
      .values(
        Array.from({ length: count }, () => ({
          email: `bulk-${uniqueId()}@example.com`,
          f3Name: "Bulk Test",
        })),
      )
      .returning({ id: schema.users.id });
    const ids = rows.map((r) => r.id).sort((a, b) => a - b);
    createdUserIds.push(...ids);
    return ids;
  };

  const deactivateUser = (id: number) =>
    db
      .update(schema.users)
      .set({ status: "inactive" })
      .where(eq(schema.users.id, id));

  const readAwards = (achievementId: number) =>
    db
      .select({
        userId: schema.achievementsXUsers.userId,
        awardYear: schema.achievementsXUsers.awardYear,
        awardPeriod: schema.achievementsXUsers.awardPeriod,
        dateAwarded: schema.achievementsXUsers.dateAwarded,
        meta: schema.achievementsXUsers.meta,
      })
      .from(schema.achievementsXUsers)
      .where(eq(schema.achievementsXUsers.achievementId, achievementId))
      .orderBy(asc(schema.achievementsXUsers.userId));

  const awardBulk = (
    input: Partial<
      Parameters<
        ReturnType<typeof createTestClient>["achievement"]["awardBulk"]
      >[0]
    > & { id: number; userIds: number[] },
  ) =>
    createTestClient().achievement.awardBulk({
      earnedOn: "2026-04-15",
      source: "auto",
      ...input,
    });

  beforeAll(async () => {
    await getOrCreateRoles();
    const [region] = await db
      .insert(schema.orgs)
      .values({
        name: `Bulk region ${uniqueId()}`,
        orgType: "region",
        parentId: F3_NATION_ORG_ID,
        isActive: true,
      })
      .returning({ id: schema.orgs.id });
    if (!region) throw new Error("region insert failed");
    regionId = region.id;
  });

  beforeEach(async () => {
    mockLimit.mockResolvedValue({
      success: true,
      limit: 10,
      remaining: 9,
      reset: Date.now() + 60000,
    });
    await mockAuthWithSession(awardsSession());
  });

  afterAll(async () => {
    if (createdAchievementIds.length) {
      await db
        .delete(schema.achievementsXUsers)
        .where(
          inArray(
            schema.achievementsXUsers.achievementId,
            createdAchievementIds,
          ),
        );
      await db
        .delete(schema.achievements)
        .where(inArray(schema.achievements.id, createdAchievementIds));
    }
    for (const id of createdKeyIds) await cleanup.apiKey(id);
    for (const id of createdUserIds) await cleanup.user(id);
    await cleanup.org(regionId);
  });

  describe("auto", () => {
    it("lists every active automatic nation-wide achievement with its rule, by name", async () => {
      const tag = uniqueId();
      const filters = { include: [{ event_category: ["first_f"] }] };
      const b = await insertAchievement({
        name: `${tag} b`,
        autoCadence: "weekly",
        autoThresholdType: "qs",
        autoThreshold: 2,
        autoFilters: filters,
      });
      const a = await insertAchievement({ name: `${tag} a` });
      const incomplete = await insertAchievement({
        name: `${tag} c`,
        autoCadence: null,
      });
      await insertAchievement({ name: `${tag} manual`, autoAward: false });
      await insertAchievement({ name: `${tag} deleted`, isActive: false });
      await insertAchievement({
        name: `${tag} region`,
        specificOrgId: regionId,
      });

      const { achievements } = await createTestClient().achievement.auto();

      const mine = achievements.filter((row) => row.name.startsWith(tag));
      expect(mine.map((row) => row.id)).toEqual([a.id, b.id, incomplete.id]);
      expect(mine[1]).toMatchObject({
        autoAward: true,
        autoCadence: "weekly",
        autoThresholdType: "qs",
        autoThreshold: 2,
        autoFilters: filters,
        specificOrgId: null,
      });
      expect(mine[2]?.autoCadence).toBeNull();
      expect(
        achievements.every(
          (row) => row.isActive && row.autoAward && row.specificOrgId === null,
        ),
      ).toBe(true);
    });
  });

  describe("awardBulk", () => {
    it.each(["auto", "backfill"] as const)(
      "stores one award per user with source %s, dated today in Central time",
      async (source) => {
        const row = await insertAchievement();
        const [first, second] = await createUsers(2);

        // 03:00 UTC on June 1 is still May 31 in Central time.
        vi.useFakeTimers({
          toFake: ["Date"],
          now: new Date("2026-06-01T03:00:00Z"),
        });
        const result = await awardBulk({
          id: row.id,
          userIds: [second!, first!],
          source,
        }).finally(() => vi.useRealTimers());

        expect(result).toEqual({
          achievementId: row.id,
          awardYear: 2026,
          awardPeriod: 4,
          awardedUserIds: [first, second],
          alreadyAwardedUserIds: [],
          skippedUserIds: [],
        });
        const stored = {
          awardYear: 2026,
          awardPeriod: 4,
          dateAwarded: "2026-05-31 00:00:00",
          meta: { source },
        };
        expect(await readAwards(row.id)).toEqual([
          { userId: first, ...stored },
          { userId: second, ...stored },
        ]);
      },
    );

    it.each([
      ["weekly", "2025-12-29", 2026, 1],
      ["quarterly", "2026-08-01", 2026, 3],
      ["yearly", "2026-08-01", 2026, 1],
      ["lifetime", "2026-08-01", -1, -1],
    ] as const)(
      "stores a %s award earned on %s as year %i, period %i",
      async (autoCadence, earnedOn, awardYear, awardPeriod) => {
        const row = await insertAchievement({ autoCadence });
        const userIds = await createUsers(1);

        await awardBulk({ id: row.id, userIds, earnedOn });

        expect(await readAwards(row.id)).toMatchObject([
          { userId: userIds[0], awardYear, awardPeriod },
        ]);
      },
    );

    it("leaves an existing award unchanged, and a repeat of the call adds nothing", async () => {
      const row = await insertAchievement();
      const [holder, newcomer] = await createUsers(2);
      await db.insert(schema.achievementsXUsers).values({
        achievementId: row.id,
        userId: holder!,
        awardYear: 2026,
        awardPeriod: 4,
        dateAwarded: "2026-04-20 00:00:00",
      });
      const userIds = [newcomer!, holder!, newcomer!];

      expect(await awardBulk({ id: row.id, userIds })).toMatchObject({
        awardedUserIds: [newcomer],
        alreadyAwardedUserIds: [holder],
      });
      const afterFirst = await readAwards(row.id);
      expect(afterFirst).toMatchObject([
        { userId: holder, dateAwarded: "2026-04-20 00:00:00", meta: null },
        { userId: newcomer, meta: { source: "auto" } },
      ]);

      expect(
        await awardBulk({ id: row.id, userIds, source: "backfill" }),
      ).toMatchObject({
        awardedUserIds: [],
        alreadyAwardedUserIds: [holder, newcomer],
      });
      expect(await readAwards(row.id)).toEqual(afterFirst);
    });

    it("skips and reports missing and inactive users, holders included", async () => {
      const row = await insertAchievement();
      const [active, inactive, inactiveHolder] = await createUsers(3);
      await awardBulk({ id: row.id, userIds: [inactiveHolder!] });
      await deactivateUser(inactive!);
      await deactivateUser(inactiveHolder!);

      expect(
        await awardBulk({
          id: row.id,
          userIds: [
            MISSING_ID,
            inactiveHolder!,
            inactive!,
            active!,
            MISSING_ID,
          ],
        }),
      ).toMatchObject({
        awardedUserIds: [active],
        alreadyAwardedUserIds: [],
        skippedUserIds: [inactive, inactiveHolder, MISSING_ID],
      });
      expect((await readAwards(row.id)).map((r) => r.userId)).toEqual([
        active,
        inactiveHolder,
      ]);
    });

    it("saves nothing and still answers when every user is skipped", async () => {
      const row = await insertAchievement();

      expect(
        await awardBulk({ id: row.id, userIds: [MISSING_ID] }),
      ).toMatchObject({
        awardedUserIds: [],
        alreadyAwardedUserIds: [],
        skippedUserIds: [MISSING_ID],
      });
      expect(await readAwards(row.id)).toEqual([]);
    });

    it("takes 500 users in one call", async () => {
      const row = await insertAchievement();
      const [userId] = await createUsers(1);
      const missing = Array.from({ length: 499 }, (_, i) => MISSING_ID + i);

      const result = await awardBulk({
        id: row.id,
        userIds: [userId!, ...missing],
      });

      expect(result.awardedUserIds).toEqual([userId]);
      expect(result.skippedUserIds).toEqual(missing);
    });

    it("accepts today in Central time and refuses the next day", async () => {
      const row = await insertAchievement();
      const userIds = await createUsers(1);
      vi.useFakeTimers({
        toFake: ["Date"],
        now: new Date("2026-06-01T03:00:00Z"),
      });
      onTestFinished(() => {
        vi.useRealTimers();
      });

      await expect(
        awardBulk({ id: row.id, userIds, earnedOn: "2026-06-01" }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(await readAwards(row.id)).toEqual([]);

      await awardBulk({ id: row.id, userIds, earnedOn: "2026-05-31" });
      expect(await readAwards(row.id)).toMatchObject([{ awardPeriod: 5 }]);
    });

    it.each([
      ["a deleted achievement", { isActive: false }],
      ["one that isn't automatic", { autoAward: false }],
      ["an automatic one with no cadence", { autoCadence: null }],
    ])("refuses %s", async (_, values) => {
      const row = await insertAchievement(values);

      await expect(
        awardBulk({ id: row.id, userIds: await createUsers(1) }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(await readAwards(row.id)).toEqual([]);
    });

    it("refuses a region's achievement", async () => {
      const row = await insertAchievement({ specificOrgId: regionId });

      await expect(
        awardBulk({ id: row.id, userIds: await createUsers(1) }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(await readAwards(row.id)).toEqual([]);
    });

    it("returns NOT_FOUND for a missing achievement", async () => {
      await expect(
        awardBulk({ id: MISSING_ID, userIds: await createUsers(1) }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it.each([
      ["no users", "userIds", { userIds: [] }],
      [
        "over 500 users",
        "userIds",
        { userIds: Array.from({ length: 501 }, (_, i) => i + 1) },
      ],
      ["a date before 2000", "earnedOn", { earnedOn: "0026-04-15" }],
      ["an unknown source", "source", { source: "manual" as never }],
    ])("rejects %s", async (_, field, override) => {
      const row = await insertAchievement();

      await expect(
        awardBulk({ id: row.id, userIds: await createUsers(1), ...override }),
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        cause: { issues: [expect.objectContaining({ path: [field] })] },
      });
      expect(await readAwards(row.id)).toEqual([]);
    });

    it("awards each user once when two calls name them at the same time", async () => {
      const row = await insertAchievement();
      const userIds = await createUsers(5);

      const [a, b] = await Promise.all([
        awardBulk({ id: row.id, userIds }),
        awardBulk({ id: row.id, userIds: [...userIds].reverse() }),
      ]);

      expect(
        [...a.awardedUserIds, ...b.awardedUserIds].sort((x, y) => x - y),
      ).toEqual(userIds);
      expect((await readAwards(row.id)).map((r) => r.userId)).toEqual(userIds);
    });

    /**
     * Holds the achievement's row lock with `autoAward` set in an open
     * transaction, runs `whileWaiting` once a bulk award is blocked on it, then
     * commits. Returns the call's result, or the error it was refused with.
     */
    const awardAcrossLock = async (
      input: { id: number; userIds: number[] },
      autoAward: boolean,
      whileWaiting: () => void = () => undefined,
    ) => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let locked!: (pid: number) => void;
      const held = new Promise<number>((resolve) => (locked = resolve));
      const holding = db.transaction(async (tx) => {
        await tx
          .update(schema.achievements)
          .set({ autoAward })
          .where(eq(schema.achievements.id, input.id));
        const [backend] = await tx.execute<{ pid: number }>(
          sql`SELECT pg_backend_pid() AS pid`,
        );
        locked(backend!.pid);
        await gate;
      });
      try {
        const pid = await held;
        const outcome = awardBulk(input).catch((error: unknown) => error);
        await vi.waitFor(async () => {
          const waiting = await db.execute(
            sql`SELECT 1 FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`,
          );
          expect(waiting).toHaveLength(1);
        }, 5_000);
        whileWaiting();
        release();
        await holding;
        return await outcome;
      } finally {
        release();
        await holding.catch(() => undefined);
      }
    };

    it("refuses when turning automatic awards off commits while the call waits", async () => {
      const row = await insertAchievement();
      const userIds = await createUsers(1);

      expect(
        await awardAcrossLock({ id: row.id, userIds }, false),
      ).toMatchObject({ code: "BAD_REQUEST" });
      expect(await readAwards(row.id)).toEqual([]);
    });

    it("stores the day it was saved when midnight passes while the call waits", async () => {
      const row = await insertAchievement();
      const userIds = await createUsers(1);
      // 04:59 UTC on June 2 is 23:59 on June 1 in Central time.
      vi.useFakeTimers({
        toFake: ["Date"],
        now: new Date("2026-06-02T04:59:00Z"),
      });
      onTestFinished(() => {
        vi.useRealTimers();
      });

      await awardAcrossLock({ id: row.id, userIds }, true, () =>
        vi.setSystemTime(new Date("2026-06-02T05:01:00Z")),
      );

      expect(await readAwards(row.id)).toMatchObject([
        { dateAwarded: "2026-06-02 00:00:00" },
      ]);
    });
  });

  describe("access", () => {
    /** Both endpoints refuse the current caller with `code`; nothing is stored. */
    const expectBothRefused = async (code: string) => {
      const row = await insertAchievement();
      const userIds = await createUsers(1);
      await expect(createTestClient().achievement.auto()).rejects.toMatchObject(
        { code },
      );
      await expect(awardBulk({ id: row.id, userIds })).rejects.toMatchObject({
        code,
      });
      expect(await readAwards(row.id)).toEqual([]);
    };

    it("refuses an F3 Nation admin, signed in or as an API key", async () => {
      const admin = await createNationAdminSession();
      await mockAuthWithSession(admin);
      await expectBothRefused("UNAUTHORIZED");
      await mockAuthWithSession({ ...admin, apiKey: { id: 1 } } as never);
      await expectBothRefused("UNAUTHORIZED");
    });

    it("refuses an anonymous caller", async () => {
      await mockAuthWithSession(null);
      await expectBothRefused("UNAUTHORIZED");
    });

    it("refuses a signed-in person who holds the role", async () => {
      await mockAuthWithSession(awardsSession(F3_NATION_ORG_ID, false));
      await expectBothRefused("UNAUTHORIZED");
    });

    it("refuses a key whose role is on a region", async () => {
      await mockAuthWithSession(awardsSession(regionId));
      await expectBothRefused("UNAUTHORIZED");
    });

    it("refuses a call made on behalf of a user", async () => {
      await mockAuthWithSession({
        ...awardsSession(),
        delegation: { apiKeyId: 1, scopeOrgIds: [F3_NATION_ORG_ID] },
      });
      await expectBothRefused("ACTING_USER_NOT_ALLOWED");
    });

    /**
     * A client sending a real API key as its bearer token. A nation admin
     * creates the key with the achievement awards role, plus editor on
     * `editorOrgId` when given.
     */
    const bearerClient = async (editorOrgId?: number) => {
      await mockAuthWithSession(await createNationAdminSession());
      const key = await createTestClient().apiKey.create({
        name: "bulk bearer",
        roles: [
          { orgId: F3_NATION_ORG_ID, roleName: "achievement_awards" },
          ...(editorOrgId === undefined
            ? []
            : [{ orgId: editorOrgId, roleName: "editor" as const }]),
        ],
      });
      createdKeyIds.push(key.id);
      await mockAuthWithSession(null);
      return createRouterClient(router, {
        context: () => ({
          reqHeaders: new Headers({
            [Header.Client]: Client.ORPC,
            [Header.Authorization]: `Bearer ${key.secret}`,
          }),
        }),
      });
    };

    it("lets a key with only this role use both endpoints and nothing else", async () => {
      const row = await insertAchievement();
      const [userId] = await createUsers(1);
      const client = await bearerClient();

      const { achievements } = await client.achievement.auto();
      expect(achievements.map((a) => a.id)).toContain(row.id);
      await client.achievement.awardBulk({
        id: row.id,
        userIds: [userId!],
        earnedOn: "2026-04-15",
        source: "auto",
      });
      const stored = await readAwards(row.id);
      expect(stored).toMatchObject([{ userId, meta: { source: "auto" } }]);

      const refused = {
        "award by hand": () =>
          client.achievement.award({
            id: row.id,
            orgId: regionId,
            userIds: [userId!],
            earnedOn: "2026-08-01",
          }),
        "edit an achievement": () =>
          client.achievement.crupdate({
            id: row.id,
            name: "Renamed",
          }),
        "delete an achievement": () =>
          client.achievement.delete({ id: row.id }),
        "read one achievement": () => client.achievement.byId({ id: row.id }),
        "list an org's achievements": () =>
          client.achievement.byOrgId({
            orgId: F3_NATION_ORG_ID,
          }),
        "use the Strava role's endpoints": () =>
          client.strava.accessToken({
            userId: userId!,
          }),
        "read a user": () => client.user.byId({ id: userId! }),
        "list API keys": () => client.apiKey.list(),
        "read what only signed-in callers may": () =>
          client.eventTag.byId({ id: 1 }),
      };
      const outcomes = await Promise.all(
        Object.entries(refused).map(async ([action, call]) => [
          action,
          await call().then(
            () => "allowed",
            (error: { code?: string }) => error.code,
          ),
        ]),
      );
      expect(Object.fromEntries(outcomes)).toEqual(
        Object.fromEntries(
          Object.keys(refused).map((action) => [action, "UNAUTHORIZED"]),
        ),
      );
      expect(await readAwards(row.id)).toEqual(stored);
    });

    it("keeps a region editor key with the role inside its region", async () => {
      const row = await insertAchievement();
      const client = await bearerClient(regionId);

      const { achievements } = await client.achievement.auto();
      expect(achievements.map((a) => a.id)).toContain(row.id);
      const mine = await client.org.mine();
      expect(mine.orgs.map((org) => org.id)).toEqual([regionId]);
      const accessible = await client.org.accessible();
      expect(accessible.orgs.map((org) => org.id)).toEqual([regionId]);
      await expect(
        client.achievement.crupdate({ id: row.id, name: "Renamed" }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });
  });
});
