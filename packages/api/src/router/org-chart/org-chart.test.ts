/**
 * Tests for Org Chart Router endpoints
 *
 * These tests require:
 * - TEST_DATABASE_URL environment variable to be set
 * - Test database to be seeded with test data
 */

import { vi } from "vitest";

// Use vi.hoisted to ensure mockLimit is available when vi.mock runs (mocks are hoisted)
const mockLimit = vi.hoisted(() => vi.fn());

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: mockLimit };
  }),
}));

import { eq, inArray, schema } from "@acme/db";
import {
  afterAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import {
  cleanup,
  createAdminSession,
  createTestClient,
  db,
  getOrCreateF3NationOrg,
  mockAuthWithSession,
  uniqueId,
} from "../../__tests__/test-utils";

import type { OrgType } from "@acme/shared/app/enums";

describe("Org Chart Router", () => {
  const createdEventIds: number[] = [];
  const createdLocationIds: number[] = [];
  const createdOrgIds: number[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    // Reset rate limiter to allow requests
    mockLimit.mockResolvedValue({
      success: true,
      limit: 10,
      remaining: 9,
      reset: Date.now() + 60000,
    });
  });

  afterAll(async () => {
    for (const eventId of createdEventIds.reverse()) {
      try {
        await cleanup.event(eventId);
      } catch {
        // Ignore errors during cleanup
      }
    }
    for (const locationId of createdLocationIds.reverse()) {
      try {
        await cleanup.location(locationId);
      } catch {
        // Ignore errors during cleanup
      }
    }
    for (const orgId of createdOrgIds.reverse()) {
      try {
        await cleanup.org(orgId);
      } catch {
        // Ignore errors during cleanup
      }
    }
  });

  const createOrg = async (params: {
    orgType: OrgType;
    parentId?: number | null;
  }) => {
    const [org] = await db
      .insert(schema.orgs)
      .values({
        name: `Test ${params.orgType} ${uniqueId()}`,
        orgType: params.orgType,
        parentId: params.parentId ?? null,
        isActive: true,
      })
      .returning();

    if (org) {
      createdOrgIds.push(org.id);
    }

    return org;
  };

  const createLocation = async (orgId: number) => {
    const [location] = await db
      .insert(schema.locations)
      .values({
        name: `Test Location ${uniqueId()}`,
        orgId,
        isActive: true,
        latitude: 35.5,
        longitude: -80.5,
      })
      .returning();

    if (location) {
      createdLocationIds.push(location.id);
    }

    return location;
  };

  const createEvent = async (params: { orgId: number; locationId: number }) => {
    const [event] = await db
      .insert(schema.events)
      .values({
        name: `Test Event ${uniqueId()}`,
        orgId: params.orgId,
        locationId: params.locationId,
        dayOfWeek: "monday",
        startTime: "0530",
        isActive: true,
        highlight: false,
        startDate: "2026-01-01",
        isPrivate: false,
      })
      .returning();

    if (event) {
      createdEventIds.push(event.id);
    }

    return event;
  };

  describe("all", () => {
    it("should only return orgs with direct active locations", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const nation = await getOrCreateF3NationOrg();
      const sector = await createOrg({
        orgType: "sector",
        parentId: nation.id,
      });
      const area = sector
        ? await createOrg({ orgType: "area", parentId: sector.id })
        : null;
      const region = area
        ? await createOrg({ orgType: "region", parentId: area.id })
        : null;
      const ao = region
        ? await createOrg({ orgType: "ao", parentId: region.id })
        : null;

      if (!sector || !area || !region || !ao) {
        throw new Error("Failed to create org fixtures");
      }

      const location = await createLocation(region.id);
      if (!location) throw new Error("Failed to create location fixture");

      await createEvent({ orgId: ao.id, locationId: location.id });

      const regionWithoutLocation = await createOrg({
        orgType: "region",
        parentId: area.id,
      });
      if (!regionWithoutLocation) {
        throw new Error("Failed to create region without a location");
      }

      const client = createTestClient();
      const result = await client.orgChart.all();

      const orgs = result.orgs.filter((org): org is NonNullable<typeof org> =>
        Boolean(org),
      );
      const returnedOrgIds = orgs.map((org) => org.orgId);
      const regionSummary = orgs.find((org) => org.orgId === region.id);

      expect(returnedOrgIds).toContain(region.id);
      expect(returnedOrgIds).not.toContain(sector.id);
      expect(returnedOrgIds).not.toContain(area.id);
      expect(returnedOrgIds).not.toContain(nation.id);
      expect(returnedOrgIds).not.toContain(ao.id);
      expect(returnedOrgIds).not.toContain(regionWithoutLocation.id);

      expect(regionSummary).toBeDefined();
      if (!regionSummary) {
        throw new Error("Expected region summary to be defined");
      }
      expect(regionSummary.activeLocations.length).toBe(1);
      expect(regionSummary.activeLocations[0]?.eventCount).toBe(1);
      expect(regionSummary.activeLocations[0]?.aoCount).toBe(1);

      expect(orgs.every((org) => org.activeLocations.length > 0)).toBe(true);
      expect(orgs.every((org) => org.orgType === "region")).toBe(true);
    });

    it("should count distinct AOs per location", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const nation = await getOrCreateF3NationOrg();
      const sector = await createOrg({
        orgType: "sector",
        parentId: nation.id,
      });
      const area = sector
        ? await createOrg({ orgType: "area", parentId: sector.id })
        : null;
      const region = area
        ? await createOrg({ orgType: "region", parentId: area.id })
        : null;

      if (!region) throw new Error("Failed to create region fixture");

      const aoOne = await createOrg({ orgType: "ao", parentId: region.id });
      const aoTwo = await createOrg({ orgType: "ao", parentId: region.id });

      if (!aoOne || !aoTwo) throw new Error("Failed to create AO fixtures");

      const location = await createLocation(region.id);
      if (!location) throw new Error("Failed to create location fixture");

      await createEvent({ orgId: aoOne.id, locationId: location.id });
      await createEvent({ orgId: aoTwo.id, locationId: location.id });

      const client = createTestClient();
      const result = await client.orgChart.all();
      const orgs = result.orgs.filter((org): org is NonNullable<typeof org> =>
        Boolean(org),
      );
      const regionSummary = orgs.find((org) => org.orgId === region.id);

      expect(regionSummary).toBeDefined();
      if (!regionSummary) {
        throw new Error("Expected region summary to be defined");
      }
      const locationSummary = regionSummary.activeLocations.find(
        (activeLocation) =>
          activeLocation.latitude === 35.5 &&
          activeLocation.longitude === -80.5,
      );

      expect(locationSummary).toBeDefined();
      if (!locationSummary) {
        throw new Error("Expected location summary to be defined");
      }
      expect(locationSummary.aoCount).toBe(2);
    });
  });

  describe("byId", () => {
    it("should return organization details for a valid id", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const nation = await getOrCreateF3NationOrg();
      const sector = await createOrg({
        orgType: "sector",
        parentId: nation.id,
      });

      if (!sector) {
        throw new Error("Failed to create sector for test");
      }

      const client = createTestClient();
      const result = await client.orgChart.byId({ orgId: sector.id });

      expect(result).toBeDefined();
      expect(result.id).toBe(sector.id);
      expect(result.name).toBe(sector.name);
      expect(result.orgType).toBe("sector");
      expect(result.parentId).toBe(nation.id);
      expect(result.positions).toBeDefined();
      expect(Array.isArray(result.positions)).toBe(true);
    });

    it("returns an AO's region as its parentId", async () => {
      await mockAuthWithSession(await createAdminSession());
      const nation = await getOrCreateF3NationOrg();
      const region = await createOrg({
        orgType: "region",
        parentId: nation.id,
      });
      const ao = await createOrg({ orgType: "ao", parentId: region!.id });

      const result = await createTestClient().orgChart.byId({ orgId: ao!.id });

      expect(result.orgType).toBe("ao");
      expect(result.parentId).toBe(region!.id);
    });

    it("lists the org's active holders of active positions", async () => {
      await mockAuthWithSession(await createAdminSession());
      const nation = await getOrCreateF3NationOrg();
      const region = await createOrg({
        orgType: "region",
        parentId: nation.id,
      });
      if (!region) throw new Error("Failed to create region for test");

      // Each fixture registers its cleanup as soon as it exists; cleanups
      // run in reverse, so assignments go before positions and users.
      const addUser = async (status: "active" | "inactive") => {
        const [user] = await db
          .insert(schema.users)
          .values({
            email: `test-${uniqueId()}@example.com`,
            f3Name: `Leader ${uniqueId()}`,
            status,
          })
          .returning();
        if (!user) throw new Error("Failed to create user fixture");
        onTestFinished(() => cleanup.user(user.id));
        return user;
      };
      const addPosition = async (isActive: boolean) => {
        const [position] = await db
          .insert(schema.positions)
          .values({
            name: `Test Position ${uniqueId()}`,
            orgId: region.id,
            isActive,
          })
          .returning();
        if (!position) throw new Error("Failed to create position fixture");
        onTestFinished(async () => {
          await db
            .delete(schema.positions)
            .where(eq(schema.positions.id, position.id));
        });
        return position;
      };
      const assign = async (positionId: number, userId: number) => {
        await db
          .insert(schema.positionsXOrgsXUsers)
          .values({ positionId, orgId: region.id, userId });
        onTestFinished(async () => {
          await db
            .delete(schema.positionsXOrgsXUsers)
            .where(eq(schema.positionsXOrgsXUsers.positionId, positionId));
        });
      };

      const holder = await addUser("active");
      const held = await addPosition(true);
      await assign(held.id, holder.id);
      await assign((await addPosition(false)).id, holder.id);
      await assign(
        (await addPosition(true)).id,
        (await addUser("inactive")).id,
      );

      const result = await createTestClient().orgChart.byId({
        orgId: region.id,
      });

      expect(result.positions).toEqual([
        {
          positionId: held.id,
          title: held.name,
          userId: holder.id,
          f3Name: holder.f3Name,
          avatarUrl: null,
        },
      ]);
    });

    it("should throw an error when organization is not found", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const client = createTestClient();

      await expect(
        client.orgChart.byId({ orgId: 999999999 }),
      ).rejects.toThrow();
    });

    it("rejects an id outside 1 to 2147483647 as a validation error", async () => {
      await mockAuthWithSession(null);
      const client = createTestClient();
      for (const orgId of [0, -1, 1.5, 2_147_483_648]) {
        await expect(client.orgChart.byId({ orgId })).rejects.toMatchObject({
          code: "BAD_REQUEST",
        });
      }
    });

    it("serves an active org to an anonymous caller", async () => {
      await mockAuthWithSession(null);
      const nation = await getOrCreateF3NationOrg();
      const region = await createOrg({
        orgType: "region",
        parentId: nation.id,
      });

      const result = await createTestClient().orgChart.byId({
        orgId: region!.id,
      });

      expect(result).toMatchObject({ id: region!.id, name: region!.name });
    });

    it("lists only admin and editor role holders to an anonymous caller", async () => {
      await mockAuthWithSession(null);
      const nation = await getOrCreateF3NationOrg();
      const region = await createOrg({
        orgType: "region",
        parentId: nation.id,
      });
      const [adminRole] = await db
        .select()
        .from(schema.roles)
        .where(eq(schema.roles.name, "admin"));
      let [userRole] = await db
        .select()
        .from(schema.roles)
        .where(eq(schema.roles.name, "user"));
      let insertedUserRoleId: number | undefined;
      if (!userRole) {
        [userRole] = await db
          .insert(schema.roles)
          .values({ name: "user", description: "user role" })
          .returning();
        insertedUserRoleId = userRole!.id;
      }
      const [admin, member] = await db
        .insert(schema.users)
        .values([
          { email: `test-${uniqueId()}@example.com`, f3Name: "Admin" },
          { email: `test-${uniqueId()}@example.com`, f3Name: "Member" },
        ])
        .returning();
      await db.insert(schema.rolesXUsersXOrg).values([
        { roleId: adminRole!.id, userId: admin!.id, orgId: region!.id },
        { roleId: userRole!.id, userId: member!.id, orgId: region!.id },
      ]);

      try {
        const result = await createTestClient().orgChart.byId({
          orgId: region!.id,
        });

        expect(result.roles).toEqual([
          expect.objectContaining({ title: "admin", userId: admin!.id }),
        ]);
      } finally {
        await db
          .delete(schema.rolesXUsersXOrg)
          .where(eq(schema.rolesXUsersXOrg.orgId, region!.id));
        await cleanup.user(admin!.id);
        await cleanup.user(member!.id);
        if (insertedUserRoleId)
          await db
            .delete(schema.roles)
            .where(eq(schema.roles.id, insertedUserRoleId));
      }
    });

    it("hides an inactive org, or one under an inactive parent, from every caller", async () => {
      const nation = await getOrCreateF3NationOrg();
      const region = await createOrg({
        orgType: "region",
        parentId: nation.id,
      });
      const ao = await createOrg({ orgType: "ao", parentId: region!.id });
      await db
        .update(schema.orgs)
        .set({ isActive: false })
        .where(eq(schema.orgs.id, region!.id));

      for (const session of [null, await createAdminSession()]) {
        await mockAuthWithSession(session);
        const client = createTestClient();
        for (const orgId of [region!.id, ao!.id]) {
          await expect(client.orgChart.byId({ orgId })).rejects.toMatchObject({
            code: "NOT_FOUND",
          });
        }
      }
    });
  });

  describe("leadership", () => {
    it("serves an anonymous caller", async () => {
      await mockAuthWithSession(null);
      const nation = await getOrCreateF3NationOrg();
      const region = await createOrg({
        orgType: "region",
        parentId: nation.id,
      });

      const result = await createTestClient().orgChart.leadership();

      expect(result.orgs.map((org) => org.id)).toContain(region!.id);
    });

    it("lists position and role holders at active non-AO orgs; AOs come per region", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const nation = await getOrCreateF3NationOrg();
      const region = await createOrg({
        orgType: "region",
        parentId: nation.id,
      });
      const ao = region
        ? await createOrg({ orgType: "ao", parentId: region.id })
        : null;
      const inactive = await createOrg({
        orgType: "region",
        parentId: nation.id,
      });
      // Active itself, but under the inactive region.
      const strandedAo = inactive
        ? await createOrg({ orgType: "ao", parentId: inactive.id })
        : null;
      if (!region || !ao || !inactive || !strandedAo) {
        throw new Error("Failed to create org fixtures");
      }
      await db
        .update(schema.orgs)
        .set({ isActive: false })
        .where(eq(schema.orgs.id, inactive.id));

      const [user] = await db
        .insert(schema.users)
        .values({
          email: `test-${uniqueId()}@example.com`,
          f3Name: "Table Leader",
          homeRegionId: region.id,
        })
        .returning();
      const [position] = await db
        .insert(schema.positions)
        .values({ name: `Test Position ${uniqueId()}`, isActive: true })
        .returning();
      const [role] = await db
        .select()
        .from(schema.roles)
        .where(eq(schema.roles.name, "admin"));
      if (!user || !position || !role) {
        throw new Error("Failed to create user/position/role fixtures");
      }
      await db.insert(schema.positionsXOrgsXUsers).values([
        { positionId: position.id, orgId: region.id, userId: user.id },
        { positionId: position.id, orgId: ao.id, userId: user.id },
        { positionId: position.id, orgId: inactive.id, userId: user.id },
      ]);
      await db
        .insert(schema.rolesXUsersXOrg)
        .values({ roleId: role.id, orgId: region.id, userId: user.id });

      try {
        const client = createTestClient();
        const result = await client.orgChart.leadership();
        const mine = result.leaders.filter((l) => l.userId === user.id);

        expect(mine).toEqual(
          expect.arrayContaining([
            {
              orgId: region.id,
              kind: "position",
              id: position.id,
              title: position.name,
              userId: user.id,
              f3Name: "Table Leader",
              avatarUrl: null,
              homeRegionName: region.name,
            },
            {
              orgId: region.id,
              kind: "role",
              id: role.id,
              title: "admin",
              userId: user.id,
              f3Name: "Table Leader",
              avatarUrl: null,
              homeRegionName: region.name,
            },
          ]),
        );
        // Not the inactive region's position, nor the AO's.
        expect(mine).toHaveLength(2);
        expect(result.orgs.some((o) => o.id === ao.id)).toBe(false);

        const aos = await client.orgChart.leadershipAos({
          regionIds: [region.id],
        });
        expect(aos.orgs).toEqual([
          {
            id: ao.id,
            name: ao.name,
            orgType: "ao",
            parentId: region.id,
          },
        ]);
        expect(aos.leaders.filter((l) => l.userId === user.id)).toEqual([
          {
            orgId: ao.id,
            kind: "position",
            id: position.id,
            title: position.name,
            userId: user.id,
            f3Name: "Table Leader",
            avatarUrl: null,
            homeRegionName: region.name,
          },
        ]);
        // An inactive region's AOs aren't listed, even active ones, alone or
        // next to an active region.
        expect(
          await client.orgChart.leadershipAos({ regionIds: [inactive.id] }),
        ).toEqual({ orgs: [], positions: [], leaders: [] });
        const both = await client.orgChart.leadershipAos({
          regionIds: [region.id, inactive.id],
        });
        expect(both.orgs.map((o) => o.id)).toEqual([ao.id]);
      } finally {
        await db
          .delete(schema.positionsXOrgsXUsers)
          .where(eq(schema.positionsXOrgsXUsers.positionId, position.id));
        await db
          .delete(schema.rolesXUsersXOrg)
          .where(eq(schema.rolesXUsersXOrg.userId, user.id));
        await db
          .delete(schema.positions)
          .where(eq(schema.positions.id, position.id));
        await cleanup.user(user.id);
      }
    });

    it("lists every active position an active org can hold, AO-level ones per region", async () => {
      await mockAuthWithSession(null);
      const nation = await getOrCreateF3NationOrg();
      const region = await createOrg({
        orgType: "region",
        parentId: nation.id,
      });
      const closed = await createOrg({
        orgType: "region",
        parentId: nation.id,
      });
      if (!region || !closed) throw new Error("Failed to create org fixtures");
      await db
        .update(schema.orgs)
        .set({ isActive: false })
        .where(eq(schema.orgs.id, closed.id));
      const tag = uniqueId();
      const created = await db
        .insert(schema.positions)
        .values([
          { name: `Shared ${tag}`, orgType: "region", isActive: true },
          {
            name: `Own ${tag}`,
            orgType: "region",
            orgId: region.id,
            isActive: true,
          },
          {
            name: `Closed org ${tag}`,
            orgType: "region",
            orgId: closed.id,
            isActive: true,
          },
          { name: `Retired ${tag}`, orgType: "region", isActive: false },
          { name: `AO shared ${tag}`, orgType: "ao", isActive: true },
          {
            name: `AO own ${tag}`,
            orgType: "ao",
            orgId: region.id,
            isActive: true,
          },
          {
            name: `AO other ${tag}`,
            orgType: "ao",
            orgId: closed.id,
            isActive: true,
          },
        ])
        .returning();
      try {
        const ao = await createOrg({ orgType: "ao", parentId: region.id });
        const closedAo = await createOrg({
          orgType: "ao",
          parentId: closed.id,
        });
        // Inactive itself, under the active region.
        const sleepyAo = await createOrg({
          orgType: "ao",
          parentId: region.id,
        });
        if (!ao || !closedAo || !sleepyAo) {
          throw new Error("Failed to create AO fixtures");
        }
        await db
          .update(schema.orgs)
          .set({ isActive: false })
          .where(eq(schema.orgs.id, sleepyAo.id));
        created.push(
          ...(await db
            .insert(schema.positions)
            .values([
              // 7, 8: any level, owned by an AO (or by the closed region's AO).
              { name: `AO any-level ${tag}`, orgId: ao.id, isActive: true },
              {
                name: `Closed AO any-level ${tag}`,
                orgId: closedAo.id,
                isActive: true,
              },
              // 9: a retired AO-level position.
              { name: `AO retired ${tag}`, orgType: "ao", isActive: false },
              // 10: AO-level, owned by the AO itself.
              {
                name: `AO self-owned ${tag}`,
                orgType: "ao",
                orgId: ao.id,
                isActive: true,
              },
              // 11, 12: any level, shared or owned by the region: /leadership's.
              { name: `Any ${tag}`, isActive: true },
              { name: `Region any ${tag}`, orgId: region.id, isActive: true },
            ])
            .returning()),
        );

        // AO-level positions come with the AOs, per region.
        const aos = await createTestClient().orgChart.leadershipAos({
          regionIds: [region.id],
        });
        expect(aos.positions.filter((p) => p.name.endsWith(tag))).toEqual(
          expect.arrayContaining([
            {
              id: created[4]!.id,
              name: `AO shared ${tag}`,
              orgType: "ao",
              orgId: null,
            },
            {
              id: created[5]!.id,
              name: `AO own ${tag}`,
              orgType: "ao",
              orgId: region.id,
            },
            {
              id: created[7]!.id,
              name: `AO any-level ${tag}`,
              orgType: null,
              orgId: ao.id,
            },
            {
              id: created[10]!.id,
              name: `AO self-owned ${tag}`,
              orgType: "ao",
              orgId: ao.id,
            },
          ]),
        );
        // Not the retired one, nor /leadership's no-level ones.
        expect(aos.positions.filter((p) => p.name.endsWith(tag))).toHaveLength(
          4,
        );
        // Not the inactive AO.
        expect(aos.orgs.map((o) => o.id)).toEqual([ao.id]);

        // An inactive region named next to an active one adds nothing: not
        // even the AO-level positions it owns.
        const withClosed = await createTestClient().orgChart.leadershipAos({
          regionIds: [region.id, closed.id],
        });
        expect(
          withClosed.positions.filter((p) => p.name.endsWith(tag)),
        ).toEqual(aos.positions.filter((p) => p.name.endsWith(tag)));
        expect(withClosed.orgs.map((o) => o.id)).toEqual([ao.id]);
        expect(
          withClosed.positions.some(
            (p) => p.id === created[6]!.id || p.id === created[8]!.id,
          ),
        ).toBe(false);

        const result = await createTestClient().orgChart.leadership();
        const mine = result.positions.filter((p) => p.name.endsWith(tag));
        expect(mine).toEqual(
          expect.arrayContaining([
            {
              id: created[0]!.id,
              name: `Shared ${tag}`,
              orgType: "region",
              orgId: null,
            },
            {
              id: created[1]!.id,
              name: `Own ${tag}`,
              orgType: "region",
              orgId: region.id,
            },
            {
              id: created[11]!.id,
              name: `Any ${tag}`,
              orgType: null,
              orgId: null,
            },
            {
              id: created[12]!.id,
              name: `Region any ${tag}`,
              orgType: null,
              orgId: region.id,
            },
          ]),
        );
        expect(mine).toHaveLength(4);
      } finally {
        await db.delete(schema.positions).where(
          inArray(
            schema.positions.id,
            created.map((p) => p.id),
          ),
        );
      }
    });

    it("lists active orgs without locations and drops inactive chains, positions and users", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const nation = await getOrCreateF3NationOrg();
      const region = await createOrg({
        orgType: "region",
        parentId: nation.id,
      });
      const ao = region
        ? await createOrg({ orgType: "ao", parentId: region.id })
        : null;
      const inactive = await createOrg({
        orgType: "region",
        parentId: nation.id,
      });
      const deadSector = await createOrg({
        orgType: "sector",
        parentId: nation.id,
      });
      const underDead = deadSector
        ? await createOrg({ orgType: "region", parentId: deadSector.id })
        : null;
      if (!region || !ao || !inactive || !deadSector || !underDead) {
        throw new Error("Failed to create org fixtures");
      }
      await db
        .update(schema.orgs)
        .set({ isActive: false })
        .where(inArray(schema.orgs.id, [inactive.id, deadSector.id]));

      const [leader] = await db
        .insert(schema.users)
        .values({
          email: `test-${uniqueId()}@example.com`,
          f3Name: "Away Leader",
          homeRegionId: inactive.id,
        })
        .returning();
      // Active region, but under the inactive sector: not a home region.
      const [orphanHome] = await db
        .insert(schema.users)
        .values({
          email: `test-${uniqueId()}@example.com`,
          f3Name: "Orphan Home",
          homeRegionId: underDead.id,
        })
        .returning();
      const [userRole] = await db
        .insert(schema.roles)
        .values({ name: "user", description: "Test user role" })
        .returning();
      const [gone] = await db
        .insert(schema.users)
        .values({
          email: `test-${uniqueId()}@example.com`,
          f3Name: "Gone Leader",
          status: "inactive",
        })
        .returning();
      const [position] = await db
        .insert(schema.positions)
        .values({ name: `Test Position ${uniqueId()}`, isActive: true })
        .returning();
      const [retired] = await db
        .insert(schema.positions)
        .values({ name: `Retired Position ${uniqueId()}`, isActive: false })
        .returning();
      const [role] = await db
        .select()
        .from(schema.roles)
        .where(eq(schema.roles.name, "admin"));
      if (
        !leader ||
        !orphanHome ||
        !userRole ||
        !gone ||
        !position ||
        !retired ||
        !role
      ) {
        throw new Error("Failed to create user/position/role fixtures");
      }
      await db.insert(schema.positionsXOrgsXUsers).values([
        { positionId: position.id, orgId: region.id, userId: leader.id },
        { positionId: retired.id, orgId: region.id, userId: leader.id },
        { positionId: position.id, orgId: underDead.id, userId: leader.id },
        { positionId: position.id, orgId: region.id, userId: gone.id },
        { positionId: position.id, orgId: region.id, userId: orphanHome.id },
      ]);
      await db.insert(schema.rolesXUsersXOrg).values([
        { roleId: role.id, orgId: region.id, userId: gone.id },
        // Not a contact role: never listed.
        { roleId: userRole.id, orgId: region.id, userId: leader.id },
      ]);

      try {
        const client = createTestClient();
        const result = await client.orgChart.leadership();

        // The region has no locations but is still listed (unlike the chart).
        expect(result.orgs).toContainEqual({
          id: region.id,
          name: region.name,
          orgType: "region",
          parentId: nation.id,
        });
        const orgIds = new Set(result.orgs.map((o) => o.id));
        expect(orgIds.has(nation.id)).toBe(true);
        expect(orgIds.has(ao.id)).toBe(false);
        expect(orgIds.has(inactive.id)).toBe(false);
        expect(orgIds.has(deadSector.id)).toBe(false);
        expect(orgIds.has(underDead.id)).toBe(false);

        // Inactive users, inactive positions and orgs under an inactive
        // ancestor are dropped; an inactive home region is blanked.
        expect(result.leaders.filter((l) => l.userId === gone.id)).toEqual([]);
        expect(
          result.leaders.find((l) => l.userId === orphanHome.id)
            ?.homeRegionName,
        ).toBeNull();
        expect(
          result.leaders.some(
            (l) => l.kind === "position" && l.id === retired.id,
          ),
        ).toBe(false);
        expect(result.leaders.filter((l) => l.userId === leader.id)).toEqual([
          {
            orgId: region.id,
            kind: "position",
            id: position.id,
            title: position.name,
            userId: leader.id,
            f3Name: "Away Leader",
            avatarUrl: null,
            homeRegionName: null,
          },
        ]);
      } finally {
        await db
          .delete(schema.positionsXOrgsXUsers)
          .where(
            inArray(schema.positionsXOrgsXUsers.positionId, [
              position.id,
              retired.id,
            ]),
          );
        await db
          .delete(schema.rolesXUsersXOrg)
          .where(inArray(schema.rolesXUsersXOrg.userId, [gone.id, leader.id]));
        await db.delete(schema.roles).where(eq(schema.roles.id, userRole.id));
        await db
          .delete(schema.positions)
          .where(inArray(schema.positions.id, [position.id, retired.id]));
        await cleanup.user(leader.id);
        await cleanup.user(gone.id);
        await cleanup.user(orphanHome.id);
      }
    });
  });

  describe("leadershipAos", () => {
    it("needs between 1 and 1000 region ids, each a valid id", async () => {
      await mockAuthWithSession(null);
      const client = createTestClient();
      // Ids no org has, to pad a request to its size.
      const unused = (n: number) =>
        Array.from({ length: n }, (_, i) => 2_000_000_000 + i);
      for (const regionIds of [[], unused(1001), [0], [2_147_483_648]]) {
        await expect(
          client.orgChart.leadershipAos({ regionIds }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      }

      const nation = await getOrCreateF3NationOrg();
      const region = await createOrg({
        orgType: "region",
        parentId: nation.id,
      });
      const ao = region
        ? await createOrg({ orgType: "ao", parentId: region.id })
        : null;
      if (!region || !ao) throw new Error("Failed to create org fixtures");
      const result = await client.orgChart.leadershipAos({
        regionIds: [region.id, ...unused(999)],
      });
      expect(result.orgs.map((o) => o.id)).toEqual([ao.id]);
    });
  });

  describe("aos", () => {
    it("returns matching active AOs with their region and busiest location", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const nation = await getOrCreateF3NationOrg();
      const sector = await createOrg({
        orgType: "sector",
        parentId: nation.id,
      });
      const area = sector
        ? await createOrg({ orgType: "area", parentId: sector.id })
        : null;
      const region = area
        ? await createOrg({ orgType: "region", parentId: area.id })
        : null;
      const ao = region
        ? await createOrg({ orgType: "ao", parentId: region.id })
        : null;
      if (!region || !ao) {
        return;
      }

      const location = await createLocation(region.id);
      if (!location) {
        return;
      }
      await createEvent({ orgId: ao.id, locationId: location.id });

      const client = createTestClient();
      // ao.name is unique (contains a uniqueId), so it matches only this AO.
      const result = await client.orgChart.aos({ searchTerm: ao.name });

      const hit = result.aos.find((a) => a.id === ao.id);
      expect(hit).toBeDefined();
      if (!hit) {
        throw new Error("Expected the AO in search results");
      }
      expect(hit.regionId).toBe(region.id);
      expect(hit.locationId).toBe(location.id);
      expect(hit.eventCount).toBe(1);
    });

    it("prefers the busiest location when an AO has events at multiple locations", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const nation = await getOrCreateF3NationOrg();
      const sector = await createOrg({
        orgType: "sector",
        parentId: nation.id,
      });
      const area = sector
        ? await createOrg({ orgType: "area", parentId: sector.id })
        : null;
      const region = area
        ? await createOrg({ orgType: "region", parentId: area.id })
        : null;
      const ao = region
        ? await createOrg({ orgType: "ao", parentId: region.id })
        : null;
      if (!region || !ao) {
        return;
      }

      const quietLocation = await createLocation(region.id);
      const busyLocation = await createLocation(region.id);
      if (!quietLocation || !busyLocation) {
        return;
      }

      await createEvent({ orgId: ao.id, locationId: quietLocation.id });
      await createEvent({ orgId: ao.id, locationId: busyLocation.id });
      await createEvent({ orgId: ao.id, locationId: busyLocation.id });

      const client = createTestClient();
      const result = await client.orgChart.aos({ searchTerm: ao.name });

      const hit = result.aos.find((a) => a.id === ao.id);
      expect(hit).toBeDefined();
      expect(hit?.locationId).toBe(busyLocation.id);
      expect(hit?.eventCount).toBe(2);
    });

    it("excludes AOs with no active events and rejects short queries", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const nation = await getOrCreateF3NationOrg();
      const sector = await createOrg({
        orgType: "sector",
        parentId: nation.id,
      });
      const area = sector
        ? await createOrg({ orgType: "area", parentId: sector.id })
        : null;
      const region = area
        ? await createOrg({ orgType: "region", parentId: area.id })
        : null;
      const ao = region
        ? await createOrg({ orgType: "ao", parentId: region.id })
        : null;
      if (!ao) {
        return;
      }

      const client = createTestClient();
      // No events created for this AO → it must not appear.
      const result = await client.orgChart.aos({ searchTerm: ao.name });
      expect(result.aos.find((a) => a.id === ao.id)).toBeUndefined();

      await expect(client.orgChart.aos({ searchTerm: "a" })).rejects.toThrow();
    });
  });

  describe("byLocation", () => {
    it("throws when the location is missing or inactive", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const client = createTestClient();
      await expect(
        client.orgChart.byLocation({ locationId: 999999999 }),
      ).rejects.toThrow();
    });

    it("returns an empty aos array for a location whose only public event is not an AO's", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const nation = await getOrCreateF3NationOrg();
      const region = await createOrg({
        orgType: "region",
        parentId: nation.id,
      });
      if (!region) {
        return;
      }
      const location = await createLocation(region.id);
      if (!location) {
        return;
      }
      await createEvent({ orgId: region.id, locationId: location.id });

      const client = createTestClient();
      const result = await client.orgChart.byLocation({
        locationId: location.id,
      });

      expect(result.locationId).toBe(location.id);
      expect(result.aos).toEqual([]);
    });

    it("groups leadership positions by org for AOs at the location", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const nation = await getOrCreateF3NationOrg();
      const region = await createOrg({
        orgType: "region",
        parentId: nation.id,
      });
      const ao = region
        ? await createOrg({ orgType: "ao", parentId: region.id })
        : null;
      if (!region || !ao) {
        return;
      }
      const location = await createLocation(region.id);
      if (!location) {
        return;
      }
      await createEvent({ orgId: ao.id, locationId: location.id });

      const [user] = await db
        .insert(schema.users)
        .values({
          email: `test-${uniqueId()}@example.com`,
          f3Name: "Test Leader",
        })
        .returning();
      const [position] = await db
        .insert(schema.positions)
        .values({
          name: `Test Position ${uniqueId()}`,
          orgId: ao.id,
          isActive: true,
        })
        .returning();
      if (!user || !position) {
        throw new Error("Failed to create user/position fixtures");
      }
      await db.insert(schema.positionsXOrgsXUsers).values({
        positionId: position.id,
        orgId: ao.id,
        userId: user.id,
      });

      try {
        const client = createTestClient();
        const result = await client.orgChart.byLocation({
          locationId: location.id,
        });

        const hit = result.aos.find((a) => a.id === ao.id);
        expect(hit).toBeDefined();
        expect(hit?.positions).toHaveLength(1);
        expect(hit?.positions[0]?.userId).toBe(user.id);
        expect(hit?.positions[0]?.title).toBe(position.name);
      } finally {
        await db
          .delete(schema.positionsXOrgsXUsers)
          .where(eq(schema.positionsXOrgsXUsers.positionId, position.id));
        await db
          .delete(schema.positions)
          .where(eq(schema.positions.id, position.id));
        await cleanup.user(user.id);
      }
    });
  });
});
