import { vi } from "vitest";

const mockLimit = vi.hoisted(() => vi.fn());

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: mockLimit };
  }),
}));

import type { InferInsertModel } from "@acme/db";
import { eq, inArray, schema, sql } from "@acme/db";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import {
  cleanup,
  createAdminSession,
  createEditorSession,
  createNoPermissionSession,
  createTestClient,
  db,
  getOrCreateF3NationOrg,
  mockAuthWithSession,
  uniqueId,
} from "../__tests__/test-utils";

describe("Achievement Router", () => {
  const createdAchievementIds: number[] = [];
  const createdEventTypeIds: number[] = [];
  const createdEventTagIds: number[] = [];
  const createdOrgIds: number[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    mockLimit.mockResolvedValue({
      success: true,
      limit: 10,
      remaining: 9,
      reset: Date.now() + 60000,
    });
  });

  afterAll(async () => {
    if (createdAchievementIds.length) {
      await db
        .delete(schema.achievements)
        .where(inArray(schema.achievements.id, createdAchievementIds));
    }
    if (createdEventTagIds.length) {
      await db
        .delete(schema.eventTags)
        .where(inArray(schema.eventTags.id, createdEventTagIds));
    }
    for (const id of createdEventTypeIds) await cleanup.eventType(id);
    for (const id of createdOrgIds.reverse()) await cleanup.org(id);
  });

  const createOrg = async (
    orgType: "region" | "ao" | "area",
    options?: { parentId?: number; isActive?: boolean },
  ) => {
    const nation = await getOrCreateF3NationOrg();
    const [org] = await db
      .insert(schema.orgs)
      .values({
        name: `Test ${orgType} ${uniqueId()}`,
        orgType,
        parentId: options?.parentId ?? nation.id,
        isActive: options?.isActive ?? true,
      })
      .returning();
    if (!org) throw new Error("org insert failed");
    createdOrgIds.push(org.id);
    return org;
  };

  const createEventType = async (
    specificOrgId: number | null,
    isActive = true,
  ) => {
    const [row] = await db
      .insert(schema.eventTypes)
      .values({
        name: `Type ${uniqueId()}`,
        eventCategory: "first_f",
        specificOrgId,
        isActive,
      })
      .returning();
    if (!row) throw new Error("event type insert failed");
    createdEventTypeIds.push(row.id);
    return row;
  };

  const createEventTag = async (
    specificOrgId: number | null,
    isActive = true,
  ) => {
    const [row] = await db
      .insert(schema.eventTags)
      .values({ name: `Tag ${uniqueId()}`, specificOrgId, isActive })
      .returning();
    if (!row) throw new Error("event tag insert failed");
    createdEventTagIds.push(row.id);
    return row;
  };

  const insertAchievement = async (
    values: Partial<InferInsertModel<typeof schema.achievements>>,
  ) => {
    const [row] = await db
      .insert(schema.achievements)
      .values({ name: `Achievement ${uniqueId()}`, ...values })
      .returning();
    if (!row) throw new Error("achievement insert failed");
    createdAchievementIds.push(row.id);
    return row;
  };

  const readAchievement = async (id: number) => {
    const [row] = await db
      .select()
      .from(schema.achievements)
      .where(eq(schema.achievements.id, id));
    return row;
  };

  const achievementsNamed = (name: string) =>
    db
      .select()
      .from(schema.achievements)
      .where(eq(schema.achievements.name, name));

  /** The server process id of the connection running `tx`. */
  const backendPid = async (tx: Pick<typeof db, "execute">) => {
    const [row] = await tx.execute<{ pid: number }>(
      sql`SELECT pg_backend_pid() AS pid`,
    );
    if (!row) throw new Error("pg_backend_pid returned no row");
    return row.pid;
  };

  /** Waits until some session is blocked on a lock held by `blockerPid`. */
  const waitForLockWait = async (blockerPid: number, timeoutMs = 5_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const rows = await db.execute(
        sql`SELECT 1 FROM pg_stat_activity WHERE ${blockerPid}::int = ANY(pg_blocking_pids(pid))`,
      );
      if (rows.length > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`No session waited on a lock held by ${blockerPid}`);
  };

  const editorOf = (org: { id: number; name: string }) =>
    mockAuthWithSession(
      createEditorSession({ orgId: org.id, orgName: org.name }),
    );

  const autoFields = {
    autoAward: true,
    autoCadence: "monthly" as const,
    autoThresholdType: "posts" as const,
    autoThreshold: 20,
  };

  describe("byOrgId", () => {
    it("lists the org's active achievements and nation-wide ones, by name", async () => {
      const region = await createOrg("region");
      const otherRegion = await createOrg("region");
      const tag = uniqueId();
      const own = await insertAchievement({
        name: `B own ${tag}`,
        specificOrgId: region.id,
      });
      const nationWide = await insertAchievement({
        name: `A nation ${tag}`,
        specificOrgId: null,
      });
      await insertAchievement({
        name: `C inactive ${tag}`,
        specificOrgId: region.id,
        isActive: false,
      });
      await insertAchievement({
        name: `D other ${tag}`,
        specificOrgId: otherRegion.id,
      });
      await editorOf(region);

      const result = await createTestClient().achievement.byOrgId({
        orgId: region.id,
      });
      const mine = result.achievements.filter((a) => a.name.endsWith(tag));

      expect(mine.map((a) => a.id)).toEqual([nationWide.id, own.id]);

      const regionOnly = await createTestClient().achievement.byOrgId({
        orgId: region.id,
        ignoreNationAchievements: true,
      });
      expect(regionOnly.achievements.map((a) => a.id)).toEqual([own.id]);
    });

    it("refuses a caller without the permission on the org", async () => {
      const region = await createOrg("region");
      const otherRegion = await createOrg("region");

      await editorOf(otherRegion);
      await expect(
        createTestClient().achievement.byOrgId({ orgId: region.id }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });

      await mockAuthWithSession(createNoPermissionSession());
      await expect(
        createTestClient().achievement.byOrgId({ orgId: region.id }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });

    it("returns NOT_FOUND for a missing org", async () => {
      await mockAuthWithSession(await createAdminSession());
      await expect(
        createTestClient().achievement.byOrgId({ orgId: 2147483000 }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });

  describe("byId", () => {
    it("returns the achievement", async () => {
      const region = await createOrg("region");
      const row = await insertAchievement({
        specificOrgId: region.id,
        ...autoFields,
        autoFilters: { include: [{ first_f_ind: 1 }] },
      });
      await editorOf(region);

      const { achievement } = await createTestClient().achievement.byId({
        id: row.id,
      });

      expect(achievement).toMatchObject({
        id: row.id,
        name: row.name,
        specificOrgId: region.id,
        isActive: true,
        autoAward: true,
        autoCadence: "monthly",
        autoThresholdType: "posts",
        autoThreshold: 20,
        autoFilters: { include: [{ first_f_ind: 1 }] },
      });
    });

    it("returns a deleted achievement", async () => {
      const region = await createOrg("region");
      const row = await insertAchievement({
        specificOrgId: region.id,
        isActive: false,
      });
      await editorOf(region);

      const { achievement } = await createTestClient().achievement.byId({
        id: row.id,
      });

      expect(achievement).toMatchObject({ id: row.id, isActive: false });
    });

    it("refuses another region's achievement to a caller without the permission on its org", async () => {
      const region = await createOrg("region");
      const row = await insertAchievement({ specificOrgId: region.id });

      await editorOf(await createOrg("region"));
      await expect(
        createTestClient().achievement.byId({ id: row.id }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });

      await mockAuthWithSession(createNoPermissionSession());
      await expect(
        createTestClient().achievement.byId({ id: row.id }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });

    it("returns a nation-wide achievement to an editor of any region, not to a caller without the permission", async () => {
      const row = await insertAchievement({ specificOrgId: null });

      await editorOf(await createOrg("region"));
      const { achievement } = await createTestClient().achievement.byId({
        id: row.id,
      });
      expect(achievement).toMatchObject({ id: row.id, specificOrgId: null });

      await mockAuthWithSession(createNoPermissionSession());
      await expect(
        createTestClient().achievement.byId({ id: row.id }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });

    it("refuses an anonymous caller on both reads", async () => {
      const region = await createOrg("region");
      const row = await insertAchievement({ specificOrgId: region.id });
      await mockAuthWithSession(null);

      await expect(
        createTestClient().achievement.byId({ id: row.id }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      await expect(
        createTestClient().achievement.byOrgId({ orgId: region.id }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });

    it("returns NOT_FOUND for a missing id", async () => {
      await editorOf(await createOrg("region"));
      await expect(
        createTestClient().achievement.byId({ id: 2147483000 }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });

  describe("crupdate: create", () => {
    it("stores a manual region achievement with trimmed text and empty filters", async () => {
      const region = await createOrg("region");
      await editorOf(region);
      const name = `Manual ${uniqueId()}`;

      const { achievement } = await createTestClient().achievement.crupdate({
        name: `  ${name}  `,
        description: "   ",
        imageUrl: "https://example.com/badge.png",
        specificOrgId: region.id,
        autoAward: false,
      });
      createdAchievementIds.push(achievement.id);

      expect(await readAchievement(achievement.id)).toMatchObject({
        name,
        description: null,
        imageUrl: "https://example.com/badge.png",
        specificOrgId: region.id,
        isActive: true,
        autoAward: false,
        autoCadence: null,
        autoThreshold: null,
        autoThresholdType: null,
        autoFilters: {},
      });
    });

    it("lets a nation-wide achievement filter on an AO in any region", async () => {
      const region = await createOrg("region");
      const ao = await createOrg("ao", { parentId: region.id });
      await mockAuthWithSession(await createAdminSession());
      const autoFilters = { include: [{ ao_org_id: ao.id }] };

      const { achievement } = await createTestClient().achievement.crupdate({
        name: `Nation AO ${uniqueId()}`,
        specificOrgId: null,
        ...autoFields,
        autoFilters,
      });
      createdAchievementIds.push(achievement.id);

      expect(await readAchievement(achievement.id)).toMatchObject({
        specificOrgId: null,
        autoFilters,
      });
    });

    it("accepts an AO under an org between it and the region", async () => {
      const region = await createOrg("region");
      const between = await createOrg("area", { parentId: region.id });
      const ao = await createOrg("ao", { parentId: between.id });
      await editorOf(region);
      const autoFilters = { include: [{ ao_org_id: ao.id }] };

      const { achievement } = await createTestClient().achievement.crupdate({
        name: `Nested AO ${uniqueId()}`,
        specificOrgId: region.id,
        ...autoFields,
        autoFilters,
      });
      createdAchievementIds.push(achievement.id);

      expect((await readAchievement(achievement.id))?.autoFilters).toEqual(
        autoFilters,
      );
    });

    it("stores an automatic achievement with filters on the region's own and nation-wide types and tags", async () => {
      const region = await createOrg("region");
      const ao = await createOrg("ao", { parentId: region.id });
      const ownType = await createEventType(region.id);
      const nationType = await createEventType(null);
      const ownTag = await createEventTag(region.id);
      await editorOf(region);
      const autoFilters = {
        include: [
          { event_category: ["first_f" as const, "third_f" as const] },
          { event_type_id: [ownType.id, nationType.id] },
          { ao_org_id: ao.id },
        ],
        exclude: [{ event_tag_id: [ownTag.id] }, { second_f_ind: 1 as const }],
      };

      const { achievement } = await createTestClient().achievement.crupdate({
        name: `Auto ${uniqueId()}`,
        specificOrgId: region.id,
        ...autoFields,
        autoFilters,
      });
      createdAchievementIds.push(achievement.id);

      expect(await readAchievement(achievement.id)).toMatchObject({
        ...autoFields,
        specificOrgId: region.id,
        autoFilters,
      });
    });

    it("lets a nation admin create a nation-wide achievement", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { achievement } = await createTestClient().achievement.crupdate({
        name: `Nation ${uniqueId()}`,
        specificOrgId: null,
      });
      createdAchievementIds.push(achievement.id);

      expect(await readAchievement(achievement.id)).toMatchObject({
        specificOrgId: null,
      });
    });

    it("refuses a region editor creating a nation-wide achievement", async () => {
      const region = await createOrg("region");
      await editorOf(region);
      const name = `Refused ${uniqueId()}`;

      await expect(
        createTestClient().achievement.crupdate({ name, specificOrgId: null }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(await achievementsNamed(name)).toEqual([]);
    });

    it("refuses an editor creating one for another region", async () => {
      const region = await createOrg("region");
      const otherRegion = await createOrg("region");
      await editorOf(region);
      const name = `Cross ${uniqueId()}`;

      await expect(
        createTestClient().achievement.crupdate({
          name,
          specificOrgId: otherRegion.id,
        }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(await achievementsNamed(name)).toEqual([]);
    });

    it("refuses a caller with no role", async () => {
      const region = await createOrg("region");
      await mockAuthWithSession(createNoPermissionSession());
      const name = `NoRole ${uniqueId()}`;

      await expect(
        createTestClient().achievement.crupdate({
          name,
          specificOrgId: region.id,
        }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(await achievementsNamed(name)).toEqual([]);
    });

    it("returns NOT_FOUND for an org that doesn't exist", async () => {
      await mockAuthWithSession(await createAdminSession());
      await expect(
        createTestClient().achievement.crupdate({
          name: `Missing org ${uniqueId()}`,
          specificOrgId: 2147483000,
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it.each([
      ["an AO", "ao", true],
      ["an inactive region", "region", false],
    ] as const)(
      "refuses %s as the achievement's org",
      async (_, orgType, isActive) => {
        const region = await createOrg("region");
        const org =
          orgType === "ao"
            ? await createOrg("ao", { parentId: region.id })
            : await createOrg("region", { isActive });
        await mockAuthWithSession(await createAdminSession());
        const name = `Bad org ${uniqueId()}`;

        await expect(
          createTestClient().achievement.crupdate({
            name,
            specificOrgId: org.id,
          }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(await achievementsNamed(name)).toEqual([]);
      },
    );

    it("checks the region's status after a deactivation another save commits first", async () => {
      const region = await createOrg("region");
      await editorOf(region);
      const name = `Racing region ${uniqueId()}`;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked!: () => void;
      const deactivated = new Promise<void>((resolve) => {
        locked = resolve;
      });

      let blockerPid = 0;
      const deactivating = db.transaction(async (tx) => {
        await tx
          .update(schema.orgs)
          .set({ isActive: false })
          .where(eq(schema.orgs.id, region.id));
        blockerPid = await backendPid(tx);
        locked();
        await gate;
      });
      try {
        // `deactivating` settles first only if its setup failed, so that failure
        // surfaces here instead of as a test timeout.
        await Promise.race([deactivated, deactivating]);
        const outcome = createTestClient()
          .achievement.crupdate({ name, specificOrgId: region.id })
          .then(
            () => "saved",
            (error: unknown) => error,
          );
        await waitForLockWait(blockerPid);
        release();
        await deactivating;

        expect(await outcome).toMatchObject({ code: "BAD_REQUEST" });
        expect(await achievementsNamed(name)).toEqual([]);
      } finally {
        release();
        await deactivating.catch(() => undefined);
      }
    });

    it("requires a name", async () => {
      const region = await createOrg("region");
      await editorOf(region);
      await expect(
        createTestClient().achievement.crupdate({ specificOrgId: region.id }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    });

    it.each([
      ["no threshold", { ...autoFields, autoThreshold: undefined }],
      ["no cadence", { ...autoFields, autoCadence: undefined }],
      ["no threshold type", { ...autoFields, autoThresholdType: undefined }],
      ["a zero threshold", { ...autoFields, autoThreshold: 0 }],
      [
        "an unknown threshold type",
        { ...autoFields, autoThresholdType: "miles" },
      ],
      ["an unknown cadence", { ...autoFields, autoCadence: "daily" }],
      [
        "an unknown filter key",
        { ...autoFields, autoFilters: { include: [{ region_id: [1] }] } },
      ],
      [
        "an unknown filter section",
        { ...autoFields, autoFilters: { only: [] } },
      ],
      ["a non-http image URL", { imageUrl: "javascript:alert(1)" }],
      ["a name over 100 characters", { name: "x".repeat(101) }],
      ["a description over 500 characters", { description: "x".repeat(501) }],
    ])("refuses an achievement with %s", async (_, fields) => {
      const region = await createOrg("region");
      await editorOf(region);
      const name = `Invalid ${uniqueId()}`;

      await expect(
        createTestClient().achievement.crupdate({
          name,
          specificOrgId: region.id,
          // Deliberately invalid values the input type doesn't allow.
          ...(fields as object),
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(await achievementsNamed(name)).toEqual([]);
    });

    it("refuses filters that name another region's or an inactive type, tag or AO", async () => {
      const region = await createOrg("region");
      const otherRegion = await createOrg("region");
      const otherType = await createEventType(otherRegion.id);
      const inactiveTag = await createEventTag(null, false);
      const otherAo = await createOrg("ao", { parentId: otherRegion.id });
      const inactiveAo = await createOrg("ao", {
        parentId: region.id,
        isActive: false,
      });
      const childArea = await createOrg("area", { parentId: region.id });
      await editorOf(region);

      for (const clause of [
        { event_type_id: [otherType.id] },
        { event_tag_id: [inactiveTag.id] },
        { ao_org_id: otherAo.id },
        { ao_org_id: inactiveAo.id },
        { ao_org_id: childArea.id },
        { event_type_id: [2147483000] },
      ]) {
        const name = `Bad filter ${uniqueId()}`;
        await expect(
          createTestClient().achievement.crupdate({
            name,
            specificOrgId: region.id,
            ...autoFields,
            autoFilters: { include: [clause] },
          }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(await achievementsNamed(name)).toEqual([]);
      }
    });

    it("lets a nation-wide achievement use only nation-wide types and tags", async () => {
      const region = await createOrg("region");
      const regionType = await createEventType(region.id);
      const regionTag = await createEventTag(region.id);
      const nationType = await createEventType(null);
      await mockAuthWithSession(await createAdminSession());

      for (const clause of [
        { event_type_id: [regionType.id] },
        { event_tag_id: [regionTag.id] },
      ]) {
        const name = `Nation filter ${uniqueId()}`;
        await expect(
          createTestClient().achievement.crupdate({
            name,
            specificOrgId: null,
            ...autoFields,
            autoFilters: { include: [clause] },
          }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(await achievementsNamed(name)).toEqual([]);
      }

      const { achievement } = await createTestClient().achievement.crupdate({
        name: `Nation filter ${uniqueId()}`,
        specificOrgId: null,
        ...autoFields,
        autoFilters: { include: [{ event_type_id: [nationType.id] }] },
      });
      createdAchievementIds.push(achievement.id);
      expect((await readAchievement(achievement.id))?.autoFilters).toEqual({
        include: [{ event_type_id: [nationType.id] }],
      });
    });
  });

  describe("crupdate: update", () => {
    it("changes only the fields sent", async () => {
      const region = await createOrg("region");
      const row = await insertAchievement({
        specificOrgId: region.id,
        description: "Keep me",
        imageUrl: "https://example.com/a.png",
        ...autoFields,
        autoFilters: { include: [{ first_f_ind: 1 }] },
      });
      await editorOf(region);

      await createTestClient().achievement.crupdate({
        id: row.id,
        name: "Renamed",
        autoThreshold: 30,
      });

      expect(await readAchievement(row.id)).toMatchObject({
        name: "Renamed",
        description: "Keep me",
        imageUrl: "https://example.com/a.png",
        specificOrgId: region.id,
        autoAward: true,
        autoCadence: "monthly",
        autoThresholdType: "posts",
        autoThreshold: 30,
        autoFilters: { include: [{ first_f_ind: 1 }] },
      });
    });

    it("clears a field sent as null", async () => {
      const region = await createOrg("region");
      const row = await insertAchievement({
        specificOrgId: region.id,
        description: "Old",
      });
      await editorOf(region);

      await createTestClient().achievement.crupdate({
        id: row.id,
        description: null,
      });

      expect((await readAchievement(row.id))?.description).toBeNull();
    });

    it("checks the auto-award rule against the stored row", async () => {
      const region = await createOrg("region");
      const row = await insertAchievement({
        specificOrgId: region.id,
        autoAward: false,
        autoCadence: "weekly",
        autoThresholdType: "qs",
      });
      await editorOf(region);

      await expect(
        createTestClient().achievement.crupdate({
          id: row.id,
          autoAward: true,
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect((await readAchievement(row.id))?.autoAward).toBe(false);

      await createTestClient().achievement.crupdate({
        id: row.id,
        autoAward: true,
        autoThreshold: 5,
      });
      expect(await readAchievement(row.id)).toMatchObject({
        autoAward: true,
        autoCadence: "weekly",
        autoThresholdType: "qs",
        autoThreshold: 5,
      });
    });

    it("refuses to move an achievement to another org", async () => {
      const region = await createOrg("region");
      const row = await insertAchievement({ specificOrgId: region.id });
      await mockAuthWithSession(await createAdminSession());

      for (const specificOrgId of [null, (await createOrg("region")).id]) {
        await expect(
          createTestClient().achievement.crupdate({
            id: row.id,
            specificOrgId,
          }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      }
      expect((await readAchievement(row.id))?.specificOrgId).toBe(region.id);
    });

    it("returns NOT_FOUND for a missing id", async () => {
      await mockAuthWithSession(await createAdminSession());
      await expect(
        createTestClient().achievement.crupdate({ id: 2147483000, name: "x" }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("refuses an editor of another region", async () => {
      const region = await createOrg("region");
      const otherRegion = await createOrg("region");
      const row = await insertAchievement({ specificOrgId: region.id });
      await editorOf(otherRegion);

      await expect(
        createTestClient().achievement.crupdate({ id: row.id, name: "Taken" }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect((await readAchievement(row.id))?.name).toBe(row.name);
    });

    it("refuses a region editor changing a nation-wide achievement", async () => {
      const region = await createOrg("region");
      const row = await insertAchievement({ specificOrgId: null });
      await editorOf(region);

      await expect(
        createTestClient().achievement.crupdate({ id: row.id, name: "Taken" }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect((await readAchievement(row.id))?.name).toBe(row.name);
    });
  });

  describe("crupdate: update, more cases", () => {
    it("checks filter references on update against the stored org", async () => {
      const region = await createOrg("region");
      const otherRegion = await createOrg("region");
      const ownType = await createEventType(region.id);
      const otherType = await createEventType(otherRegion.id);
      const stored = { include: [{ first_f_ind: 1 }] };
      const row = await insertAchievement({
        specificOrgId: region.id,
        ...autoFields,
        autoFilters: stored,
      });
      await editorOf(region);

      await expect(
        createTestClient().achievement.crupdate({
          id: row.id,
          autoFilters: { include: [{ event_type_id: [otherType.id] }] },
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect((await readAchievement(row.id))?.autoFilters).toEqual(stored);

      await createTestClient().achievement.crupdate({
        id: row.id,
        autoFilters: { include: [{ event_type_id: [ownType.id] }] },
      });
      expect((await readAchievement(row.id))?.autoFilters).toEqual({
        include: [{ event_type_id: [ownType.id] }],
      });
    });

    it("accepts the stored org sent back unchanged", async () => {
      const region = await createOrg("region");
      const row = await insertAchievement({ specificOrgId: region.id });
      await editorOf(region);

      await createTestClient().achievement.crupdate({
        id: row.id,
        specificOrgId: region.id,
        name: "Same org",
      });

      expect(await readAchievement(row.id)).toMatchObject({
        name: "Same org",
        specificOrgId: region.id,
      });
    });

    it("returns the stored achievement when nothing changes", async () => {
      const region = await createOrg("region");
      const row = await insertAchievement({ specificOrgId: region.id });
      await editorOf(region);

      const { achievement } = await createTestClient().achievement.crupdate({
        id: row.id,
      });

      expect(achievement).toMatchObject({ id: row.id, name: row.name });
    });

    it("returns a stored automatic achievement that breaks the rule when nothing changes", async () => {
      const region = await createOrg("region");
      const row = await insertAchievement({
        specificOrgId: region.id,
        autoAward: true,
      });
      await editorOf(region);

      const { achievement } = await createTestClient().achievement.crupdate({
        id: row.id,
      });

      expect(achievement).toMatchObject({ id: row.id, autoAward: true });
    });

    it("returns NOT_FOUND when the achievement is removed while the save waits for it", async () => {
      const region = await createOrg("region");
      const row = await insertAchievement({ specificOrgId: region.id });
      await editorOf(region);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked!: () => void;
      const held = new Promise<void>((resolve) => {
        locked = resolve;
      });

      let blockerPid = 0;
      const removing = db.transaction(async (tx) => {
        await tx
          .select()
          .from(schema.achievements)
          .where(eq(schema.achievements.id, row.id))
          .for("update");
        blockerPid = await backendPid(tx);
        locked();
        await gate;
        await tx
          .delete(schema.achievements)
          .where(eq(schema.achievements.id, row.id));
      });
      try {
        // `removing` settles first only if its setup failed, so that failure
        // surfaces here instead of as a test timeout.
        await Promise.race([held, removing]);
        const outcome = createTestClient()
          .achievement.crupdate({ id: row.id, name: "Too late" })
          .then(
            () => "saved",
            (error: unknown) => error,
          );
        await waitForLockWait(blockerPid);
        release();
        await removing;

        expect(await outcome).toMatchObject({ code: "NOT_FOUND" });
        expect(await readAchievement(row.id)).toBeUndefined();
      } finally {
        release();
        await removing.catch(() => undefined);
      }
    });

    it("checks the auto-award rule against a change another save commits first", async () => {
      const region = await createOrg("region");
      const row = await insertAchievement({
        specificOrgId: region.id,
        autoAward: false,
        autoCadence: "weekly",
        autoThresholdType: "qs",
        autoThreshold: 3,
      });
      await editorOf(region);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked!: () => void;
      const cleared = new Promise<void>((resolve) => {
        locked = resolve;
      });

      let blockerPid = 0;
      const clearing = db.transaction(async (tx) => {
        await tx
          .update(schema.achievements)
          .set({ autoCadence: null })
          .where(eq(schema.achievements.id, row.id));
        blockerPid = await backendPid(tx);
        locked();
        await gate;
      });
      try {
        // `clearing` settles first only if its setup failed, so that failure
        // surfaces here instead of as a test timeout.
        await Promise.race([cleared, clearing]);
        const enabling = createTestClient().achievement.crupdate({
          id: row.id,
          autoAward: true,
        });
        const outcome = enabling.then(
          () => "saved",
          (error: unknown) => error,
        );
        await waitForLockWait(blockerPid);
        release();
        await clearing;

        expect(await outcome).toMatchObject({ code: "BAD_REQUEST" });
        expect(await readAchievement(row.id)).toMatchObject({
          autoAward: false,
          autoCadence: null,
        });
      } finally {
        release();
        await clearing.catch(() => undefined);
      }
    });

    it("accepts a stored non-http image URL sent back unchanged, but not a new one", async () => {
      const region = await createOrg("region");
      const row = await insertAchievement({
        specificOrgId: region.id,
        imageUrl: "badge.png",
      });
      await editorOf(region);

      await createTestClient().achievement.crupdate({
        id: row.id,
        imageUrl: "badge.png",
        name: "Kept image",
      });
      expect(await readAchievement(row.id)).toMatchObject({
        name: "Kept image",
        imageUrl: "badge.png",
      });

      await expect(
        createTestClient().achievement.crupdate({
          id: row.id,
          imageUrl: "other.png",
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect((await readAchievement(row.id))?.imageUrl).toBe("badge.png");
    });

    it("accepts a stored non-http image URL with surrounding spaces sent back trimmed", async () => {
      const region = await createOrg("region");
      const row = await insertAchievement({
        specificOrgId: region.id,
        imageUrl: " badge.png ",
      });
      await editorOf(region);

      await createTestClient().achievement.crupdate({
        id: row.id,
        imageUrl: " badge.png ",
        name: "Kept spaced image",
      });

      expect(await readAchievement(row.id)).toMatchObject({
        name: "Kept spaced image",
        imageUrl: "badge.png",
      });
    });

    describe("a stored clause naming an AO that is no longer usable", () => {
      const setUp = async () => {
        const otherRegion = await createOrg("region");
        const region = await createOrg("region");
        const ao = await createOrg("ao", { parentId: region.id });
        const eventType = await createEventType(region.id);
        const otherType = await createEventType(region.id);
        const row = await insertAchievement({
          specificOrgId: region.id,
          ...autoFields,
          autoFilters: {
            include: [
              {
                ao_org_id: ao.id,
                event_type_id: [eventType.id],
                first_f_ind: true,
              },
            ],
          },
        });
        const kept = {
          event_type_id: [eventType.id],
          first_f_ind: 1 as const,
          ao_org_id: ao.id,
        };
        await editorOf(region);
        return { otherRegion, ao, eventType, otherType, row, kept };
      };

      const deactivate = (aoId: number) =>
        db
          .update(schema.orgs)
          .set({ isActive: false })
          .where(eq(schema.orgs.id, aoId));

      const deactivateType = (typeId: number) =>
        db
          .update(schema.eventTypes)
          .set({ isActive: false })
          .where(eq(schema.eventTypes.id, typeId));

      const save = (rowId: number, autoFilters: object) =>
        createTestClient().achievement.crupdate({ id: rowId, autoFilters });

      const storedFilters = async (rowId: number) =>
        (await readAchievement(rowId))?.autoFilters;

      it("accepts the unchanged clause after the AO is deactivated", async () => {
        const { ao, row, kept } = await setUp();
        await deactivate(ao.id);

        await createTestClient().achievement.crupdate({
          id: row.id,
          name: "Kept AO",
          autoFilters: { include: [kept] },
        });
        expect(await readAchievement(row.id)).toMatchObject({
          name: "Kept AO",
          autoFilters: { include: [kept] },
        });
      });

      it("rejects a new clause reusing the deactivated AO", async () => {
        const { ao, row, kept } = await setUp();
        await deactivate(ao.id);

        const before = await storedFilters(row.id);
        await expect(
          save(row.id, { include: [kept, { ao_org_id: ao.id }] }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(await storedFilters(row.id)).toEqual(before);
      });

      it("accepts the unchanged clause after its event type is deactivated", async () => {
        const { eventType, row, kept } = await setUp();
        await deactivateType(eventType.id);

        await save(row.id, { include: [kept] });
        expect(await storedFilters(row.id)).toEqual({ include: [kept] });
      });

      it("rejects a new clause naming the deactivated event type", async () => {
        const { eventType, row, kept } = await setUp();
        await deactivateType(eventType.id);

        const before = await storedFilters(row.id);
        await expect(
          save(row.id, {
            include: [kept],
            exclude: [{ event_type_id: [eventType.id] }],
          }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(await storedFilters(row.id)).toEqual(before);
      });

      it("rejects the unchanged clause moved to the other list", async () => {
        const { ao, row, kept } = await setUp();
        await deactivate(ao.id);

        const before = await storedFilters(row.id);
        await expect(save(row.id, { exclude: [kept] })).rejects.toMatchObject({
          code: "BAD_REQUEST",
        });
        expect(await storedFilters(row.id)).toEqual(before);
      });

      it("rejects the clause with a changed condition", async () => {
        const { ao, otherType, row, kept } = await setUp();
        await deactivate(ao.id);

        const before = await storedFilters(row.id);
        await expect(
          save(row.id, {
            include: [{ ...kept, event_type_id: [otherType.id] }],
          }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(await storedFilters(row.id)).toEqual(before);
      });

      it("rejects the unchanged clause after the AO leaves the region", async () => {
        const { otherRegion, ao, row, kept } = await setUp();
        await db
          .update(schema.orgs)
          .set({ parentId: otherRegion.id })
          .where(eq(schema.orgs.id, ao.id));

        const before = await storedFilters(row.id);
        await expect(save(row.id, { include: [kept] })).rejects.toMatchObject({
          code: "BAD_REQUEST",
        });
        expect(await storedFilters(row.id)).toEqual(before);
      });

      it("rejects the unchanged clause once another save removes it first", async () => {
        const { ao, row, kept } = await setUp();
        await deactivate(ao.id);
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        let locked!: () => void;
        const removed = new Promise<void>((resolve) => {
          locked = resolve;
        });

        let blockerPid = 0;
        const removing = db.transaction(async (tx) => {
          await tx
            .update(schema.achievements)
            .set({ autoFilters: {} })
            .where(eq(schema.achievements.id, row.id));
          blockerPid = await backendPid(tx);
          locked();
          await gate;
        });
        try {
          // `removing` settles first only if its setup failed, so that failure
          // surfaces here instead of as a test timeout.
          await Promise.race([removed, removing]);
          const outcome = save(row.id, { include: [kept] }).then(
            () => "saved",
            (error: unknown) => error,
          );
          await waitForLockWait(blockerPid);
          release();
          await removing;

          expect(await outcome).toMatchObject({ code: "CONFLICT" });
          expect(await storedFilters(row.id)).toEqual({});
        } finally {
          release();
          await removing.catch(() => undefined);
        }
      });
    });

    it("lets a nation admin change and delete a nation-wide achievement", async () => {
      const row = await insertAchievement({ specificOrgId: null });
      await mockAuthWithSession(await createAdminSession());

      await createTestClient().achievement.crupdate({
        id: row.id,
        name: "Nation renamed",
      });
      await createTestClient().achievement.delete({ id: row.id });

      expect(await readAchievement(row.id)).toMatchObject({
        name: "Nation renamed",
        isActive: false,
      });
    });
  });

  describe("delete", () => {
    it("marks the achievement inactive", async () => {
      const region = await createOrg("region");
      const row = await insertAchievement({ specificOrgId: region.id });
      await editorOf(region);

      const result = await createTestClient().achievement.delete({
        id: row.id,
      });

      expect(result).toEqual({ achievementId: row.id });
      expect(await readAchievement(row.id)).toMatchObject({
        isActive: false,
        name: row.name,
      });
    });

    it("returns NOT_FOUND for a missing id", async () => {
      await mockAuthWithSession(await createAdminSession());
      await expect(
        createTestClient().achievement.delete({ id: 2147483000 }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it.each([
      ["an editor of another region", "other"],
      ["a region editor, for a nation-wide achievement", "nation"],
    ] as const)("refuses %s", async (_, scope) => {
      const region = await createOrg("region");
      const otherRegion = await createOrg("region");
      const row = await insertAchievement({
        specificOrgId: scope === "nation" ? null : otherRegion.id,
      });
      await editorOf(region);

      await expect(
        createTestClient().achievement.delete({ id: row.id }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect((await readAchievement(row.id))?.isActive).toBe(true);
    });
  });
});
