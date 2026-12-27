/**
 * user.backfillHomeRegions: docs/specs/home-region-backfill.md
 *
 * These tests require TEST_DATABASE_URL to point at the seeded test database.
 */

import { vi } from "vitest";

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: vi.fn().mockResolvedValue({ success: true }) };
  }),
}));

import { eq, inArray, schema, sql } from "@acme/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cleanup,
  createAdminSession,
  createEditorSession,
  createOrgTree,
  createTestClient,
  db,
  getOrCreateF3NationOrg,
  mockAuthWithSession,
  uniqueId,
} from "../__tests__/test-utils";
import type { HierarchyOrgs, OrgTree } from "../__tests__/test-utils";

const MISSING_ID = 2147483647;

describe("user.backfillHomeRegions", () => {
  let tree: OrgTree;
  let orgs: HierarchyOrgs;
  let nationId: number;
  const userIds: number[] = [];
  const eventInstanceIds: number[] = [];

  const createUser = async (homeRegionId: number | null = null) => {
    const [user] = await db
      .insert(schema.users)
      .values({ email: `${uniqueId()}@example.com`, homeRegionId })
      .returning({ id: schema.users.id });
    userIds.push(user!.id);
    return user!.id;
  };

  const createEvent = async (
    orgId: number,
    startDate: string,
    { startTime = "0530", isActive = true } = {},
  ) => {
    const [instance] = await db
      .insert(schema.eventInstances)
      .values({
        name: `Backfill workout ${uniqueId()}`,
        orgId,
        startDate,
        startTime,
        isActive,
        highlight: false,
      })
      .returning({ id: schema.eventInstances.id });
    eventInstanceIds.push(instance!.id);
    return instance!.id;
  };

  const attend = async (
    userId: number,
    orgId: number,
    startDate: string,
    {
      isPlanned = false,
      ...event
    }: { startTime?: string; isPlanned?: boolean; isActive?: boolean } = {},
  ) => {
    const eventInstanceId = await createEvent(orgId, startDate, event);
    await db
      .insert(schema.attendance)
      .values({ userId, eventInstanceId, isPlanned });
  };

  const homeRegionOf = async (userId: number) => {
    const [user] = await db
      .select({ homeRegionId: schema.users.homeRegionId })
      .from(schema.users)
      .where(eq(schema.users.id, userId));
    return user?.homeRegionId;
  };

  const backfill = (
    users: { userId: number; fallbackRegionIds?: number[] }[],
  ) => createTestClient().user.backfillHomeRegions({ users });

  /** The one backend waiting for a lock that `pid` holds. */
  const waitForBlockedBy = (pid: number) =>
    vi.waitFor(
      async () => {
        const waiting = await db.execute<{ pid: number }>(
          sql`SELECT pid FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`,
        );
        expect(waiting).toHaveLength(1);
        return waiting[0]!.pid;
      },
      { timeout: 5000 },
    );

  beforeEach(async () => {
    nationId = (await getOrCreateF3NationOrg()).id;
    tree = createOrgTree();
    orgs = await tree.hierarchy({ parentId: nationId });
    await mockAuthWithSession(await createAdminSession());
  });

  afterEach(async () => {
    if (eventInstanceIds.length > 0)
      await db
        .delete(schema.eventInstances)
        .where(inArray(schema.eventInstances.id, eventInstanceIds.splice(0)));
    for (const userId of userIds.splice(0)) await cleanup.user(userId);
    await tree.cleanup();
  });

  it("stores the parent region of an AO event", async () => {
    const userId = await createUser();
    await attend(userId, orgs.ao.id, "2024-03-01");

    const result = await backfill([{ userId }]);

    expect(result).toEqual({
      assigned: [
        { userId, homeRegionId: orgs.region.id, source: "attendance" },
      ],
      ineligibleFallbackUserIds: [],
      unauthorizedRegionUserIds: [],
    });
    expect(await homeRegionOf(userId)).toBe(orgs.region.id);
  });

  it("stores the region of an event held by the region itself", async () => {
    const userId = await createUser();
    await attend(userId, orgs.region.id, "2024-03-01");

    await backfill([{ userId }]);

    expect(await homeRegionOf(userId)).toBe(orgs.region.id);
  });

  it("climbs to the nearest region however deep the event's org is", async () => {
    const nested = await tree.create({ orgType: "ao", parentId: orgs.ao.id });
    const userId = await createUser();
    await attend(userId, nested.id, "2024-03-01");

    await backfill([{ userId }]);

    expect(await homeRegionOf(userId)).toBe(orgs.region.id);
  });

  it("uses the earliest event by date, then start time", async () => {
    const [laterDay, laterHour] = await Promise.all([
      tree.create({ orgType: "region", parentId: orgs.area.id }),
      tree.create({ orgType: "region", parentId: orgs.area.id }),
    ]);
    const userId = await createUser();
    await attend(userId, laterDay.id, "2024-03-02", { startTime: "0500" });
    await attend(userId, laterHour.id, "2024-03-01", { startTime: "1730" });
    await attend(userId, orgs.ao.id, "2024-03-01", { startTime: "0530" });

    await backfill([{ userId }]);

    expect(await homeRegionOf(userId)).toBe(orgs.region.id);
  });

  it.each(["530", "0530", "130", "0130"])(
    "reads the start time %s as earlier than 0600, and an unreadable one as last",
    async (startTime) => {
      const [early, late, unreadable] = [
        orgs.region,
        await tree.create({ orgType: "region", parentId: orgs.area.id }),
        await tree.create({ orgType: "region", parentId: orgs.area.id }),
      ];
      const userId = await createUser();
      await attend(userId, unreadable.id, "2024-03-01", { startTime: "0:99" });
      await attend(userId, late.id, "2024-03-01", { startTime: "0600" });
      await attend(userId, early.id, "2024-03-01", { startTime });

      const { assigned } = await backfill([{ userId }]);

      expect(assigned).toEqual([
        { userId, homeRegionId: early.id, source: "attendance" },
      ]);
      expect(await homeRegionOf(userId)).toBe(early.id);
    },
  );

  it("breaks a tie on date and time by the lowest event ID", async () => {
    const other = await tree.create({
      orgType: "region",
      parentId: orgs.area.id,
    });
    const userId = await createUser();
    const lower = await createEvent(orgs.ao.id, "2024-03-01");
    const higher = await createEvent(other.id, "2024-03-01");
    for (const eventInstanceId of [higher, lower])
      await db
        .insert(schema.attendance)
        .values({ userId, eventInstanceId, isPlanned: false });

    await backfill([{ userId }]);

    expect(await homeRegionOf(userId)).toBe(orgs.region.id);
  });

  it("gives each user in a batch their own region", async () => {
    const other = await tree.create({
      orgType: "region",
      parentId: orgs.area.id,
    });
    const first = await createUser();
    const second = await createUser();
    const elsewhere = await createUser();
    const viaFallback = await createUser();
    await attend(first, orgs.ao.id, "2024-03-01");
    await attend(second, orgs.ao.id, "2024-03-02");
    await attend(elsewhere, other.id, "2024-03-03");

    const result = await backfill([
      { userId: first },
      { userId: second },
      { userId: elsewhere },
      { userId: viaFallback, fallbackRegionIds: [other.id] },
    ]);

    expect(result.assigned).toHaveLength(4);
    expect(await homeRegionOf(first)).toBe(orgs.region.id);
    expect(await homeRegionOf(second)).toBe(orgs.region.id);
    expect(await homeRegionOf(elsewhere)).toBe(other.id);
    expect(await homeRegionOf(viaFallback)).toBe(other.id);
  });

  it("stores the first eligible fallback in the caller's order", async () => {
    const closedArea = await tree.create({
      orgType: "area",
      parentId: orgs.sector.id,
      isActive: false,
    });
    const underClosedArea = await tree.create({
      orgType: "region",
      parentId: closedArea.id,
    });
    const closed = await tree.create({
      orgType: "region",
      parentId: orgs.area.id,
      isActive: false,
    });
    const later = await tree.create({
      orgType: "region",
      parentId: orgs.area.id,
    });
    const userId = await createUser();

    const result = await backfill([
      {
        userId,
        fallbackRegionIds: [
          underClosedArea.id,
          closed.id,
          later.id,
          orgs.region.id,
        ],
      },
    ]);

    expect(await homeRegionOf(userId)).toBe(later.id);
    expect(result).toEqual({
      assigned: [{ userId, homeRegionId: later.id, source: "fallback" }],
      ineligibleFallbackUserIds: [],
      unauthorizedRegionUserIds: [],
    });
  });

  it("accepts 20 fallback regions for a user and refuses 21", async () => {
    const userId = await createUser();
    const fallbacks = (count: number) =>
      Array.from({ length: count }, () => orgs.region.id);

    await expect(
      backfill([{ userId, fallbackRegionIds: fallbacks(21) }]),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await homeRegionOf(userId)).toBeNull();

    await backfill([{ userId, fallbackRegionIds: fallbacks(20) }]);
    expect(await homeRegionOf(userId)).toBe(orgs.region.id);
  });

  it("saves nothing when one of the batch's writes fails", async () => {
    const other = await tree.create({
      orgType: "region",
      parentId: orgs.area.id,
    });
    const first = await createUser();
    const second = await createUser();
    if (!globalThis.db) throw new Error("Database fixture was not initialized");
    const transaction = db.transaction.bind(db);
    let writes = 0;
    const spy = vi
      .spyOn(globalThis.db, "transaction")
      .mockImplementationOnce((callback, config) =>
        transaction(async (tx) => {
          const update = tx.update.bind(tx);
          vi.spyOn(tx, "update").mockImplementation((table) => {
            writes += 1;
            if (writes === 2) throw new Error("Synthetic write failure");
            return update(table);
          });
          return callback(tx);
        }, config),
      );
    try {
      await expect(
        backfill([
          { userId: first, fallbackRegionIds: [orgs.region.id] },
          { userId: second, fallbackRegionIds: [other.id] },
        ]),
      ).rejects.toThrow("Synthetic write failure");
    } finally {
      spy.mockRestore();
    }

    expect(writes).toBe(2);
    expect(await homeRegionOf(first)).toBeNull();
    expect(await homeRegionOf(second)).toBeNull();
  });

  it("counts a sign-up for a cancelled event", async () => {
    const userId = await createUser();
    await attend(userId, orgs.ao.id, "2024-03-01", {
      isPlanned: true,
      isActive: false,
    });

    await backfill([{ userId }]);

    expect(await homeRegionOf(userId)).toBe(orgs.region.id);
  });

  it("skips an event above the region level for the next one that has a region", async () => {
    const userId = await createUser();
    await attend(userId, orgs.area.id, "2024-03-01");
    await attend(userId, orgs.ao.id, "2024-03-02");

    await backfill([{ userId }]);

    expect(await homeRegionOf(userId)).toBe(orgs.region.id);
  });

  it("uses the fallback when every event is above the region level", async () => {
    const userId = await createUser();
    await attend(userId, orgs.area.id, "2024-03-01");

    await backfill([{ userId, fallbackRegionIds: [orgs.region.id] }]);

    expect(await homeRegionOf(userId)).toBe(orgs.region.id);
  });

  it("stores the attendance region even when it is inactive, ahead of an active fallback", async () => {
    const active = await tree.create({
      orgType: "region",
      parentId: orgs.area.id,
    });
    await tree.setActive(orgs.region.id, false);
    const userId = await createUser();
    await attend(userId, orgs.ao.id, "2024-03-01");

    const result = await backfill([{ userId, fallbackRegionIds: [active.id] }]);

    expect(result.assigned).toEqual([
      { userId, homeRegionId: orgs.region.id, source: "attendance" },
    ]);
    expect(await homeRegionOf(userId)).toBe(orgs.region.id);
  });

  it("stores an eligible fallback for a user with no attendance, and nothing without one", async () => {
    const withFallback = await createUser();
    const without = await createUser();

    const result = await backfill([
      { userId: withFallback, fallbackRegionIds: [orgs.region.id] },
      { userId: without, fallbackRegionIds: [] },
    ]);

    expect(result).toEqual({
      assigned: [
        {
          userId: withFallback,
          homeRegionId: orgs.region.id,
          source: "fallback",
        },
      ],
      ineligibleFallbackUserIds: [],
      unauthorizedRegionUserIds: [],
    });
    expect(await homeRegionOf(withFallback)).toBe(orgs.region.id);
    expect(await homeRegionOf(without)).toBeNull();
  });

  it.each([
    {
      candidates: "no candidate region",
      fallbackRegionIds: [],
      refused: false,
    },
    {
      candidates: "only an unknown fallback",
      fallbackRegionIds: [MISSING_ID],
      refused: true,
    },
  ])(
    "changes nothing when the whole request has $candidates",
    async ({ fallbackRegionIds, refused }) => {
      const userId = await createUser();

      expect(await backfill([{ userId, fallbackRegionIds }])).toEqual({
        assigned: [],
        ineligibleFallbackUserIds: refused ? [userId] : [],
        unauthorizedRegionUserIds: [],
      });
      expect(await homeRegionOf(userId)).toBeNull();
    },
  );

  it("skips only the users whose fallback is not an eligible region", async () => {
    const inactive = await tree.create({
      orgType: "region",
      parentId: orgs.area.id,
      isActive: false,
    });
    const closedArea = await tree.create({
      orgType: "area",
      parentId: orgs.sector.id,
      isActive: false,
    });
    const underClosedArea = await tree.create({
      orgType: "region",
      parentId: closedArea.id,
    });
    const refused = [inactive.id, underClosedArea.id, orgs.ao.id, MISSING_ID];
    const refusedUsers: { userId: number; fallbackRegionIds: number[] }[] = [];
    for (const regionId of refused)
      refusedUsers.push({
        userId: await createUser(),
        fallbackRegionIds: [regionId],
      });
    const accepted = await createUser();

    const result = await backfill([
      ...refusedUsers,
      { userId: accepted, fallbackRegionIds: [orgs.region.id] },
    ]);

    expect(result.ineligibleFallbackUserIds).toEqual(
      refusedUsers.map(({ userId }) => userId),
    );
    expect(await homeRegionOf(accepted)).toBe(orgs.region.id);
    for (const { userId } of refusedUsers)
      expect(await homeRegionOf(userId)).toBeNull();
  });

  it("leaves an existing home region alone and ignores unknown users", async () => {
    const other = await tree.create({
      orgType: "region",
      parentId: orgs.area.id,
    });
    const userId = await createUser(other.id);
    await attend(userId, orgs.ao.id, "2024-03-01");

    const result = await backfill([
      { userId, fallbackRegionIds: [orgs.region.id] },
      { userId: MISSING_ID, fallbackRegionIds: [orgs.region.id] },
    ]);

    expect(result).toEqual({
      assigned: [],
      ineligibleFallbackUserIds: [],
      unauthorizedRegionUserIds: [],
    });
    expect(await homeRegionOf(userId)).toBe(other.id);
  });

  it("keeps a home region the member saves while the backfill is running", async () => {
    const chosen = await tree.create({
      orgType: "region",
      parentId: orgs.area.id,
    });
    const userId = await createUser();
    await attend(userId, orgs.ao.id, "2024-03-01");

    let running: ReturnType<typeof backfill> | undefined;
    await db.transaction(async (tx) => {
      const [self] = await tx.execute<{ pid: number }>(
        sql`SELECT pg_backend_pid() AS pid`,
      );
      await tx
        .update(schema.users)
        .set({ homeRegionId: chosen.id })
        .where(eq(schema.users.id, userId));
      running = backfill([{ userId }]);
      await vi.waitFor(
        async () => {
          const blocked = await db.execute(
            sql`SELECT 1 FROM pg_stat_activity WHERE ${self!.pid} = ANY(pg_blocking_pids(pid))`,
          );
          expect(blocked.length).toBeGreaterThan(0);
        },
        { timeout: 5000 },
      );
    });

    expect((await running!).assigned).toEqual([]);
    expect(await homeRegionOf(userId)).toBe(chosen.id);
  });

  it("does not report a refused user who saves a home region while the backfill is running", async () => {
    const inactive = await tree.create({
      orgType: "region",
      parentId: orgs.area.id,
      isActive: false,
    });
    const saving = await createUser();
    const refused = await createUser();
    let running: ReturnType<typeof backfill> | undefined;

    await db.transaction(async (holder) => {
      await holder
        .update(schema.users)
        .set({ homeRegionId: orgs.region.id })
        .where(eq(schema.users.id, saving));
      const [blocker] = await holder.execute<{ pid: number }>(
        sql`SELECT pg_backend_pid() AS pid`,
      );

      running = backfill(
        [saving, refused].map((userId) => ({
          userId,
          fallbackRegionIds: [inactive.id],
        })),
      );
      await vi.waitFor(
        async () => {
          const waiting = await db.execute(
            sql`SELECT pid FROM pg_stat_activity WHERE ${blocker!.pid}::int = ANY(pg_blocking_pids(pid))`,
          );
          expect(waiting).toHaveLength(1);
        },
        { timeout: 5000 },
      );
    });

    expect(await running).toEqual({
      assigned: [],
      ineligibleFallbackUserIds: [refused],
      unauthorizedRegionUserIds: [],
    });
    expect(await homeRegionOf(saving)).toBe(orgs.region.id);
  });

  it("locks users in ID order, so overlapping backfills cannot deadlock", async () => {
    const other = await tree.create({
      orgType: "region",
      parentId: orgs.area.id,
    });
    const lower = await createUser();
    const higher = await createUser();
    const users = [
      { userId: higher, fallbackRegionIds: [other.id] },
      { userId: lower, fallbackRegionIds: [orgs.region.id] },
    ];
    const running: ReturnType<typeof backfill>[] = [];

    await db.transaction(async (holder) => {
      await holder
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(eq(schema.users.id, lower))
        .for("no key update");
      const [blocker] = await holder.execute<{ pid: number }>(
        sql`SELECT pg_backend_pid() AS pid`,
      );

      running.push(backfill(users));
      await vi.waitFor(
        async () => {
          const waiting = await db.execute(
            sql`SELECT pid FROM pg_stat_activity WHERE ${blocker!.pid}::int = ANY(pg_blocking_pids(pid))`,
          );
          expect(waiting).toHaveLength(1);
        },
        { timeout: 5000 },
      );

      const free = await holder
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(eq(schema.users.id, higher))
        .for("no key update", { skipLocked: true });
      expect(free).toEqual([{ id: higher }]);
      running.push(backfill([...users].reverse()));
    });
    const results = await Promise.all(running);

    expect(results.flatMap(({ assigned }) => assigned)).toHaveLength(2);

    expect(await homeRegionOf(lower)).toBe(orgs.region.id);
    expect(await homeRegionOf(higher)).toBe(other.id);
  });

  it("accepts 500 users and rejects 501 without changing anyone", async () => {
    const userId = await createUser();
    const listOf = (size: number) => [
      { userId, fallbackRegionIds: [orgs.region.id] },
      ...Array.from({ length: size - 1 }, (_, i) => ({
        userId: MISSING_ID - i,
      })),
    ];

    await expect(backfill(listOf(501))).rejects.toMatchObject({
      code: "PAYLOAD_TOO_LARGE",
    });
    expect(await homeRegionOf(userId)).toBeNull();

    await backfill(listOf(500));
    expect(await homeRegionOf(userId)).toBe(orgs.region.id);
  });

  it("rejects a user listed twice", async () => {
    const userId = await createUser();

    await expect(
      backfill([
        { userId, fallbackRegionIds: [orgs.region.id] },
        { userId, fallbackRegionIds: [] },
      ]),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await homeRegionOf(userId)).toBeNull();
  });

  it("accepts an empty list", async () => {
    expect(await backfill([])).toEqual({
      assigned: [],
      ineligibleFallbackUserIds: [],
      unauthorizedRegionUserIds: [],
    });
  });

  it("accepts an API key that is an editor on the nation", async () => {
    const session = createEditorSession({
      orgId: nationId,
      orgName: "Test Nation",
    });
    await mockAuthWithSession({
      ...session,
      id: -1,
      apiKey: {
        id: 1,
        key: "test...key",
        ownerId: 1,
        revokedAt: null,
        expiresAt: null,
        orgIds: [nationId],
      },
    });
    const userId = await createUser();

    await backfill([{ userId, fallbackRegionIds: [orgs.region.id] }]);

    expect(await homeRegionOf(userId)).toBe(orgs.region.id);
  });

  it("gives no one a region outside the caller's orgs, and still serves the rest of the batch", async () => {
    await mockAuthWithSession(
      createEditorSession({ orgId: nationId, orgName: "Test Nation" }),
    );
    const detached = await tree.create({ orgType: "region", parentId: null });
    const attended = await createUser();
    await attend(attended, detached.id, "2024-03-01");
    const onlyDetached = await createUser();
    const detachedFirst = await createUser();
    const allowed = await createUser();
    await attend(allowed, orgs.ao.id, "2024-03-01");

    const result = await backfill([
      { userId: attended, fallbackRegionIds: [orgs.region.id] },
      { userId: onlyDetached, fallbackRegionIds: [detached.id] },
      {
        userId: detachedFirst,
        fallbackRegionIds: [detached.id, orgs.region.id],
      },
      { userId: allowed },
    ]);

    expect(result.ineligibleFallbackUserIds).toEqual([onlyDetached]);
    expect(result.unauthorizedRegionUserIds).toEqual([attended]);
    expect(result.assigned).toHaveLength(2);
    expect(await homeRegionOf(attended)).toBeNull();
    expect(await homeRegionOf(onlyDetached)).toBeNull();
    expect(await homeRegionOf(detachedFirst)).toBe(orgs.region.id);
    expect(await homeRegionOf(allowed)).toBe(orgs.region.id);
  });

  it.each([
    { destination: "detached", managed: false },
    { destination: "under an org the caller can't manage", managed: false },
    { destination: "under another org the caller manages", managed: true },
  ])(
    "skips a member whose attendance region is moved first ($destination)",
    async ({ destination, managed }) => {
      await mockAuthWithSession(
        createEditorSession({ orgId: nationId, orgName: "Test Nation" }),
      );
      const moving = await tree.create({
        orgType: "region",
        parentId: orgs.area.id,
      });
      const newParent =
        destination === "detached"
          ? null
          : await tree.create({
              orgType: "area",
              parentId: managed ? nationId : null,
            });
      const moved = await createUser();
      await attend(moved, moving.id, "2024-03-01");
      const unaffected = await createUser();
      await attend(unaffected, orgs.ao.id, "2024-03-01");

      let running: ReturnType<typeof backfill> | undefined;
      await db.transaction(async (mover) => {
        await mover
          .update(schema.orgs)
          .set({ parentId: newParent?.id ?? null })
          .where(eq(schema.orgs.id, moving.id));
        const [self] = await mover.execute<{ pid: number }>(
          sql`SELECT pg_backend_pid() AS pid`,
        );
        running = backfill([
          { userId: moved, fallbackRegionIds: [orgs.region.id] },
          { userId: unaffected },
        ]);
        await waitForBlockedBy(self!.pid);
      });

      expect(await running).toEqual({
        assigned: [
          {
            userId: unaffected,
            homeRegionId: orgs.region.id,
            source: "attendance",
          },
        ],
        ineligibleFallbackUserIds: [],
        unauthorizedRegionUserIds: [moved],
      });
      expect(await homeRegionOf(moved)).toBeNull();

      await backfill([{ userId: moved, fallbackRegionIds: [orgs.region.id] }]);
      expect(await homeRegionOf(moved)).toBe(managed ? moving.id : null);
    },
  );

  it("makes a move of an attendance region wait until the backfill commits", async () => {
    await mockAuthWithSession(
      createEditorSession({ orgId: nationId, orgName: "Test Nation" }),
    );
    // Inactive, so only the attendance path can hold it.
    const region = await tree.create({
      orgType: "region",
      parentId: orgs.area.id,
      isActive: false,
    });
    const userId = await createUser();
    await attend(userId, region.id, "2024-03-01");

    let running: ReturnType<typeof backfill> | undefined;
    let homeRegionWhenMoved: number | null | undefined;
    let move: Promise<void> | undefined;
    await db.transaction(async (holder) => {
      await holder
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(eq(schema.users.id, userId))
        .for("no key update");
      const [self] = await holder.execute<{ pid: number }>(
        sql`SELECT pg_backend_pid() AS pid`,
      );
      running = backfill([{ userId }]);
      const backfillPid = await waitForBlockedBy(self!.pid);

      move = db.transaction(async (mover) => {
        await mover
          .update(schema.orgs)
          .set({ parentId: null })
          .where(eq(schema.orgs.id, region.id));
        const [user] = await mover
          .select({ homeRegionId: schema.users.homeRegionId })
          .from(schema.users)
          .where(eq(schema.users.id, userId));
        homeRegionWhenMoved = user?.homeRegionId;
      });
      await waitForBlockedBy(backfillPid);
    });

    expect((await running!).assigned).toEqual([
      { userId, homeRegionId: region.id, source: "attendance" },
    ]);
    await move;
    expect(homeRegionWhenMoved).toBe(region.id);
  });

  it("refuses a region editor, even for their own region, and a signed-out caller", async () => {
    const userId = await createUser();
    const users = [{ userId, fallbackRegionIds: [orgs.region.id] }];

    await mockAuthWithSession(
      createEditorSession({ orgId: orgs.region.id, orgName: "Region" }),
    );
    await expect(backfill(users)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await mockAuthWithSession(null);
    await expect(backfill(users)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(await homeRegionOf(userId)).toBeNull();
  });
});
