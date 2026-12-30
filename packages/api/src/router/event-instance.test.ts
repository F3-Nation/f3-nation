/**
 * Tests for Event Instance Router endpoints
 *
 * These tests require:
 * - TEST_DATABASE_URL environment variable to be set
 * - Test database to be seeded with test data
 */

import type * as apiLogger from "../logger";
import { vi } from "vitest";

// Use vi.hoisted to ensure mockLimit is available when vi.mock runs (mocks are hoisted)
const mockLimit = vi.hoisted(() => vi.fn());

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: mockLimit };
  }),
}));

vi.mock("../logger", async (importOriginal) => ({
  ...(await importOriginal<typeof apiLogger>()),
  logWarn: vi.fn(),
}));

import { eq, inArray, schema, sql } from "@acme/db";
import type { AttendanceType, SeriesException } from "@acme/shared/app/enums";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { logWarn } from "../logger";
import {
  cleanup,
  createAdminSession,
  createEditorSession,
  createTestClient,
  db,
  getOrCreateF3NationOrg,
  mockAuthWithSession,
  uniqueId,
} from "../__tests__/test-utils";

describe("Event Instance Router", () => {
  // Track created resources for cleanup
  const createdEventInstanceIds: number[] = [];
  const createdEventIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdEventTypeIds: number[] = [];
  const createdEventTagIds: number[] = [];
  const createdLocationIds: number[] = [];
  const createdSlackSpaceIds: number[] = [];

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
    // Clean up in reverse order respecting FK constraints
    for (const eventInstanceId of createdEventInstanceIds.reverse()) {
      try {
        // First delete join table records
        await db
          .delete(schema.eventInstancesXEventTypes)
          .where(
            eq(
              schema.eventInstancesXEventTypes.eventInstanceId,
              eventInstanceId,
            ),
          );
        await db
          .delete(schema.eventTagsXEventInstances)
          .where(
            eq(
              schema.eventTagsXEventInstances.eventInstanceId,
              eventInstanceId,
            ),
          );
        await db
          .delete(schema.attendance)
          .where(eq(schema.attendance.eventInstanceId, eventInstanceId));
        // Then delete the event instance
        await db
          .delete(schema.eventInstances)
          .where(eq(schema.eventInstances.id, eventInstanceId));
      } catch {
        // Ignore errors during cleanup
      }
    }
    // After the instances above (which reference events via seriesId) and
    // before the orgs below (which events reference via orgId).
    for (const eventId of [...createdEventIds].reverse()) {
      try {
        await cleanup.event(eventId);
      } catch {
        // Ignore errors during cleanup
      }
    }
    for (const eventTypeId of createdEventTypeIds.reverse()) {
      try {
        await cleanup.eventType(eventTypeId);
      } catch {
        // Ignore errors during cleanup
      }
    }
    for (const eventTagId of createdEventTagIds.reverse()) {
      try {
        await db
          .delete(schema.eventTagsXEventInstances)
          .where(eq(schema.eventTagsXEventInstances.eventTagId, eventTagId));
        await db
          .delete(schema.eventTags)
          .where(eq(schema.eventTags.id, eventTagId));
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
        await db
          .delete(schema.orgsXSlackSpaces)
          .where(eq(schema.orgsXSlackSpaces.orgId, orgId));
        await cleanup.org(orgId);
      } catch {
        // Ignore errors during cleanup
      }
    }
    for (const slackSpaceId of createdSlackSpaceIds.reverse()) {
      try {
        await db
          .delete(schema.orgsXSlackSpaces)
          .where(eq(schema.orgsXSlackSpaces.slackSpaceId, slackSpaceId));
        await db
          .delete(schema.slackSpaces)
          .where(eq(schema.slackSpaces.id, slackSpaceId));
      } catch {
        // Ignore errors during cleanup
      }
    }
  }, 30000); // 30 second timeout for cleanup

  // Helper to create a test region
  const createTestRegion = async (options?: { isActive?: boolean }) => {
    const nationOrg = await getOrCreateF3NationOrg();
    const [region] = await db
      .insert(schema.orgs)
      .values({
        name: `Test Region ${uniqueId()}`,
        orgType: "region",
        parentId: nationOrg.id,
        isActive: options?.isActive ?? true,
      })
      .returning();

    if (region) {
      createdOrgIds.push(region.id);
    }
    return region;
  };

  const createTestNonRegionOrg = async () => {
    const nationOrg = await getOrCreateF3NationOrg();
    const [org] = await db
      .insert(schema.orgs)
      .values({
        name: `Test Other Org ${uniqueId()}`,
        orgType: "sector",
        parentId: nationOrg.id,
        isActive: true,
      })
      .returning();

    if (org) {
      createdOrgIds.push(org.id);
    }
    return org;
  };

  // Helper to create a test AO under a region
  const createTestAO = async (
    regionId: number,
    meta?: Record<string, unknown>,
    name?: string,
  ) => {
    const [ao] = await db
      .insert(schema.orgs)
      .values({
        name: name ?? `Test AO ${uniqueId()}`,
        orgType: "ao",
        parentId: regionId,
        isActive: true,
        meta,
      })
      .returning();

    if (ao) {
      createdOrgIds.push(ao.id);
    }
    return ao;
  };

  const createTestLocation = async (
    orgId: number,
    options?: {
      name?: string;
      addressStreet?: string;
      addressCity?: string;
      addressState?: string;
    },
  ) => {
    const [location] = await db
      .insert(schema.locations)
      .values({
        name: options?.name ?? `Test Location ${uniqueId()}`,
        orgId,
        isActive: true,
        addressStreet: options?.addressStreet ?? null,
        addressCity: options?.addressCity ?? null,
        addressState: options?.addressState ?? null,
      })
      .returning();

    if (location) {
      createdLocationIds.push(location.id);
    }
    return location;
  };

  // Helper to create a test event instance
  const createTestEventInstance = async (
    orgId: number,
    options?: {
      name?: string;
      locationId?: number;
      startDate?: string;
      endDate?: string;
      highlight?: boolean;
      seriesException?: SeriesException;
      startTime?: string | null;
      endTime?: string | null;
      meta?: Record<string, unknown>;
      isActive?: boolean;
      isPrivate?: boolean;
    },
  ) => {
    const [eventInstance] = await db
      .insert(schema.eventInstances)
      .values({
        name: options?.name ?? `Test Event ${uniqueId()}`,
        orgId,
        locationId: options?.locationId ?? null,
        startDate:
          options?.startDate ?? new Date().toISOString().split("T")[0]!,
        endDate: options?.endDate ?? null,
        isActive: options?.isActive ?? true,
        isPrivate: options?.isPrivate ?? false,
        highlight: options?.highlight ?? false,
        seriesException: options?.seriesException ?? null,
        startTime: options?.startTime ?? null,
        endTime: options?.endTime ?? null,
        meta: options?.meta,
      })
      .returning();

    if (eventInstance) {
      createdEventInstanceIds.push(eventInstance.id);
    }
    return eventInstance;
  };

  // Helper to create a series (parent event) that instances can link to via
  // seriesId.
  const createTestSeriesEvent = async (
    orgId: number,
    options?: { name?: string; locationId?: number | null },
  ) => {
    const [event] = await db
      .insert(schema.events)
      .values({
        name: options?.name ?? `Test Series ${uniqueId()}`,
        orgId,
        locationId: options?.locationId ?? null,
        isActive: true,
        highlight: false,
        startDate: new Date().toISOString().split("T")[0]!,
      })
      .returning();

    if (event) {
      createdEventIds.push(event.id);
    }
    return event;
  };

  const createTestEventType = async () => {
    const [eventType] = await db
      .insert(schema.eventTypes)
      .values({
        name: `Test Event Type ${uniqueId()}`,
        eventCategory: "first_f",
        isActive: true,
      })
      .returning();

    if (eventType) {
      createdEventTypeIds.push(eventType.id);
    }
    return eventType;
  };

  const createTestEventTag = async () => {
    const [eventTag] = await db
      .insert(schema.eventTags)
      .values({
        name: `Test Event Tag ${uniqueId()}`,
        color: "#FF0000",
        isActive: true,
      })
      .returning();

    if (eventTag) {
      createdEventTagIds.push(eventTag.id);
    }
    return eventTag;
  };

  const linkSlackSettingsToRegion = async (
    regionId: number,
    settings: Record<string, unknown>,
  ) => {
    const [slackSpace] = await db
      .insert(schema.slackSpaces)
      .values({
        teamId: `T${uniqueId()}`,
        workspaceName: `Workspace ${uniqueId()}`,
        settings,
      })
      .returning();

    if (!slackSpace) return null;

    createdSlackSpaceIds.push(slackSpace.id);
    await db.insert(schema.orgsXSlackSpaces).values({
      orgId: regionId,
      slackSpaceId: slackSpace.id,
    });

    return slackSpace;
  };

  const getSlackChannels = (result: unknown) =>
    (result as { slackChannels?: unknown } | null)?.slackChannels;

  describe("all", () => {
    it("should return a list of event instances", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const client = createTestClient();
      const result = await client.eventInstance.all({
        pageIndex: 0,
        pageSize: 10,
      });

      expect(result).toHaveProperty("eventInstances");
      expect(result).toHaveProperty("totalCount");
      expect(Array.isArray(result.eventInstances)).toBe(true);
    });

    describe("status filter", () => {
      const seedActiveAndInactive = async () => {
        const region = await createTestRegion();
        if (!region) throw new Error("Failed to create region");

        const ao = await createTestAO(region.id);
        if (!ao) throw new Error("Failed to create AO");

        const active = await createTestEventInstance(ao.id, {
          isActive: true,
        });
        const inactive = await createTestEventInstance(ao.id, {
          isActive: false,
        });
        if (!active || !inactive)
          throw new Error("Failed to create active or inactive event instance");

        return { ao, active, inactive };
      };

      it("should default to active only when statuses is omitted", async () => {
        const session = await createAdminSession();
        await mockAuthWithSession(session);

        const seeded = await seedActiveAndInactive();

        const client = createTestClient();
        const result = await client.eventInstance.all({
          aoOrgId: seeded.ao.id,
          pageIndex: 0,
          pageSize: 10,
        });

        const ids = result.eventInstances.map((e) => e.id);
        expect(ids).toContain(seeded.active.id);
        expect(ids).not.toContain(seeded.inactive.id);
      });

      it("should return both statuses when statuses is empty", async () => {
        const session = await createAdminSession();
        await mockAuthWithSession(session);

        const seeded = await seedActiveAndInactive();

        const client = createTestClient();
        const result = await client.eventInstance.all({
          statuses: [],
          aoOrgId: seeded.ao.id,
          pageIndex: 0,
          pageSize: 10,
        });

        const ids = result.eventInstances.map((e) => e.id);
        expect(ids).toContain(seeded.active.id);
        expect(ids).toContain(seeded.inactive.id);
      });

      it("should prefer the location name over the address", async () => {
        const session = await createAdminSession();
        await mockAuthWithSession(session);

        const region = await createTestRegion();
        if (!region) throw new Error("Failed to create region");

        const ao = await createTestAO(region.id);
        if (!ao) throw new Error("Failed to create AO");

        const location = await createTestLocation(region.id, {
          name: "The Ballfield",
          addressStreet: "123 Main St",
          addressCity: "Charlotte",
          addressState: "NC",
        });
        if (!location) throw new Error("Failed to create location");

        const instance = await createTestEventInstance(ao.id, {
          locationId: location.id,
        });
        if (!instance) throw new Error("Failed to create event instance");

        const client = createTestClient();
        const result = await client.eventInstance.all({
          aoOrgId: ao.id,
          pageIndex: 0,
          pageSize: 10,
        });

        const found = result.eventInstances.find((e) => e.id === instance.id);
        expect(found?.location).toBe("The Ballfield");
      });

      it("should fall back to the formatted address when the name is blank", async () => {
        const session = await createAdminSession();
        await mockAuthWithSession(session);

        const region = await createTestRegion();
        if (!region) throw new Error("Failed to create region");

        const ao = await createTestAO(region.id);
        if (!ao) throw new Error("Failed to create AO");

        // `name` is NOT NULL, so "no name" is the empty string, not null.
        const location = await createTestLocation(region.id, {
          name: "",
          addressStreet: "123 Main St",
          addressCity: "Charlotte",
          addressState: "NC",
        });
        if (!location) throw new Error("Failed to create location");

        const instance = await createTestEventInstance(ao.id, {
          locationId: location.id,
        });
        if (!instance) throw new Error("Failed to create event instance");

        const client = createTestClient();
        const result = await client.eventInstance.all({
          aoOrgId: ao.id,
          pageIndex: 0,
          pageSize: 10,
        });

        const found = result.eventInstances.find((e) => e.id === instance.id);
        expect(found?.location).toBe("123 Main St, Charlotte, NC");
      });

      it("should return a null location for an instance without one", async () => {
        const session = await createAdminSession();
        await mockAuthWithSession(session);

        const region = await createTestRegion();
        if (!region) throw new Error("Failed to create region");

        const ao = await createTestAO(region.id);
        if (!ao) throw new Error("Failed to create AO");

        const instance = await createTestEventInstance(ao.id);
        if (!instance) throw new Error("Failed to create event instance");

        const client = createTestClient();
        const result = await client.eventInstance.all({
          aoOrgId: ao.id,
          pageIndex: 0,
          pageSize: 10,
        });

        // The left join must not drop locationless rows.
        const found = result.eventInstances.find((e) => e.id === instance.id);
        expect(found).toBeDefined();
        expect(found?.location).toBeNull();
      });

      it("should return only inactive instances when asked", async () => {
        const session = await createAdminSession();
        await mockAuthWithSession(session);

        const seeded = await seedActiveAndInactive();

        const client = createTestClient();
        const result = await client.eventInstance.all({
          statuses: ["inactive"],
          aoOrgId: seeded.ao.id,
          pageIndex: 0,
          pageSize: 10,
        });

        const ids = result.eventInstances.map((e) => e.id);
        expect(ids).toContain(seeded.inactive.id);
        expect(ids).not.toContain(seeded.active.id);
      });
    });

    it("should paginate results correctly", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const client = createTestClient();
      const page1 = await client.eventInstance.all({
        pageIndex: 0,
        pageSize: 2,
      });

      const page2 = await client.eventInstance.all({
        pageIndex: 1,
        pageSize: 2,
      });

      expect(page1.eventInstances.length).toBeLessThanOrEqual(2);
      expect(page2.eventInstances.length).toBeLessThanOrEqual(2);

      // Results should be different if there are more than 2 instances
      if (
        page1.totalCount > 2 &&
        page1.eventInstances.length > 0 &&
        page2.eventInstances.length > 0
      ) {
        expect(page1.eventInstances[0]?.id).not.toBe(
          page2.eventInstances[0]?.id,
        );
      }
    });

    it("should search by name", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const uniqueName = `SearchableEvent ${uniqueId()}`;
      await createTestEventInstance(ao.id, { name: uniqueName });

      const client = createTestClient();
      const result = await client.eventInstance.all({
        searchTerm: "SearchableEvent",
        pageIndex: 0,
        pageSize: 10,
      });

      // Results should include our created event instance
      const found = result.eventInstances.some((e) =>
        e.name.includes("SearchableEvent"),
      );
      expect(found).toBe(true);
    });

    it("should filter by AO org", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.all({
        aoOrgId: ao.id,
        pageIndex: 0,
        pageSize: 10,
      });

      expect(result.eventInstances.length).toBeGreaterThanOrEqual(1);
      expect(result.eventInstances.some((e) => e.id === eventInstance.id)).toBe(
        true,
      );
    });

    it("should filter by region org", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.all({
        regionOrgId: region.id,
        pageIndex: 0,
        pageSize: 10,
      });

      // Should include event instances from AOs in this region
      expect(result.eventInstances.some((e) => e.id === eventInstance.id)).toBe(
        true,
      );
    });

    it("should filter by start date", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const futureDate = new Date();
      futureDate.setDate(futureDate.getDate() + 30);
      const futureDateStr = futureDate.toISOString().split("T")[0]!;

      const eventInstance = await createTestEventInstance(ao.id, {
        startDate: futureDateStr,
      });
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.all({
        startDate: futureDateStr,
        pageIndex: 0,
        pageSize: 10,
      });

      expect(result.eventInstances.some((e) => e.id === eventInstance.id)).toBe(
        true,
      );
    });

    it("should bound the start date on both ends, inclusively", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const dayAfter = (days: number) => {
        const date = new Date();
        date.setDate(date.getDate() + days);
        return date.toISOString().split("T")[0]!;
      };

      const before = dayAfter(10);
      const windowStart = dayAfter(20);
      const windowEnd = dayAfter(30);
      const after = dayAfter(40);

      const [tooEarly, onLowerBound, onUpperBound, tooLate] = await Promise.all(
        [before, windowStart, windowEnd, after].map((startDate) =>
          createTestEventInstance(ao.id, { startDate }),
        ),
      );
      if (!tooEarly || !onLowerBound || !onUpperBound || !tooLate)
        throw new Error("Failed to create bounded event instances");

      const client = createTestClient();
      const result = await client.eventInstance.all({
        aoOrgId: ao.id,
        startDate: windowStart,
        startDateTo: windowEnd,
        pageIndex: 0,
        pageSize: 50,
      });

      const ids = result.eventInstances.map((e) => e.id);
      // Both bounds are inclusive, so the instances sitting exactly on them stay.
      expect(ids).toContain(onLowerBound.id);
      expect(ids).toContain(onUpperBound.id);
      expect(ids).not.toContain(tooEarly.id);
      expect(ids).not.toContain(tooLate.id);
    });

    it("should accept an upper bound on its own", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const soon = new Date();
      soon.setDate(soon.getDate() + 5);
      const soonStr = soon.toISOString().split("T")[0]!;

      const later = new Date();
      later.setDate(later.getDate() + 60);
      const laterStr = later.toISOString().split("T")[0]!;

      const included = await createTestEventInstance(ao.id, {
        startDate: soonStr,
      });
      const excluded = await createTestEventInstance(ao.id, {
        startDate: laterStr,
      });
      if (!included || !excluded)
        throw new Error("Failed to create event instances");

      const client = createTestClient();
      const result = await client.eventInstance.all({
        aoOrgId: ao.id,
        startDateTo: soonStr,
        pageIndex: 0,
        pageSize: 50,
      });

      const ids = result.eventInstances.map((e) => e.id);
      expect(ids).toContain(included.id);
      expect(ids).not.toContain(excluded.id);
    });

    it("should filter standalone instances only", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      // Create a standalone event instance (no seriesId)
      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.all({
        onlyStandalone: true,
        aoOrgId: ao.id,
        pageIndex: 0,
        pageSize: 10,
      });

      // All returned instances should have no seriesId
      expect(result.eventInstances.every((e) => e.seriesId === null)).toBe(
        true,
      );
    });

    it("should return seriesException in list", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const eventInstance = await createTestEventInstance(ao.id, {
        seriesException: "closed",
      });
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.all({
        aoOrgId: ao.id,
        pageIndex: 0,
        pageSize: 10,
      });

      const found = result.eventInstances.find(
        (e) => e.id === eventInstance.id,
      );
      expect(found).toBeDefined();
      expect(found?.seriesException).toBe("closed");
    });
  });

  describe("byId", () => {
    it("should return event instance by ID", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.byId({
        id: eventInstance.id,
      });

      expect(result).not.toBeNull();
      expect(result?.id).toBe(eventInstance.id);
      expect(result?.name).toBe(eventInstance.name);
    });

    it("should not include slackChannels when includeSlackChannelId is omitted", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id, {
        slack_channel_id: "C_AO_DEFAULT",
      });
      if (!ao) throw new Error("Failed to create AO");

      const eventInstance = await createTestEventInstance(ao.id, {
        meta: { slack_channel_id: "C_INSTANCE" },
      });
      if (!eventInstance) throw new Error("Failed to create event instance");

      await linkSlackSettingsToRegion(region.id, {
        default_preblast_destination: "specified_channel",
        preblast_destination_channel: "C_REGION_PRE",
        default_backblast_destination: "specified_channel",
        backblast_destination_channel: "C_REGION_BACK",
      });

      const client = createTestClient();
      const result = await client.eventInstance.byId({ id: eventInstance.id });

      expect(result).not.toBeNull();
      expect(result).not.toHaveProperty("slackChannels");
    });

    it("should not include slackChannels when includeSlackChannelId is false", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id, {
        slack_channel_id: "C_AO_DEFAULT",
      });
      if (!ao) throw new Error("Failed to create AO");

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const explicitFalse = await client.eventInstance.byId({
        id: eventInstance.id,
        includeSlackChannelId: false,
      });
      const stringFalse = await client.eventInstance.byId({
        id: eventInstance.id,
        includeSlackChannelId: "false",
      });

      expect(explicitFalse).not.toHaveProperty("slackChannels");
      expect(stringFalse).not.toHaveProperty("slackChannels");
    });

    it("should trim returned channel IDs", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id, { slack_channel_id: " C_AO " });
      if (!ao) throw new Error("Failed to create AO");

      const eventInstance = await createTestEventInstance(ao.id, {
        meta: { slack_channel_id: " C_INSTANCE " },
      });
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.byId({
        id: eventInstance.id,
        includeSlackChannelId: true,
      });

      expect(getSlackChannels(result)).toEqual({
        preblast: { channelId: "C_INSTANCE", source: "event_instance_meta" },
        backblast: { channelId: "C_INSTANCE", source: "event_instance_meta" },
      });
    });

    it("should use event instance meta slack channel for preblast and backblast", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id, {
        slack_channel_id: "C_AO_DEFAULT",
      });
      if (!ao) throw new Error("Failed to create AO");

      await linkSlackSettingsToRegion(region.id, {
        default_preblast_destination: "specified_channel",
        preblast_destination_channel: "C_REGION_PRE",
        default_backblast_destination: "specified_channel",
        backblast_destination_channel: "C_REGION_BACK",
      });

      const eventInstance = await createTestEventInstance(ao.id, {
        meta: { slack_channel_id: "C_INSTANCE" },
      });
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.byId({
        id: eventInstance.id,
        includeSlackChannelId: true,
      });

      expect(getSlackChannels(result)).toEqual({
        preblast: { channelId: "C_INSTANCE", source: "event_instance_meta" },
        backblast: { channelId: "C_INSTANCE", source: "event_instance_meta" },
      });
    });

    it("should use region specified channels before AO meta", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id, { slack_channel_id: "C_AO" });
      if (!ao) throw new Error("Failed to create AO");

      await linkSlackSettingsToRegion(region.id, {
        default_preblast_destination: "specified_channel",
        preblast_destination_channel: "C_REGION_PRE",
        default_backblast_destination: "specified_channel",
        backblast_destination_channel: "C_REGION_BACK",
        bot_token: "bot-token-secret-should-not-leak",
      });

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.byId({
        id: eventInstance.id,
        includeSlackChannelId: true,
      });

      expect(getSlackChannels(result)).toEqual({
        preblast: { channelId: "C_REGION_PRE", source: "region_settings" },
        backblast: { channelId: "C_REGION_BACK", source: "region_settings" },
      });
      expect(JSON.stringify(result)).not.toContain(
        "bot-token-secret-should-not-leak",
      );
      expect(result).not.toHaveProperty("settings");
    });

    it("should return CONFLICT for duplicate region Slack mappings", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      await linkSlackSettingsToRegion(region.id, {
        default_preblast_destination: "specified_channel",
        preblast_destination_channel: "C_REGION_PRE_1",
      });
      await linkSlackSettingsToRegion(region.id, {
        default_preblast_destination: "specified_channel",
        preblast_destination_channel: "C_REGION_PRE_2",
      });

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      await expect(
        client.eventInstance.byId({
          id: eventInstance.id,
          includeSlackChannelId: true,
        }),
      ).rejects.toThrow(/Multiple Slack spaces/);
    });

    it("should not use region settings fallback for inactive region", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion({ isActive: false });
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id, { slack_channel_id: "C_AO" });
      if (!ao) throw new Error("Failed to create AO");

      await linkSlackSettingsToRegion(region.id, {
        default_preblast_destination: "specified_channel",
        preblast_destination_channel: "C_REGION_PRE",
        default_backblast_destination: "specified_channel",
        backblast_destination_channel: "C_REGION_BACK",
      });

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.byId({
        id: eventInstance.id,
        includeSlackChannelId: true,
      });

      expect(getSlackChannels(result)).toEqual({
        preblast: { channelId: "C_AO", source: "ao_org_meta" },
        backblast: { channelId: "C_AO", source: "ao_org_meta" },
      });
    });

    it("should not use region settings fallback when AO parent is not a region", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const nonRegionParent = await createTestNonRegionOrg();
      if (!nonRegionParent)
        throw new Error("Failed to create non-region parent org");

      const ao = await createTestAO(nonRegionParent.id, {
        slack_channel_id: "C_AO",
      });
      if (!ao) throw new Error("Failed to create AO");

      await linkSlackSettingsToRegion(nonRegionParent.id, {
        default_preblast_destination: "specified_channel",
        preblast_destination_channel: "C_PARENT_PRE",
        default_backblast_destination: "specified_channel",
        backblast_destination_channel: "C_PARENT_BACK",
      });

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.byId({
        id: eventInstance.id,
        includeSlackChannelId: true,
      });

      expect(getSlackChannels(result)).toEqual({
        preblast: { channelId: "C_AO", source: "ao_org_meta" },
        backblast: { channelId: "C_AO", source: "ao_org_meta" },
      });
    });

    it("should report specified destinations with null or blank channels as misconfigured", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id, { slack_channel_id: "C_AO" });
      if (!ao) throw new Error("Failed to create AO");

      await linkSlackSettingsToRegion(region.id, {
        default_preblast_destination: "specified_channel",
        preblast_destination_channel: "   ",
        default_backblast_destination: "specified_channel",
        backblast_destination_channel: null,
      });

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.byId({
        id: eventInstance.id,
        includeSlackChannelId: true,
      });

      expect(getSlackChannels(result)).toEqual({
        preblast: {
          channelId: null,
          source: "region_settings_misconfigured",
        },
        backblast: {
          channelId: null,
          source: "region_settings_misconfigured",
        },
      });
      expect(logWarn).toHaveBeenCalledWith(
        "api.event_instance.slack_channel_misconfigured",
        { kind: "preblast" },
      );
      expect(logWarn).toHaveBeenCalledWith(
        "api.event_instance.slack_channel_misconfigured",
        { kind: "backblast" },
      );
    });

    it("should use AO org meta fallback", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id, { slack_channel_id: "C_AO" });
      if (!ao) throw new Error("Failed to create AO");

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.byId({
        id: eventInstance.id,
        includeSlackChannelId: true,
      });

      expect(getSlackChannels(result)).toEqual({
        preblast: { channelId: "C_AO", source: "ao_org_meta" },
        backblast: { channelId: "C_AO", source: "ao_org_meta" },
      });
    });

    it("should return none when no slack channel can be resolved", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.byId({
        id: eventInstance.id,
        includeSlackChannelId: true,
      });

      expect(getSlackChannels(result)).toEqual({
        preblast: { channelId: null, source: "none" },
        backblast: { channelId: null, source: "none" },
      });
    });

    it("should use region settings for region-owned event without AO fallback", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      await linkSlackSettingsToRegion(region.id, {
        default_preblast_destination: "specified_channel",
        preblast_destination_channel: "C_REGION_PRE",
        default_backblast_destination: "ao_channel",
      });

      const eventInstance = await createTestEventInstance(region.id);
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.byId({
        id: eventInstance.id,
        includeSlackChannelId: true,
      });

      expect(result?.org).toBeNull();
      expect(getSlackChannels(result)).toEqual({
        preblast: { channelId: "C_REGION_PRE", source: "region_settings" },
        backblast: { channelId: null, source: "none" },
      });
    });

    it("should ignore invalid or non-string event instance meta slack channel", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id, { slack_channel_id: "C_AO" });
      if (!ao) throw new Error("Failed to create AO");

      const eventInstance = await createTestEventInstance(ao.id, {
        meta: { slack_channel_id: 123 },
      });
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.byId({
        id: eventInstance.id,
        includeSlackChannelId: true,
      });

      expect(getSlackChannels(result)).toEqual({
        preblast: { channelId: "C_AO", source: "ao_org_meta" },
        backblast: { channelId: "C_AO", source: "ao_org_meta" },
      });
    });

    it("should return null for non-existent event instance", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const client = createTestClient();
      const result = await client.eventInstance.byId({
        id: 999999,
      });

      expect(result).toBeNull();
    });

    it("should include event types and tags in response", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      // Create an event type
      const [eventType] = await db
        .insert(schema.eventTypes)
        .values({
          name: `Test Event Type ${uniqueId()}`,
          eventCategory: "first_f",
          isActive: true,
        })
        .returning();

      if (eventType) {
        createdEventTypeIds.push(eventType.id);
      }

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance || !eventType)
        throw new Error("Failed to create event instance or event type");

      // Link event type to event instance
      await db.insert(schema.eventInstancesXEventTypes).values({
        eventInstanceId: eventInstance.id,
        eventTypeId: eventType.id,
      });

      const client = createTestClient();
      const result = await client.eventInstance.byId({
        id: eventInstance.id,
      });

      expect(result).not.toBeNull();
      expect(result?.eventTypes).toBeDefined();
      expect(Array.isArray(result?.eventTypes)).toBe(true);
    });

    it("should return seriesException in response", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const eventInstance = await createTestEventInstance(ao.id, {
        seriesException: "closed",
      });
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.byId({
        id: eventInstance.id,
      });

      expect(result).not.toBeNull();
      expect(result?.seriesException).toBe("closed");
    });
  });

  describe("setClosure", () => {
    const setup = async () => {
      const region = (await createTestRegion())!;
      const ao = (await createTestAO(region.id))!;
      const event = (await createTestEventInstance(ao.id, {
        startDate: "2027-01-04",
      }))!;
      await mockAuthWithSession(
        createEditorSession({ orgId: ao.id, orgName: ao.name }),
      );
      const input = { id: event.id, expectedOrgId: ao.id, regionId: region.id };
      const where = eq(schema.eventInstances.id, event.id);
      const read = async () =>
        (await db.select().from(schema.eventInstances).where(where))[0]!;
      return { input, where, read };
    };

    it.each([true, false])(
      "preserves edits between lookup and save when closed=%s",
      async (closed) => {
        const { input, where, read } = await setup();
        await db
          .update(schema.eventInstances)
          .set({
            startDate: "2027-01-05",
            startTime: "0600",
            name: "Moved workout",
            seriesException: closed ? "different-time" : "closed",
            meta: {
              preblast_post_channel_id: "C_NEW",
              series_exception_reason: "Earlier",
            },
          })
          .where(where);
        const result = await createTestClient().eventInstance.setClosure({
          ...input,
          closed,
          reason: closed ? "Ice" : undefined,
        });
        expect(result).toEqual({ id: input.id });
        expect(await read()).toMatchObject({
          startDate: "2027-01-05",
          startTime: "0600",
          name: "Moved workout",
          seriesException: closed ? "closed" : null,
          meta: {
            preblast_post_channel_id: "C_NEW",
            series_exception_reason: closed ? "Ice" : "Earlier",
          },
        });
      },
    );

    it.each([
      "wrong host",
      "wrong region",
      "inactive",
      "other editor",
      "missing",
    ])("rejects %s without changing the workout", async (scenario) => {
      const { input, where, read } = await setup();
      const other = (await createTestRegion())!;
      if (scenario === "other editor")
        await mockAuthWithSession(
          createEditorSession({ orgId: other.id, orgName: other.name }),
        );
      if (scenario === "wrong host") input.expectedOrgId = other.id;
      if (scenario === "wrong region") input.regionId = other.id;
      if (scenario === "inactive")
        await db
          .update(schema.eventInstances)
          .set({ isActive: false })
          .where(where);
      if (scenario === "missing") input.id = 2147483647;
      const before = await read();
      await expect(
        createTestClient().eventInstance.setClosure({ ...input, closed: true }),
      ).rejects.toMatchObject({
        code:
          scenario === "other editor"
            ? "UNAUTHORIZED"
            : scenario === "missing"
              ? "NOT_FOUND"
              : "CONFLICT",
      });
      expect(await read()).toEqual(before);
    });

    it("refuses a non-region host that is not an AO", async () => {
      const host = (await createTestNonRegionOrg())!;
      const event = (await createTestEventInstance(host.id))!;
      await mockAuthWithSession(
        createEditorSession({ orgId: host.id, orgName: host.name }),
      );
      await expect(
        createTestClient().eventInstance.setClosure({
          id: event.id,
          expectedOrgId: host.id,
          regionId: host.parentId!,
          closed: true,
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      const [saved] = await db
        .select()
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.id, event.id));
      expect(saved!.seriesException).toBeNull();
    });

    it.each(["AO move", "workout reassignment", "workout deletion"])(
      "rejects a concurrent %s after waiting for the lock",
      async (move) => {
        const { input, where, read } = await setup();
        const destination = (await createTestRegion())!;
        if (move === "workout reassignment") {
          const newHost = (await createTestAO(destination.id))!;
          input.expectedOrgId = newHost.id;
          await mockAuthWithSession(
            createEditorSession({ orgId: newHost.id, orgName: newHost.name }),
          );
        }
        const client = createTestClient();
        let closure: Promise<unknown> | undefined;
        try {
          await db.transaction(async (tx) => {
            if (move === "workout deletion") {
              await tx.delete(schema.eventInstances).where(where);
            } else if (move === "workout reassignment") {
              await tx
                .update(schema.eventInstances)
                .set({ orgId: input.expectedOrgId })
                .where(where);
            } else {
              await tx
                .update(schema.orgs)
                .set({ parentId: destination.id })
                .where(eq(schema.orgs.id, input.expectedOrgId));
            }
            const [blocker] = await tx.execute<{ pid: number }>(
              sql`select pg_backend_pid() as pid`,
            );
            closure = client.eventInstance
              .setClosure({ ...input, closed: true })
              .catch((error: unknown) => error);
            await vi.waitFor(
              async () => {
                const waiting = await db.execute(
                  sql`select 1 from pg_stat_activity where ${blocker!.pid}::int = any(pg_blocking_pids(pid))`,
                );
                expect(waiting.length).toBeGreaterThan(0);
              },
              { timeout: 3000 },
            );
            if (move !== "AO move") return;
            // An AO move must still be able to lock the upcoming workout while closure waits.
            await tx
              .select({ id: schema.eventInstances.id })
              .from(schema.eventInstances)
              .where(where)
              .for("no key update", { noWait: true });
          });
        } finally {
          await closure;
        }
        if (move === "workout deletion") {
          expect(await closure).toMatchObject({ code: "NOT_FOUND" });
          expect(await read()).toBeUndefined();
          return;
        }
        expect(await closure).toMatchObject({ code: "CONFLICT" });
        expect((await read()).seriesException).toBeNull();
      },
    );

    it("stores the reason as an object when metadata is JSON null", async () => {
      const { input, where, read } = await setup();
      await db
        .update(schema.eventInstances)
        .set({ meta: sql`'null'::jsonb` })
        .where(where);
      await createTestClient().eventInstance.setClosure({
        ...input,
        closed: true,
        reason: "Ice",
      });
      expect((await read()).meta).toEqual({ series_exception_reason: "Ice" });
    });

    it("closes a region workout without a reason", async () => {
      const region = (await createTestRegion())!;
      const event = (await createTestEventInstance(region.id))!;
      await mockAuthWithSession(
        createEditorSession({ orgId: region.id, orgName: region.name }),
      );
      await createTestClient().eventInstance.setClosure({
        id: event.id,
        expectedOrgId: region.id,
        regionId: region.id,
        closed: true,
      });
      const [saved] = await db
        .select()
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.id, event.id));
      expect(saved).toMatchObject({
        seriesException: "closed",
        meta: { series_exception_reason: null },
      });
    });
  });

  describe("crupdate", () => {
    it("should create a new event instance", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const client = createTestClient();
      const eventName = `New Event ${uniqueId()}`;
      const startDate = new Date().toISOString().split("T")[0]!;

      const result = await client.eventInstance.crupdate({
        name: eventName,
        orgId: ao.id,
        startDate,
        isActive: true,
      });

      expect(result).toBeDefined();
      expect(result.id).toBeDefined();
      expect(result.name).toBe(eventName);
      expect(result.orgId).toBe(ao.id);

      if (result.id) {
        createdEventInstanceIds.push(result.id);
      }
    });

    it("should create a standalone event instance with highlight true", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");

      const client = createTestClient();
      const eventName = `Convergence ${uniqueId()}`;
      const startDate = new Date().toISOString().split("T")[0]!;

      const result = await client.eventInstance.crupdate({
        name: eventName,
        orgId: ao.id,
        startDate,
        highlight: true,
        isActive: true,
      });

      expect(result).toBeDefined();
      expect(result.id).toBeDefined();
      expect(result.name).toBe(eventName);
      expect(result.highlight).toBe(true);

      const fetched = await client.eventInstance.byId({ id: result.id });
      expect(fetched).not.toBeNull();
      expect(fetched?.highlight).toBe(true);
      expect(fetched?.seriesId).toBeNull();

      if (result.id) {
        createdEventInstanceIds.push(result.id);
      }
    });

    it("should update an existing event instance", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const updatedName = `Updated Event ${uniqueId()}`;

      const result = await client.eventInstance.crupdate({
        id: eventInstance.id,
        name: updatedName,
        orgId: ao.id,
        startDate: eventInstance.startDate,
      });

      expect(result.id).toBe(eventInstance.id);
      expect(result.name).toBe(updatedName);
    });

    it.each([
      ["omitted", undefined],
      ["blank", "   "],
    ])(
      "should generate the default name on create when the name is %s",
      async (_label, name) => {
        const session = await createAdminSession();
        await mockAuthWithSession(session);

        const region = await createTestRegion();
        if (!region) throw new Error("Failed to create region");

        const ao = await createTestAO(region.id);
        if (!ao) throw new Error("Failed to create AO");

        const eventType = await createTestEventType();
        if (!eventType) throw new Error("Failed to create event type");

        const client = createTestClient();
        const result = await client.eventInstance.crupdate({
          ...(name === undefined ? {} : { name }),
          orgId: ao.id,
          startDate: new Date().toISOString().split("T")[0]!,
          eventTypeIds: [eventType.id],
        });
        createdEventInstanceIds.push(result.id);

        expect(result.name).toBe(`${ao.name} - ${eventType.name}`);
      },
    );

    it.each([
      ["empty", ""],
      ["whitespace-only", "  "],
    ])(
      "should replace a custom name with the default when the name is %s on update",
      async (_label, name) => {
        const session = await createAdminSession();
        await mockAuthWithSession(session);

        const region = await createTestRegion();
        if (!region) throw new Error("Failed to create region");

        const ao = await createTestAO(region.id);
        if (!ao) throw new Error("Failed to create AO");

        const eventType = await createTestEventType();
        if (!eventType) throw new Error("Failed to create event type");

        const instance = await createTestEventInstance(ao.id, {
          name: "Closed for the holiday",
        });
        if (!instance) throw new Error("Failed to create event instance");

        const client = createTestClient();
        const result = await client.eventInstance.crupdate({
          id: instance.id,
          name,
          orgId: ao.id,
          startDate: instance.startDate,
          eventTypeIds: [eventType.id],
        });

        expect(result.name).toBe(`${ao.name} - ${eventType.name}`);
        const fetched = await client.eventInstance.byId({ id: instance.id });
        expect(fetched?.name).toBe(`${ao.name} - ${eventType.name}`);
      },
    );

    it("should build the default from the stored event type when a blank-name update omits eventTypeIds", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const eventType = await createTestEventType();
      if (!eventType) throw new Error("Failed to create event type");

      const instance = await createTestEventInstance(ao.id, {
        name: "Closed for the holiday",
      });
      if (!instance) throw new Error("Failed to create event instance");

      await db.insert(schema.eventInstancesXEventTypes).values({
        eventInstanceId: instance.id,
        eventTypeId: eventType.id,
      });

      const client = createTestClient();
      const result = await client.eventInstance.crupdate({
        id: instance.id,
        name: "",
        orgId: ao.id,
        startDate: instance.startDate,
      });

      expect(result.name).toBe(`${ao.name} - ${eventType.name}`);
      const fetched = await client.eventInstance.byId({ id: instance.id });
      expect(fetched?.name).toBe(`${ao.name} - ${eventType.name}`);
    });

    it("should leave a retired event type out of a reset name", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const retired = await createTestEventType();
      const active = await createTestEventType();
      if (!retired || !active) throw new Error("Failed to create event types");
      await db
        .update(schema.eventTypes)
        .set({ isActive: false })
        .where(eq(schema.eventTypes.id, retired.id));

      const instance = await createTestEventInstance(ao.id);
      if (!instance) throw new Error("Failed to create event instance");
      const link = (eventTypeId: number) =>
        db
          .insert(schema.eventInstancesXEventTypes)
          .values({ eventInstanceId: instance.id, eventTypeId });

      const client = createTestClient();
      const reset = (eventTypeIds?: number[]) =>
        client.eventInstance.crupdate({
          id: instance.id,
          name: "",
          orgId: ao.id,
          startDate: instance.startDate,
          ...(eventTypeIds && { eventTypeIds }),
        });

      await link(retired.id);
      expect((await reset()).name).toBe(`${ao.name} - Event`);
      await link(active.id);
      expect((await reset()).name).toBe(`${ao.name} - ${active.name}`);

      // Admin sends the stored types back with every save.
      expect((await reset([retired.id])).name).toBe(`${ao.name} - Event`);
      expect((await reset([retired.id, active.id])).name).toBe(
        `${ao.name} - ${active.name}`,
      );
    });

    it("should name the default after the first event type sent", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const lower = await createTestEventType();
      const higher = await createTestEventType();
      if (!lower || !higher) throw new Error("Failed to create event types");

      const result = await createTestClient().eventInstance.crupdate({
        orgId: region.id,
        startDate: "2026-01-05",
        eventTypeIds: [higher.id, lower.id],
      });
      createdEventInstanceIds.push(result.id);

      expect(result.name).toBe(`${region.name} - ${higher.name}`);
    });

    it("should return every saved column except the series cutoff ones", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const instance = await createTestEventInstance(region.id);
      if (!instance) throw new Error("Failed to create event instance");

      const result = await createTestClient().eventInstance.crupdate({
        id: instance.id,
        orgId: region.id,
        startDate: instance.startDate,
        seriesException: "closed",
        meta: { source: "test" },
        preblastRich: { type: "section" },
        preblastTs: 1735689600.123,
        backblastRich: [{ type: "section" }],
        backblastTs: 1735693200.456,
        paxCount: 12,
        fngCount: 1,
      });

      const [row] = await db
        .select()
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.id, instance.id));
      if (!row) throw new Error("Event instance not found");
      const {
        deactivatedBySeriesEnd: _cutoff,
        seriesSlotDate: _slot,
        ...saved
      } = row;
      expect(result).toEqual(saved);
    });

    it.each([
      ["startDate", "zzz"],
      ["startDate", ""],
      ["startDate", "2027-02-30"],
      ["startDate", "0000-01-01"],
      ["startDate", "infinity"],
      ["startDate", "2027-1-6"],
      ["startDate", "2027-01-06T00:00:00.000Z"],
      ["endDate", "zzz"],
      ["endDate", ""],
      ["endDate", "2027-02-30"],
      ["endDate", "0000-01-01"],
      ["endDate", "infinity"],
    ])(
      "should reject %s %j and leave the row unchanged",
      async (field, date) => {
        await mockAuthWithSession(await createAdminSession());

        const region = await createTestRegion();
        if (!region) throw new Error("Failed to create region");
        const instance = await createTestEventInstance(region.id);
        if (!instance) throw new Error("Failed to create event instance");

        await expect(
          createTestClient().eventInstance.crupdate({
            id: instance.id,
            name: "Changed",
            orgId: region.id,
            startDate: "2027-01-05",
            [field]: date,
          }),
        ).rejects.toMatchObject({
          code: "BAD_REQUEST",
          data: { issues: [{ path: [field] }] },
        });

        const [row] = await db
          .select()
          .from(schema.eventInstances)
          .where(eq(schema.eventInstances.id, instance.id));
        expect(row).toEqual(instance);
      },
    );

    it("should save YYYY-MM-DD dates and clear the end date with null", async () => {
      await mockAuthWithSession(await createAdminSession());

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");
      const instance = await createTestEventInstance(region.id);
      if (!instance) throw new Error("Failed to create event instance");

      const save = async (endDate: string | null) => {
        await createTestClient().eventInstance.crupdate({
          id: instance.id,
          orgId: region.id,
          startDate: "2027-01-05",
          endDate,
        });
        const [row] = await db
          .select({
            startDate: schema.eventInstances.startDate,
            endDate: schema.eventInstances.endDate,
          })
          .from(schema.eventInstances)
          .where(eq(schema.eventInstances.id, instance.id));
        return row;
      };

      expect(await save("2027-01-06")).toEqual({
        startDate: "2027-01-05",
        endDate: "2027-01-06",
      });
      expect(await save(null)).toEqual({
        startDate: "2027-01-05",
        endDate: null,
      });
    });

    describe("event tag checks", () => {
      const UNKNOWN_ID = 999_999_999;

      const setup = async () => {
        await mockAuthWithSession(await createAdminSession());

        const region = await createTestRegion();
        if (!region) throw new Error("Failed to create region");
        const eventTag = await createTestEventTag();
        if (!eventTag) throw new Error("Failed to create event tag");
        const instance = await createTestEventInstance(region.id);
        if (!instance) throw new Error("Failed to create event instance");
        await db.insert(schema.eventTagsXEventInstances).values({
          eventInstanceId: instance.id,
          eventTagId: eventTag.id,
        });

        const readSaved = async () => ({
          rows: await db
            .select()
            .from(schema.eventInstances)
            .where(eq(schema.eventInstances.orgId, region.id)),
          tags: await db
            .select()
            .from(schema.eventTagsXEventInstances)
            .where(
              eq(schema.eventTagsXEventInstances.eventInstanceId, instance.id),
            ),
        });
        const input = {
          name: "Changed",
          orgId: region.id,
          startDate: "2027-01-05",
        };
        return { eventTag, instance, input, readSaved };
      };

      it("should reject it on update and create, and change nothing", async () => {
        const { instance, input, readSaved } = await setup();
        const before = await readSaved();
        const rejection = {
          code: "BAD_REQUEST",
          message: `Event tag not found: ${UNKNOWN_ID}`,
        };

        const { eventInstance } = createTestClient();
        await expect(
          eventInstance.crupdate({
            ...input,
            id: instance.id,
            eventTagId: UNKNOWN_ID,
          }),
        ).rejects.toMatchObject(rejection);
        await expect(
          eventInstance.crupdate({ ...input, eventTagId: UNKNOWN_ID }),
        ).rejects.toMatchObject(rejection);

        expect(await readSaved()).toEqual(before);
      });

      it.each([2_147_483_648, 1.5, 0, -1])(
        "should reject an id no event tag can have: %d",
        async (eventTagId) => {
          const { instance, input, readSaved } = await setup();
          const before = await readSaved();

          await expect(
            createTestClient().eventInstance.crupdate({
              ...input,
              id: instance.id,
              eventTagId,
            }),
          ).rejects.toMatchObject({
            code: "BAD_REQUEST",
            data: { issues: [{ path: ["eventTagId"] }] },
          });

          expect(await readSaved()).toEqual(before);
        },
      );

      it("should refuse an editor of another org before checking the id", async () => {
        const { instance, input, readSaved } = await setup();
        const before = await readSaved();
        const other = await createTestRegion();
        if (!other) throw new Error("Failed to create region");
        await mockAuthWithSession(
          createEditorSession({ orgId: other.id, orgName: other.name }),
        );

        const { eventInstance } = createTestClient();
        await expect(
          eventInstance.crupdate({
            ...input,
            id: instance.id,
            eventTagId: UNKNOWN_ID,
          }),
        ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
        await expect(
          eventInstance.crupdate({ ...input, eventTagId: UNKNOWN_ID }),
        ).rejects.toMatchObject({ code: "UNAUTHORIZED" });

        expect(await readSaved()).toEqual(before);
      });

      const makeUnavailable: [string, (regionId: number) => Promise<object>][] =
        [
          ["a retired", () => Promise.resolve({ isActive: false })],
          [
            "another region's",
            async () => {
              const other = await createTestRegion();
              if (!other) throw new Error("Failed to create region");
              return { specificOrgId: other.id };
            },
          ],
          [
            "one of the region's AOs'",
            async (regionId) => {
              const ao = await createTestAO(regionId);
              if (!ao) throw new Error("Failed to create AO");
              return { specificOrgId: ao.id };
            },
          ],
        ];

      it.each(makeUnavailable)(
        "should keep %s event tag the instance already has",
        async (_label, change) => {
          const { eventTag, instance, input, readSaved } = await setup();
          const before = await readSaved();
          await db
            .update(schema.eventTags)
            .set(await change(input.orgId))
            .where(eq(schema.eventTags.id, eventTag.id));

          await createTestClient().eventInstance.crupdate({
            ...input,
            id: instance.id,
            eventTagId: eventTag.id,
          });

          const saved = await readSaved();
          expect(saved.rows).toMatchObject([{ name: "Changed" }]);
          expect(saved.tags).toEqual(before.tags);
        },
      );

      it.each(makeUnavailable)(
        "should reject %s event tag the instance doesn't have, and change nothing",
        async (_label, change) => {
          const { instance, input, readSaved } = await setup();
          const unavailable = await createTestEventTag();
          const otherInstance = await createTestEventInstance(input.orgId);
          if (!unavailable || !otherInstance)
            throw new Error("Failed to create event tag or event instance");
          await db
            .update(schema.eventTags)
            .set(await change(input.orgId))
            .where(eq(schema.eventTags.id, unavailable.id));
          await db.insert(schema.eventTagsXEventInstances).values({
            eventInstanceId: otherInstance.id,
            eventTagId: unavailable.id,
          });
          const before = await readSaved();
          const rejection = {
            code: "BAD_REQUEST",
            message: `Event tag is retired or not available to this org: ${unavailable.id}`,
          };

          const { eventInstance } = createTestClient();
          await expect(
            eventInstance.crupdate({
              ...input,
              id: instance.id,
              eventTagId: unavailable.id,
            }),
          ).rejects.toMatchObject(rejection);
          await expect(
            eventInstance.crupdate({ ...input, eventTagId: unavailable.id }),
          ).rejects.toMatchObject(rejection);

          expect(await readSaved()).toEqual(before);
        },
      );

      it.each(["cleared from the instance", "retired"])(
        "should refuse a tag that is %s while the save waits",
        async (change) => {
          const { eventTag, instance, input, readSaved } = await setup();
          const link = schema.eventTagsXEventInstances;
          const thisTag = eq(schema.eventTags.id, eventTag.id);
          // Start from the other half: a new link to an active tag, or an
          // existing link to a retired one. Either would be allowed.
          if (change === "retired") {
            await db.delete(link).where(eq(link.eventInstanceId, instance.id));
          } else {
            await db
              .update(schema.eventTags)
              .set({ isActive: false })
              .where(thisTag);
          }
          const before = await readSaved();
          const client = createTestClient();
          let save: Promise<unknown> | undefined;
          try {
            await db.transaction(async (tx) => {
              if (change === "retired") {
                await tx
                  .update(schema.eventTags)
                  .set({ isActive: false })
                  .where(thisTag);
              } else {
                await tx
                  .select({ id: schema.eventInstances.id })
                  .from(schema.eventInstances)
                  .where(eq(schema.eventInstances.id, instance.id))
                  .for("no key update");
                await tx
                  .delete(link)
                  .where(eq(link.eventInstanceId, instance.id));
              }
              const [blocker] = await tx.execute<{ pid: number }>(
                sql`select pg_backend_pid() as pid`,
              );
              save = client.eventInstance
                .crupdate({
                  ...input,
                  id: instance.id,
                  eventTagId: eventTag.id,
                })
                .catch((error: unknown) => error);
              await vi.waitFor(
                async () => {
                  const waiting = await db.execute(
                    sql`select 1 from pg_stat_activity where ${blocker!.pid}::int = any(pg_blocking_pids(pid))`,
                  );
                  expect(waiting.length).toBeGreaterThan(0);
                },
                { timeout: 3000 },
              );
            });
          } finally {
            await save;
          }

          expect(await save).toMatchObject({
            code: "BAD_REQUEST",
            message: `Event tag is retired or not available to this org: ${eventTag.id}`,
          });
          expect(await readSaved()).toEqual({ rows: before.rows, tags: [] });
        },
      );

      it.each(["a create", "an update", "a transfer from its region"])(
        "should refuse the old region's tag when the AO moves during %s",
        async (operation) => {
          const { eventTag, input } = await setup();
          const ao = await createTestAO(input.orgId);
          const destination = await createTestRegion();
          if (!ao || !destination) throw new Error("Failed to create orgs");
          const host =
            operation === "a transfer from its region" ? input.orgId : ao.id;
          const instance = await createTestEventInstance(host);
          if (!instance) throw new Error("Failed to create event instance");
          await db
            .update(schema.eventTags)
            .set({ specificOrgId: input.orgId })
            .where(eq(schema.eventTags.id, eventTag.id));
          const readHosted = () =>
            db
              .select({
                name: schema.eventInstances.name,
                eventTagId: schema.eventTagsXEventInstances.eventTagId,
              })
              .from(schema.eventInstances)
              .leftJoin(
                schema.eventTagsXEventInstances,
                eq(
                  schema.eventTagsXEventInstances.eventInstanceId,
                  schema.eventInstances.id,
                ),
              )
              .where(inArray(schema.eventInstances.orgId, [ao.id, input.orgId]))
              .orderBy(schema.eventInstances.id);
          const before = await readHosted();
          const client = createTestClient();
          const thisAo = eq(schema.orgs.id, ao.id);
          let save: Promise<unknown> | undefined;
          try {
            await db.transaction(async (tx) => {
              await tx
                .select({ id: schema.orgs.id })
                .from(schema.orgs)
                .where(thisAo)
                .for("update");
              const [blocker] = await tx.execute<{ pid: number }>(
                sql`select pg_backend_pid() as pid`,
              );
              save = client.eventInstance
                .crupdate({
                  ...input,
                  ...(operation !== "a create" && { id: instance.id }),
                  orgId: ao.id,
                  eventTagId: eventTag.id,
                })
                .catch((error: unknown) => error);
              await vi.waitFor(
                async () => {
                  const waiting = await db.execute(
                    sql`select 1 from pg_stat_activity where ${blocker!.pid}::int = any(pg_blocking_pids(pid))`,
                  );
                  expect(waiting.length).toBeGreaterThan(0);
                },
                { timeout: 3000 },
              );
              // An AO move must still be able to lock the workout while the
              // save waits.
              await tx
                .select({ id: schema.eventInstances.id })
                .from(schema.eventInstances)
                .where(eq(schema.eventInstances.id, instance.id))
                .for("no key update", { noWait: true });
              // Also updates the AO counts of both regions.
              await tx
                .update(schema.orgs)
                .set({ parentId: destination.id })
                .where(thisAo);
            });
          } finally {
            await save;
            // Cleanup deletes the destination first, which an AO in it would block.
            await db
              .update(schema.orgs)
              .set({ parentId: input.orgId })
              .where(thisAo);
          }

          expect(await save).toMatchObject({
            code: "BAD_REQUEST",
            message: `Event tag is retired or not available to this org: ${eventTag.id}`,
          });
          expect(await readHosted()).toEqual(before);
        },
      );

      it.each(["the AO", "the AO's region", "no org"])(
        "should save a new event tag that belongs to %s",
        async (owner) => {
          const { input } = await setup();
          const ao = await createTestAO(input.orgId);
          if (!ao) throw new Error("Failed to create AO");
          const instance = await createTestEventInstance(ao.id);
          const eventTag = await createTestEventTag();
          if (!instance || !eventTag)
            throw new Error("Failed to create event instance or event tag");
          const specificOrgId =
            { "the AO": ao.id, "the AO's region": input.orgId }[owner] ?? null;
          await db
            .update(schema.eventTags)
            .set({ specificOrgId })
            .where(eq(schema.eventTags.id, eventTag.id));

          await createTestClient().eventInstance.crupdate({
            ...input,
            id: instance.id,
            orgId: ao.id,
            eventTagId: eventTag.id,
          });

          expect(
            await db
              .select()
              .from(schema.eventTagsXEventInstances)
              .where(
                eq(
                  schema.eventTagsXEventInstances.eventInstanceId,
                  instance.id,
                ),
              ),
          ).toEqual([
            { eventInstanceId: instance.id, eventTagId: eventTag.id },
          ]);
        },
      );
    });

    describe("with an event type that does not exist", () => {
      const UNKNOWN_ID = 999_999_999;

      const setup = async () => {
        await mockAuthWithSession(await createAdminSession());

        const region = await createTestRegion();
        if (!region) throw new Error("Failed to create region");
        const eventType = await createTestEventType();
        if (!eventType) throw new Error("Failed to create event type");
        const instance = await createTestEventInstance(region.id);
        if (!instance) throw new Error("Failed to create event instance");
        await db.insert(schema.eventInstancesXEventTypes).values({
          eventInstanceId: instance.id,
          eventTypeId: eventType.id,
        });

        const readSaved = async () => ({
          rows: await db
            .select()
            .from(schema.eventInstances)
            .where(eq(schema.eventInstances.orgId, region.id)),
          types: await db
            .select()
            .from(schema.eventInstancesXEventTypes)
            .where(
              eq(schema.eventInstancesXEventTypes.eventInstanceId, instance.id),
            ),
        });
        return { region, eventType, instance, readSaved };
      };

      it.each([
        ["eventTypeIds", () => ({ eventTypeIds: [UNKNOWN_ID] })],
        [
          "eventTypeIds next to a real one",
          (id: number) => ({ eventTypeIds: [id, UNKNOWN_ID] }),
        ],
        ["the legacy eventTypeId", () => ({ eventTypeId: UNKNOWN_ID })],
      ])("should reject it in %s and change nothing", async (_label, types) => {
        const { region, eventType, instance, readSaved } = await setup();
        const before = await readSaved();
        const input = {
          name: "Changed",
          orgId: region.id,
          startDate: "2027-01-05",
          ...types(eventType.id),
        };
        const rejection = {
          code: "BAD_REQUEST",
          message: `Event type not found: ${UNKNOWN_ID}`,
        };

        const { eventInstance } = createTestClient();
        await expect(
          eventInstance.crupdate({ ...input, id: instance.id }),
        ).rejects.toMatchObject(rejection);
        await expect(eventInstance.crupdate(input)).rejects.toMatchObject(
          rejection,
        );

        expect(await readSaved()).toEqual(before);
      });

      it.each([
        ["eventTypeIds", { eventTypeIds: [2_147_483_648] }],
        ["eventTypeIds", { eventTypeIds: [1.5] }],
        ["eventTypeId", { eventTypeId: 2_147_483_648 }],
        ["eventTypeId", { eventTypeId: 1.5 }],
        ["eventTypeIds", { eventTypeIds: [-1] }],
        ["eventTypeId", { eventTypeId: -1 }],
      ])(
        "should reject an id no event type can have: %s %j",
        async (field, types) => {
          const { region, instance, readSaved } = await setup();
          const before = await readSaved();

          await expect(
            createTestClient().eventInstance.crupdate({
              id: instance.id,
              name: "Changed",
              orgId: region.id,
              startDate: "2027-01-05",
              ...types,
            }),
          ).rejects.toMatchObject({
            code: "BAD_REQUEST",
            data: {
              issues: [{ path: expect.arrayContaining([field]) as string[] }],
            },
          });

          expect(await readSaved()).toEqual(before);
        },
      );

      it("should save eventTypeIds when both fields are sent, unless eventTypeId is malformed", async () => {
        const { region, eventType, instance, readSaved } = await setup();
        const before = await readSaved();
        const save = (eventTypeId: number) =>
          createTestClient().eventInstance.crupdate({
            id: instance.id,
            name: "Changed",
            orgId: region.id,
            startDate: "2027-01-05",
            eventTypeIds: [eventType.id],
            eventTypeId,
          });

        await expect(save(1.5)).rejects.toMatchObject({
          code: "BAD_REQUEST",
          data: { issues: [{ path: ["eventTypeId"] }] },
        });
        expect(await readSaved()).toEqual(before);

        await save(UNKNOWN_ID);
        const saved = await readSaved();
        expect(saved.rows).toMatchObject([{ name: "Changed" }]);
        expect(saved.types).toEqual(before.types);
      });

      it("should reject more than 1000 ids and accept 1000", async () => {
        const { region, eventType, instance, readSaved } = await setup();
        const before = await readSaved();
        const save = (length: number) =>
          createTestClient().eventInstance.crupdate({
            id: instance.id,
            name: "Changed",
            orgId: region.id,
            startDate: "2027-01-05",
            eventTypeIds: Array.from({ length }, () => eventType.id),
          });

        await expect(save(1001)).rejects.toMatchObject({
          code: "BAD_REQUEST",
          data: { issues: [{ path: ["eventTypeIds"] }] },
        });
        expect(await readSaved()).toEqual(before);

        await save(1000);
        const saved = await readSaved();
        expect(saved.rows).toMatchObject([{ name: "Changed" }]);
        expect(saved.types).toEqual(before.types);
      });

      it("should refuse an editor of another org before checking the id", async () => {
        const { region, instance, readSaved } = await setup();
        const before = await readSaved();
        const other = await createTestRegion();
        if (!other) throw new Error("Failed to create region");
        await mockAuthWithSession(
          createEditorSession({ orgId: other.id, orgName: other.name }),
        );
        const input = {
          name: "Changed",
          orgId: region.id,
          startDate: "2027-01-05",
          eventTypeIds: [UNKNOWN_ID],
        };

        const { eventInstance } = createTestClient();
        await expect(
          eventInstance.crupdate({ ...input, id: instance.id }),
        ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
        await expect(eventInstance.crupdate(input)).rejects.toMatchObject({
          code: "UNAUTHORIZED",
        });

        expect(await readSaved()).toEqual(before);
      });

      it("should still save a retired event type", async () => {
        const { region, instance, readSaved } = await setup();
        const retired = await createTestEventType();
        if (!retired) throw new Error("Failed to create event type");
        await db
          .update(schema.eventTypes)
          .set({ isActive: false })
          .where(eq(schema.eventTypes.id, retired.id));

        await createTestClient().eventInstance.crupdate({
          id: instance.id,
          name: "Changed",
          orgId: region.id,
          startDate: "2027-01-05",
          eventTypeIds: [retired.id],
        });

        const saved = await readSaved();
        expect(saved.rows).toMatchObject([{ name: "Changed" }]);
        expect(saved.types).toEqual([
          { eventInstanceId: instance.id, eventTypeId: retired.id },
        ]);
      });
    });

    it("should keep the stored name when an update omits the name", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const instance = await createTestEventInstance(ao.id, {
        name: "Closed for the holiday",
      });
      if (!instance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.crupdate({
        id: instance.id,
        orgId: ao.id,
        startDate: instance.startDate,
      });

      expect(result.name).toBe("Closed for the holiday");
      const fetched = await client.eventInstance.byId({ id: instance.id });
      expect(fetched?.name).toBe("Closed for the holiday");
    });

    it("should preserve isActive=false when updating an inactive instance without sending isActive", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      // Create an instance then deactivate it directly in the DB
      const instance = await createTestEventInstance(ao.id);
      if (!instance) throw new Error("Failed to create event instance");

      await db
        .update(schema.eventInstances)
        .set({ isActive: false })
        .where(eq(schema.eventInstances.id, instance.id));

      const client = createTestClient();
      const result = await client.eventInstance.crupdate({
        id: instance.id,
        orgId: ao.id,
        name: `Still Inactive ${uniqueId()}`,
        startDate: instance.startDate,
      });

      expect(result.id).toBe(instance.id);
      expect(result.isActive).toBe(false);
    });

    it("should allow explicitly reactivating an inactive instance", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const instance = await createTestEventInstance(ao.id);
      if (!instance) throw new Error("Failed to create event instance");

      await db
        .update(schema.eventInstances)
        .set({ isActive: false })
        .where(eq(schema.eventInstances.id, instance.id));

      const client = createTestClient();
      const result = await client.eventInstance.crupdate({
        id: instance.id,
        orgId: ao.id,
        name: instance.name,
        startDate: instance.startDate,
        isActive: true,
      });

      expect(result.id).toBe(instance.id);
      expect(result.isActive).toBe(true);
    });

    it("guards Home replacements of legacy posts with no recorded channel", async () => {
      await mockAuthWithSession(await createAdminSession());
      const region = await createTestRegion();
      if (!region) throw new Error("Missing region");
      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Missing AO");
      const instance = await createTestEventInstance(ao.id);
      if (!instance) throw new Error("Missing instance");
      await db
        .update(schema.eventInstances)
        .set({ preblastTs: 1700000000.0001, meta: {} })
        .where(eq(schema.eventInstances.id, instance.id));
      const client = createTestClient();
      const fallback = (channel: string | null) =>
        client.slack.savePreblast({
          eventInstanceId: instance.id,
          channelId: "CNEW",
          ts: "1700000001.000200",
          expected: { ts: "1700000000.000100", channel },
        });
      await expect(fallback("COLD")).rejects.toMatchObject({
        code: "CONFLICT",
      });
      await expect(fallback(null)).resolves.toEqual({
        previousTs: 1700000000.0001,
        previousChannel: null,
      });
    });

    it("serializes preblast replacements and keeps the live pointer on a stale edit", async () => {
      await mockAuthWithSession(await createAdminSession());
      const region = await createTestRegion();
      if (!region) throw new Error("Missing region");
      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Missing AO");
      const instance = await createTestEventInstance(ao.id);
      if (!instance) throw new Error("Missing instance");
      const client = createTestClient();
      const save = (channelId: string, ts: string) =>
        client.slack.savePreblast({
          eventInstanceId: instance.id,
          channelId,
          ts,
        });
      const results = await Promise.all([
        save("CONE", "1700000000.000100"),
        save("CTWO", "1700000001.000200"),
      ]);
      const first = results[0].previousTs === null ? 0 : 1;
      expect(results[first]).toEqual({
        previousTs: null,
        previousChannel: null,
      });
      expect(results[1 - first]).toEqual(
        first === 0
          ? { previousTs: 1700000000.0001, previousChannel: "CONE" }
          : { previousTs: 1700000001.0002, previousChannel: "CTWO" },
      );
      const current =
        first === 0
          ? { ts: "1700000001.000200", channel: "CTWO" }
          : { ts: "1700000000.000100", channel: "CONE" };
      const fallback = (expected: typeof current) =>
        client.slack.savePreblast({
          eventInstanceId: instance.id,
          channelId: "CFALLBACK",
          ts: "1700000002.000300",
          expected,
        });
      await expect(
        fallback({ ...current, channel: "COLD" }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(
        fallback({ ...current, ts: "1700000003.000400" }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      const edited = await client.eventInstance.crupdate({
        id: instance.id,
        orgId: ao.id,
        startDate: instance.startDate,
        meta: { note: "keep", preblast_post_channel_id: "COLD" },
      });
      expect(edited.preblastTs).toBe(
        first === 0 ? 1700000001.0002 : 1700000000.0001,
      );
      expect(edited.meta).toEqual({
        note: "keep",
        preblast_post_channel_id: first === 0 ? "CTWO" : "CONE",
      });
      await expect(fallback(current)).resolves.toEqual({
        previousTs: Number(current.ts),
        previousChannel: current.channel,
      });
      await expect(
        client.slack.savePreblast({
          eventInstanceId: 2147483647,
          channelId: "CONE",
          ts: "1700000000.000100",
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("should preserve highlight when updating without sending highlight", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const instance = await createTestEventInstance(ao.id, {
        highlight: true,
      });
      if (!instance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.crupdate({
        id: instance.id,
        orgId: ao.id,
        name: `Renamed ${uniqueId()}`,
        startDate: instance.startDate,
      });

      expect(result.id).toBe(instance.id);
      expect(result.highlight).toBe(true);
    });

    it("should allow explicitly clearing highlight", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const instance = await createTestEventInstance(ao.id, {
        highlight: true,
      });
      if (!instance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.crupdate({
        id: instance.id,
        orgId: ao.id,
        name: instance.name,
        startDate: instance.startDate,
        highlight: false,
      });

      expect(result.id).toBe(instance.id);
      expect(result.highlight).toBe(false);
    });

    it("should preserve isPrivate when updating without sending isPrivate", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const instance = await createTestEventInstance(ao.id, {
        isPrivate: true,
      });
      if (!instance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.crupdate({
        id: instance.id,
        orgId: ao.id,
        name: `Renamed ${uniqueId()}`,
        startDate: instance.startDate,
      });

      expect(result.id).toBe(instance.id);
      expect(result.isPrivate).toBe(true);
    });

    it("should allow explicitly making a private instance public", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const instance = await createTestEventInstance(ao.id, {
        isPrivate: true,
      });
      if (!instance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.crupdate({
        id: instance.id,
        orgId: ao.id,
        name: instance.name,
        startDate: instance.startDate,
        isPrivate: false,
      });

      expect(result.id).toBe(instance.id);
      expect(result.isPrivate).toBe(false);
    });

    it("should default highlight and isPrivate to false on create", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const client = createTestClient();
      const result = await client.eventInstance.crupdate({
        orgId: ao.id,
        name: `Created ${uniqueId()}`,
        startDate: new Date().toISOString().split("T")[0]!,
      });

      if (result.id) {
        createdEventInstanceIds.push(result.id);
      }

      expect(result.highlight).toBe(false);
      expect(result.isPrivate).toBe(false);
    });

    it("should clear startTime when null is sent", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const eventInstance = await createTestEventInstance(ao.id, {
        startTime: "0530",
        endTime: "0615",
      });
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.crupdate({
        id: eventInstance.id,
        orgId: ao.id,
        startDate: eventInstance.startDate,
        startTime: null,
      });

      expect(result.startTime).toBeNull();
      // Only the cleared field is affected.
      expect(result.endTime).toBe("0615");
    });

    it("should clear endTime when null is sent", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const eventInstance = await createTestEventInstance(ao.id, {
        startTime: "0530",
        endTime: "0615",
      });
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.crupdate({
        id: eventInstance.id,
        orgId: ao.id,
        startDate: eventInstance.startDate,
        endTime: null,
      });

      expect(result.endTime).toBeNull();
      expect(result.startTime).toBe("0530");
    });

    it("should clear both times when both are sent as null", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const eventInstance = await createTestEventInstance(ao.id, {
        startTime: "0530",
        endTime: "0615",
      });
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.crupdate({
        id: eventInstance.id,
        orgId: ao.id,
        startDate: eventInstance.startDate,
        startTime: null,
        endTime: null,
      });

      expect(result.startTime).toBeNull();
      expect(result.endTime).toBeNull();
    });

    it("should preserve times when they are omitted", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const eventInstance = await createTestEventInstance(ao.id, {
        startTime: "0530",
        endTime: "0615",
      });
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.crupdate({
        id: eventInstance.id,
        name: `Updated Event ${uniqueId()}`,
        orgId: ao.id,
        startDate: eventInstance.startDate,
      });

      expect(result.startTime).toBe("0530");
      expect(result.endTime).toBe("0615");
    });

    // The join-table branches of crupdate: presence of the key decides whether
    // the association is rewritten, mirroring the startTime/endTime cases above.
    it("should clear the event type association when eventTypeIds is empty, and preserve it when omitted", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const eventType = await createTestEventType();
      if (!eventType) throw new Error("Failed to create event type");

      const instance = await createTestEventInstance(ao.id);
      if (!instance) throw new Error("Failed to create event instance");

      const client = createTestClient();

      const readAssociations = async () =>
        db
          .select({
            eventTypeId: schema.eventInstancesXEventTypes.eventTypeId,
          })
          .from(schema.eventInstancesXEventTypes)
          .where(
            eq(schema.eventInstancesXEventTypes.eventInstanceId, instance.id),
          );

      // Set the association.
      await client.eventInstance.crupdate({
        id: instance.id,
        orgId: ao.id,
        startDate: instance.startDate,
        eventTypeIds: [eventType.id],
      });
      expect(await readAssociations()).toEqual([{ eventTypeId: eventType.id }]);

      // Key omitted entirely — the association must survive untouched.
      await client.eventInstance.crupdate({
        id: instance.id,
        orgId: ao.id,
        startDate: instance.startDate,
      });
      expect(await readAssociations()).toEqual([{ eventTypeId: eventType.id }]);

      // An explicit empty array clears it.
      await client.eventInstance.crupdate({
        id: instance.id,
        orgId: ao.id,
        startDate: instance.startDate,
        eventTypeIds: [],
      });
      expect(await readAssociations()).toEqual([]);
    });

    it("should link every event type in eventTypeIds, replacing what was there", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const first = await createTestEventType();
      const second = await createTestEventType();
      const third = await createTestEventType();
      if (!first || !second || !third)
        throw new Error("Failed to create event types");

      const instance = await createTestEventInstance(ao.id);
      if (!instance) throw new Error("Failed to create event instance");

      const client = createTestClient();

      const readAssociations = async () => {
        const rows = await db
          .select({
            eventTypeId: schema.eventInstancesXEventTypes.eventTypeId,
          })
          .from(schema.eventInstancesXEventTypes)
          .where(
            eq(schema.eventInstancesXEventTypes.eventInstanceId, instance.id),
          );
        // The join table has no inherent order, so compare as a set.
        return rows.map((r) => r.eventTypeId).sort((a, b) => a - b);
      };

      await client.eventInstance.crupdate({
        id: instance.id,
        orgId: ao.id,
        startDate: instance.startDate,
        eventTypeIds: [first.id, second.id],
      });
      expect(await readAssociations()).toEqual(
        [first.id, second.id].sort((a, b) => a - b),
      );

      // A new list replaces the old one wholesale rather than adding to it.
      await client.eventInstance.crupdate({
        id: instance.id,
        orgId: ao.id,
        startDate: instance.startDate,
        eventTypeIds: [third.id],
      });
      expect(await readAssociations()).toEqual([third.id]);

      // Repeats in the payload would break the join table's primary key.
      await client.eventInstance.crupdate({
        id: instance.id,
        orgId: ao.id,
        startDate: instance.startDate,
        eventTypeIds: [first.id, first.id],
      });
      expect(await readAssociations()).toEqual([first.id]);

      // An empty array is a deliberate clear, not an untouched field.
      await client.eventInstance.crupdate({
        id: instance.id,
        orgId: ao.id,
        startDate: instance.startDate,
        eventTypeIds: [],
      });
      expect(await readAssociations()).toEqual([]);
    });

    // Regression: the Slackbot — the only production writer of event instances
    // before the admin UI existed — posts the singular `eventTypeId`. When
    // `eventTypeIds` replaced it, zod stripped the unknown key and every
    // Slackbot-created instance landed with no event type at all.
    it("should honour the legacy singular eventTypeId", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const first = await createTestEventType();
      const second = await createTestEventType();
      if (!first || !second) throw new Error("Failed to create event types");

      const client = createTestClient();

      const readAssociations = async (instanceId: number) =>
        (
          await db
            .select({
              eventTypeId: schema.eventInstancesXEventTypes.eventTypeId,
            })
            .from(schema.eventInstancesXEventTypes)
            .where(
              eq(schema.eventInstancesXEventTypes.eventInstanceId, instanceId),
            )
        ).map((row) => row.eventTypeId);

      // Create the way the Slackbot does: singular id, no `eventTypeIds`.
      const created = await client.eventInstance.crupdate({
        name: `Legacy Event ${uniqueId()}`,
        orgId: ao.id,
        startDate: "2030-01-07",
        startTime: "0530",
        endTime: "0615",
        eventTypeId: first.id,
      });
      const instanceId = created.id;
      expect(await readAssociations(instanceId)).toEqual([first.id]);

      // A legacy update replaces the association.
      await client.eventInstance.crupdate({
        id: instanceId,
        orgId: ao.id,
        startDate: created.startDate,
        eventTypeId: second.id,
      });
      expect(await readAssociations(instanceId)).toEqual([second.id]);

      // The Slackbot sends `eventTypeId: 0` when it has no event type to send.
      // That is "not provided", not "clear it" — 0 is not a valid FK.
      await client.eventInstance.crupdate({
        id: instanceId,
        orgId: ao.id,
        startDate: created.startDate,
        eventTypeId: 0,
      });
      expect(await readAssociations(instanceId)).toEqual([second.id]);

      // `eventTypeIds` wins when a client sends both.
      await client.eventInstance.crupdate({
        id: instanceId,
        orgId: ao.id,
        startDate: created.startDate,
        eventTypeId: second.id,
        eventTypeIds: [first.id],
      });
      expect(await readAssociations(instanceId)).toEqual([first.id]);
    });

    // The association is rewritten as DELETE-then-INSERT, and the event tag is
    // written after it. The trigger makes the tag's insert fail once the event
    // types are already cleared. Without a surrounding transaction the caller
    // would lose the association although the save failed.
    it("should roll back the event type association when a later write fails", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const eventType = await createTestEventType();
      if (!eventType) throw new Error("Failed to create event type");

      const eventTag = await createTestEventTag();
      if (!eventTag) throw new Error("Failed to create event tag");

      const instance = await createTestEventInstance(ao.id);
      if (!instance) throw new Error("Failed to create event instance");

      const client = createTestClient();

      await client.eventInstance.crupdate({
        id: instance.id,
        orgId: ao.id,
        startDate: instance.startDate,
        eventTypeIds: [eventType.id],
      });

      try {
        await db.execute(sql`
          CREATE OR REPLACE FUNCTION event_instance_test_fail_tag() RETURNS trigger LANGUAGE plpgsql AS
          $$ BEGIN RAISE EXCEPTION 'event tag insert failed'; END $$`);
        await db.execute(sql`
          CREATE TRIGGER fail_tag BEFORE INSERT ON event_tags_x_event_instances
          FOR EACH ROW EXECUTE FUNCTION event_instance_test_fail_tag()`);
        await expect(
          client.eventInstance.crupdate({
            id: instance.id,
            orgId: ao.id,
            startDate: instance.startDate,
            eventTypeIds: [],
            eventTagId: eventTag.id,
          }),
        ).rejects.toMatchObject({
          cause: { message: "event tag insert failed" },
        });
      } finally {
        await db.execute(
          sql`DROP FUNCTION IF EXISTS event_instance_test_fail_tag() CASCADE`,
        );
      }

      const associations = await db
        .select({
          eventTypeId: schema.eventInstancesXEventTypes.eventTypeId,
        })
        .from(schema.eventInstancesXEventTypes)
        .where(
          eq(schema.eventInstancesXEventTypes.eventInstanceId, instance.id),
        );

      // Still the original association, not an empty set.
      expect(associations).toEqual([{ eventTypeId: eventType.id }]);
    });

    it("should create event instance with seriesException", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const client = createTestClient();
      const result = await client.eventInstance.crupdate({
        name: `Event With Exception ${uniqueId()}`,
        orgId: ao.id,
        startDate: new Date().toISOString().split("T")[0]!,
        seriesException: "different-time",
      });

      expect(result).toBeDefined();
      expect(result.seriesException).toBe("different-time");

      if (result.id) {
        createdEventInstanceIds.push(result.id);
      }
    });

    it("should update seriesException on existing event instance", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const eventInstance = await createTestEventInstance(ao.id, {
        seriesException: "closed",
      });
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.crupdate({
        id: eventInstance.id,
        orgId: ao.id,
        startDate: eventInstance.startDate,
        seriesException: "miscellaneous",
      });

      expect(result.id).toBe(eventInstance.id);
      expect(result.seriesException).toBe("miscellaneous");
    });

    it("should create event instance with event type", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      // Create an event type
      const [eventType] = await db
        .insert(schema.eventTypes)
        .values({
          name: `Test Event Type ${uniqueId()}`,
          eventCategory: "first_f",
          isActive: true,
        })
        .returning();

      if (eventType) {
        createdEventTypeIds.push(eventType.id);
      }

      if (!eventType) throw new Error("Failed to create event type");

      const client = createTestClient();
      const result = await client.eventInstance.crupdate({
        name: `Event With Type ${uniqueId()}`,
        orgId: ao.id,
        startDate: new Date().toISOString().split("T")[0]!,
        eventTypeIds: [eventType.id],
      });

      expect(result).toBeDefined();

      if (result.id) {
        createdEventInstanceIds.push(result.id);

        // Verify event type was linked
        const [linkRecord] = await db
          .select()
          .from(schema.eventInstancesXEventTypes)
          .where(
            eq(schema.eventInstancesXEventTypes.eventInstanceId, result.id),
          );

        expect(linkRecord).toBeDefined();
        expect(linkRecord?.eventTypeId).toBe(eventType.id);
      }
    });

    it("should clear event type when eventTypeIds is empty", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const eventInstance = await createTestEventInstance(ao.id);
      const eventType = await createTestEventType();
      if (!eventInstance || !eventType)
        throw new Error("Failed to create event instance or event type");

      await db.insert(schema.eventInstancesXEventTypes).values({
        eventInstanceId: eventInstance.id,
        eventTypeId: eventType.id,
      });

      const client = createTestClient();
      await client.eventInstance.crupdate({
        id: eventInstance.id,
        orgId: ao.id,
        startDate: eventInstance.startDate,
        eventTypeIds: [],
      });

      const linkRecords = await db
        .select()
        .from(schema.eventInstancesXEventTypes)
        .where(
          eq(
            schema.eventInstancesXEventTypes.eventInstanceId,
            eventInstance.id,
          ),
        );

      expect(linkRecords).toHaveLength(0);
    });

    it("should preserve event type when eventTypeIds is omitted", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const eventInstance = await createTestEventInstance(ao.id);
      const eventType = await createTestEventType();
      if (!eventInstance || !eventType)
        throw new Error("Failed to create event instance or event type");

      await db.insert(schema.eventInstancesXEventTypes).values({
        eventInstanceId: eventInstance.id,
        eventTypeId: eventType.id,
      });

      const client = createTestClient();
      await client.eventInstance.crupdate({
        id: eventInstance.id,
        name: `Updated Event ${uniqueId()}`,
        orgId: ao.id,
        startDate: eventInstance.startDate,
      });

      const linkRecords = await db
        .select()
        .from(schema.eventInstancesXEventTypes)
        .where(
          eq(
            schema.eventInstancesXEventTypes.eventInstanceId,
            eventInstance.id,
          ),
        );

      expect(linkRecords).toHaveLength(1);
      expect(linkRecords[0]?.eventTypeId).toBe(eventType.id);
    });

    it("should replace event type when a different eventTypeIds is sent", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const eventInstance = await createTestEventInstance(ao.id);
      const original = await createTestEventType();
      const replacement = await createTestEventType();
      if (!eventInstance || !original || !replacement)
        throw new Error("Failed to create event instance or event types");

      await db.insert(schema.eventInstancesXEventTypes).values({
        eventInstanceId: eventInstance.id,
        eventTypeId: original.id,
      });

      const client = createTestClient();
      await client.eventInstance.crupdate({
        id: eventInstance.id,
        orgId: ao.id,
        startDate: eventInstance.startDate,
        eventTypeIds: [replacement.id],
      });

      const linkRecords = await db
        .select()
        .from(schema.eventInstancesXEventTypes)
        .where(
          eq(
            schema.eventInstancesXEventTypes.eventInstanceId,
            eventInstance.id,
          ),
        );

      expect(linkRecords).toHaveLength(1);
      expect(linkRecords[0]?.eventTypeId).toBe(replacement.id);
    });

    it("should create event instance with event tag", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const eventTag = await createTestEventTag();
      if (!eventTag) throw new Error("Failed to create event tag");

      const client = createTestClient();
      const result = await client.eventInstance.crupdate({
        name: `Event With Tag ${uniqueId()}`,
        orgId: ao.id,
        startDate: new Date().toISOString().split("T")[0]!,
        eventTagId: eventTag.id,
      });

      expect(result).toBeDefined();

      if (result.id) {
        createdEventInstanceIds.push(result.id);

        const [linkRecord] = await db
          .select()
          .from(schema.eventTagsXEventInstances)
          .where(
            eq(schema.eventTagsXEventInstances.eventInstanceId, result.id),
          );

        expect(linkRecord).toBeDefined();
        expect(linkRecord?.eventTagId).toBe(eventTag.id);
      }
    });

    it("should clear event tag when eventTagId is null", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const eventInstance = await createTestEventInstance(ao.id);
      const eventTag = await createTestEventTag();
      if (!eventInstance || !eventTag)
        throw new Error("Failed to create event instance or event tag");

      await db.insert(schema.eventTagsXEventInstances).values({
        eventInstanceId: eventInstance.id,
        eventTagId: eventTag.id,
      });

      const client = createTestClient();
      await client.eventInstance.crupdate({
        id: eventInstance.id,
        orgId: ao.id,
        startDate: eventInstance.startDate,
        eventTagId: null,
      });

      const linkRecords = await db
        .select()
        .from(schema.eventTagsXEventInstances)
        .where(
          eq(schema.eventTagsXEventInstances.eventInstanceId, eventInstance.id),
        );

      expect(linkRecords).toHaveLength(0);
    });

    it("should preserve event tag when eventTagId is omitted", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const eventInstance = await createTestEventInstance(ao.id);
      const eventTag = await createTestEventTag();
      if (!eventInstance || !eventTag)
        throw new Error("Failed to create event instance or event tag");

      await db.insert(schema.eventTagsXEventInstances).values({
        eventInstanceId: eventInstance.id,
        eventTagId: eventTag.id,
      });

      const client = createTestClient();
      await client.eventInstance.crupdate({
        id: eventInstance.id,
        name: `Updated Event ${uniqueId()}`,
        orgId: ao.id,
        startDate: eventInstance.startDate,
      });

      const linkRecords = await db
        .select()
        .from(schema.eventTagsXEventInstances)
        .where(
          eq(schema.eventTagsXEventInstances.eventInstanceId, eventInstance.id),
        );

      expect(linkRecords).toHaveLength(1);
      expect(linkRecords[0]?.eventTagId).toBe(eventTag.id);
    });

    it("should default isActive/highlight/isPrivate when creating a new event instance", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");

      const client = createTestClient();
      const result = await client.eventInstance.crupdate({
        name: `New Event ${uniqueId()}`,
        orgId: ao.id,
        startDate: new Date().toISOString().split("T")[0]!,
      });

      expect(result).toBeDefined();
      expect(result.isActive).toBe(true);
      expect(result.highlight).toBe(false);
      expect(result.isPrivate).toBe(false);

      if (result.id) {
        createdEventInstanceIds.push(result.id);
      }
    });

    it("should preserve isActive/highlight/isPrivate when omitted on update", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance)
        throw new Error("Failed to create test event instance");

      // Push the row to non-default values so a silent reset is detectable.
      await db
        .update(schema.eventInstances)
        .set({ isActive: false, highlight: true, isPrivate: true })
        .where(eq(schema.eventInstances.id, eventInstance.id));

      const client = createTestClient();
      const updatedName = `Partially Updated Event ${uniqueId()}`;
      const result = await client.eventInstance.crupdate({
        id: eventInstance.id,
        name: updatedName,
        orgId: ao.id,
        startDate: eventInstance.startDate,
      });

      expect(result.name).toBe(updatedName);
      expect(result.isActive).toBe(false);
      expect(result.highlight).toBe(true);
      expect(result.isPrivate).toBe(true);
    });

    it("should update isActive/highlight/isPrivate when explicitly provided", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.crupdate({
        id: eventInstance.id,
        orgId: ao.id,
        startDate: eventInstance.startDate,
        isActive: false,
        highlight: true,
        isPrivate: true,
      });

      expect(result.isActive).toBe(false);
      expect(result.highlight).toBe(true);
      expect(result.isPrivate).toBe(true);
    });

    it("should apply explicit isActive/highlight/isPrivate on create, not just the insert defaults", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) {
        throw new Error("Failed to create test region");
      }

      const ao = await createTestAO(region.id);
      if (!ao) {
        throw new Error("Failed to create test AO");
      }

      const client = createTestClient();
      const result = await client.eventInstance.crupdate({
        name: `New Event ${uniqueId()}`,
        orgId: ao.id,
        startDate: new Date().toISOString().split("T")[0]!,
        isActive: false,
        highlight: true,
        isPrivate: true,
      });

      expect(result).toBeDefined();
      expect(result.isActive).toBe(false);
      expect(result.highlight).toBe(true);
      expect(result.isPrivate).toBe(true);

      if (result.id) {
        createdEventInstanceIds.push(result.id);
      }
    });

    it("should require editor role", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      // Create session without editor role for this AO
      const noPermSession = {
        id: 999,
        email: "noperm@example.com",
        user: {
          id: "999",
          email: "noperm@example.com",
          name: "No Permission User",
          roles: [],
        },
        roles: [],
        expires: new Date(Date.now() + 1000 * 60 * 60 * 24).toISOString(),
      };
      await mockAuthWithSession(noPermSession);

      const client = createTestClient();

      await expect(
        client.eventInstance.crupdate({
          name: `Unauthorized Event ${uniqueId()}`,
          orgId: ao.id,
          startDate: new Date().toISOString().split("T")[0]!,
        }),
      ).rejects.toThrow();
    });

    it("should reject cross-org update even when editor of submitted orgId", async () => {
      const adminSession = await createAdminSession();
      await mockAuthWithSession(adminSession);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const aoA = await createTestAO(region.id);
      if (!aoA) throw new Error("Failed to create AO A");
      const aoB = await createTestAO(region.id);
      if (!aoB) throw new Error("Failed to create AO B");

      const instance = await createTestEventInstance(aoA.id);
      if (!instance) throw new Error("Failed to create event instance");

      // Editor only has permission on aoB, not aoA
      const editorBSession = {
        id: 500,
        email: "editor-b@example.com",
        user: {
          id: "500",
          email: "editor-b@example.com",
          name: "Editor B",
          roles: [
            { orgId: aoB.id, orgName: aoB.name, roleName: "editor" as const },
          ],
        },
        roles: [
          { orgId: aoB.id, orgName: aoB.name, roleName: "editor" as const },
        ],
        expires: new Date(Date.now() + 86_400_000).toISOString(),
      };
      await mockAuthWithSession(editorBSession);

      const client = createTestClient();
      await expect(
        client.eventInstance.crupdate({
          id: instance.id,
          orgId: aoB.id,
          name: `Hijacked ${uniqueId()}`,
          startDate: instance.startDate,
        }),
      ).rejects.toThrow(/not authorized to update/i);
      const pointer = () =>
        db
          .select({
            preblastTs: schema.eventInstances.preblastTs,
            meta: schema.eventInstances.meta,
          })
          .from(schema.eventInstances)
          .where(eq(schema.eventInstances.id, instance.id));
      const before = await pointer();
      expect(before).toHaveLength(1);
      await expect(
        client.slack.savePreblast({
          eventInstanceId: instance.id,
          channelId: "COTHER",
          ts: "1700000000.000100",
        }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(await pointer()).toEqual(before);
    });

    it("should reject move when editor lacks role on destination org", async () => {
      const adminSession = await createAdminSession();
      await mockAuthWithSession(adminSession);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const aoA = await createTestAO(region.id);
      if (!aoA) throw new Error("Failed to create AO A");
      const aoB = await createTestAO(region.id);
      if (!aoB) throw new Error("Failed to create AO B");

      const instance = await createTestEventInstance(aoA.id);
      if (!instance) throw new Error("Failed to create event instance");

      // Editor has role on aoA only — authorized to update but not to move to aoB
      const editorASession = {
        id: 501,
        email: "editor-a@example.com",
        user: {
          id: "501",
          email: "editor-a@example.com",
          name: "Editor A",
          roles: [
            { orgId: aoA.id, orgName: aoA.name, roleName: "editor" as const },
          ],
        },
        roles: [
          { orgId: aoA.id, orgName: aoA.name, roleName: "editor" as const },
        ],
        expires: new Date(Date.now() + 86_400_000).toISOString(),
      };
      await mockAuthWithSession(editorASession);

      const client = createTestClient();
      await expect(
        client.eventInstance.crupdate({
          id: instance.id,
          orgId: aoB.id,
          name: instance.name,
          startDate: instance.startDate,
        }),
      ).rejects.toThrow(/not authorized to move/i);
    });

    // The happy-path counterpart to the two rejections above. `orgId` reaches
    // the update through the same `...eventData` spread as every other field,
    // so excluding it from the upsert's `set` — or applying it on create only —
    // would leave every other test in this block passing while instances stayed
    // stuck at their old org.
    it("should move the instance when the editor has the role on both orgs", async () => {
      const adminSession = await createAdminSession();
      await mockAuthWithSession(adminSession);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const aoA = await createTestAO(region.id);
      if (!aoA) throw new Error("Failed to create AO A");
      const aoB = await createTestAO(region.id);
      if (!aoB) throw new Error("Failed to create AO B");

      const instance = await createTestEventInstance(aoA.id);
      if (!instance) throw new Error("Failed to create event instance");

      const editorBothRoles = [
        { orgId: aoA.id, orgName: aoA.name, roleName: "editor" as const },
        { orgId: aoB.id, orgName: aoB.name, roleName: "editor" as const },
      ];
      const editorBothSession = {
        id: 503,
        email: "editor-both@example.com",
        user: {
          id: "503",
          email: "editor-both@example.com",
          name: "Editor Both",
          roles: editorBothRoles,
        },
        roles: editorBothRoles,
        expires: new Date(Date.now() + 86_400_000).toISOString(),
      };
      await mockAuthWithSession(editorBothSession);

      const client = createTestClient();
      const movedName = `Moved To B ${uniqueId()}`;
      const result = await client.eventInstance.crupdate({
        id: instance.id,
        orgId: aoB.id,
        name: movedName,
        startDate: instance.startDate,
      });

      // Moved in place — not recreated under the destination org.
      expect(result.id).toBe(instance.id);
      expect(result.orgId).toBe(aoB.id);
      expect(result.name).toBe(movedName);

      // Read the row back so the assertion does not depend on the handler
      // echoing its own input.
      const [persisted] = await db
        .select({
          orgId: schema.eventInstances.orgId,
          name: schema.eventInstances.name,
        })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.id, instance.id));

      expect(persisted?.orgId).toBe(aoB.id);
      expect(persisted?.name).toBe(movedName);
    });

    // `seriesId` decides which series a map pin reads its status from, so it is
    // a write against the *series'* org — not only against the org named in
    // `orgId`, which the three checks above already cover. Without this an
    // editor of any org could file a "closed" exception against a stranger's
    // series and grey out their pin, with the row sitting in their own admin
    // table where the affected region could never find it.
    it("should reject linking a new instance to a series in an org the editor has no role on", async () => {
      const adminSession = await createAdminSession();
      await mockAuthWithSession(adminSession);

      // Separate regions, so no shared ancestor grants the editor a role on
      // the victim org through the hierarchy walk.
      const regionA = await createTestRegion();
      if (!regionA) throw new Error("Failed to create region A");
      const regionB = await createTestRegion();
      if (!regionB) throw new Error("Failed to create region B");

      const aoA = await createTestAO(regionA.id);
      if (!aoA) throw new Error("Failed to create AO A");
      const aoB = await createTestAO(regionB.id);
      if (!aoB) throw new Error("Failed to create AO B");

      const victimSeries = await createTestSeriesEvent(aoB.id);
      if (!victimSeries) throw new Error("Failed to create series");

      const editorARoles = [
        { orgId: aoA.id, orgName: aoA.name, roleName: "editor" as const },
      ];
      const editorASession = {
        id: 510,
        email: "editor-a-series@example.com",
        user: {
          id: "510",
          email: "editor-a-series@example.com",
          name: "Editor A",
          roles: editorARoles,
        },
        roles: editorARoles,
        expires: new Date(Date.now() + 86_400_000).toISOString(),
      };
      await mockAuthWithSession(editorASession);

      const client = createTestClient();
      await expect(
        client.eventInstance.crupdate({
          // A legitimate org for this editor — every orgId-based check passes.
          orgId: aoA.id,
          seriesId: victimSeries.id,
          seriesException: "closed",
          name: `Hijack ${uniqueId()}`,
          startDate: new Date().toISOString().split("T")[0]!,
        }),
      ).rejects.toThrow(/not authorized to link/i);

      // Nothing was written under the victim's series.
      const rows = await db
        .select({ id: schema.eventInstances.id })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, victimSeries.id));
      expect(rows).toHaveLength(0);
    });

    it("should reject repointing an existing instance to a series in an unauthorized org", async () => {
      const adminSession = await createAdminSession();
      await mockAuthWithSession(adminSession);

      const regionA = await createTestRegion();
      if (!regionA) throw new Error("Failed to create region A");
      const regionB = await createTestRegion();
      if (!regionB) throw new Error("Failed to create region B");

      const aoA = await createTestAO(regionA.id);
      if (!aoA) throw new Error("Failed to create AO A");
      const aoB = await createTestAO(regionB.id);
      if (!aoB) throw new Error("Failed to create AO B");

      const victimSeries = await createTestSeriesEvent(aoB.id);
      if (!victimSeries) throw new Error("Failed to create series");

      const instance = await createTestEventInstance(aoA.id);
      if (!instance) throw new Error("Failed to create event instance");

      const editorARoles = [
        { orgId: aoA.id, orgName: aoA.name, roleName: "editor" as const },
      ];
      const editorASession = {
        id: 511,
        email: "editor-a-repoint@example.com",
        user: {
          id: "511",
          email: "editor-a-repoint@example.com",
          name: "Editor A",
          roles: editorARoles,
        },
        roles: editorARoles,
        expires: new Date(Date.now() + 86_400_000).toISOString(),
      };
      await mockAuthWithSession(editorASession);

      const client = createTestClient();
      await expect(
        client.eventInstance.crupdate({
          id: instance.id,
          orgId: aoA.id,
          seriesId: victimSeries.id,
          seriesException: "closed",
          name: instance.name,
          startDate: instance.startDate,
        }),
      ).rejects.toThrow(/not authorized to link/i);

      const [persisted] = await db
        .select({ seriesId: schema.eventInstances.seriesId })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.id, instance.id));
      expect(persisted?.seriesId).toBeNull();
    });

    // The counterpart the check must not break: a temporary AO change files an
    // occurrence under a sibling AO while it keeps pointing at the original
    // series, so the two orgIds legitimately differ. Authorizing by role on the
    // series' org (rather than requiring orgId equality) keeps this working.
    it("should allow linking to a sibling AO's series when the editor's role covers both", async () => {
      const adminSession = await createAdminSession();
      await mockAuthWithSession(adminSession);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const aoA = await createTestAO(region.id);
      if (!aoA) throw new Error("Failed to create AO A");
      const aoB = await createTestAO(region.id);
      if (!aoB) throw new Error("Failed to create AO B");

      const series = await createTestSeriesEvent(aoB.id);
      if (!series) throw new Error("Failed to create series");

      // Role held at the region, which is an ancestor of both AOs.
      const regionEditorRoles = [
        {
          orgId: region.id,
          orgName: region.name,
          roleName: "editor" as const,
        },
      ];
      const regionEditorSession = {
        id: 512,
        email: "editor-region@example.com",
        user: {
          id: "512",
          email: "editor-region@example.com",
          name: "Region Editor",
          roles: regionEditorRoles,
        },
        roles: regionEditorRoles,
        expires: new Date(Date.now() + 86_400_000).toISOString(),
      };
      await mockAuthWithSession(regionEditorSession);

      const client = createTestClient();
      const result = await client.eventInstance.crupdate({
        orgId: aoA.id,
        seriesId: series.id,
        seriesException: "closed",
        name: `Temporary AO Change ${uniqueId()}`,
        startDate: new Date().toISOString().split("T")[0]!,
      });
      createdEventInstanceIds.push(result.id);

      expect(result.orgId).toBe(aoA.id);
      expect(result.seriesId).toBe(series.id);
    });

    // Only a *change* to seriesId is authorized. An instance whose link a
    // region-level admin already established must stay editable by an
    // AO-scoped editor, or routine edits (a backblast, a name) would start
    // failing on every cross-AO instance.
    it("should allow editing other fields without re-authorizing an unchanged series link", async () => {
      const adminSession = await createAdminSession();
      await mockAuthWithSession(adminSession);

      const regionA = await createTestRegion();
      if (!regionA) throw new Error("Failed to create region A");
      const regionB = await createTestRegion();
      if (!regionB) throw new Error("Failed to create region B");

      const aoA = await createTestAO(regionA.id);
      if (!aoA) throw new Error("Failed to create AO A");
      const aoB = await createTestAO(regionB.id);
      if (!aoB) throw new Error("Failed to create AO B");

      const series = await createTestSeriesEvent(aoB.id);
      if (!series) throw new Error("Failed to create series");

      const instance = await createTestEventInstance(aoA.id);
      if (!instance) throw new Error("Failed to create event instance");
      await db
        .update(schema.eventInstances)
        .set({ seriesId: series.id })
        .where(eq(schema.eventInstances.id, instance.id));

      const editorARoles = [
        { orgId: aoA.id, orgName: aoA.name, roleName: "editor" as const },
      ];
      const editorASession = {
        id: 513,
        email: "editor-a-unchanged@example.com",
        user: {
          id: "513",
          email: "editor-a-unchanged@example.com",
          name: "Editor A",
          roles: editorARoles,
        },
        roles: editorARoles,
        expires: new Date(Date.now() + 86_400_000).toISOString(),
      };
      await mockAuthWithSession(editorASession);

      const client = createTestClient();
      const renamed = `Renamed ${uniqueId()}`;
      const result = await client.eventInstance.crupdate({
        id: instance.id,
        orgId: aoA.id,
        seriesId: series.id,
        name: renamed,
        startDate: instance.startDate,
      });

      expect(result.name).toBe(renamed);
      expect(result.seriesId).toBe(series.id);
    });

    it("should allow in-place update by editor of the owning org", async () => {
      const adminSession = await createAdminSession();
      await mockAuthWithSession(adminSession);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const instance = await createTestEventInstance(ao.id);
      if (!instance) throw new Error("Failed to create event instance");

      const editorSession = {
        id: 502,
        email: "editor-own@example.com",
        user: {
          id: "502",
          email: "editor-own@example.com",
          name: "Editor Owner",
          roles: [
            { orgId: ao.id, orgName: ao.name, roleName: "editor" as const },
          ],
        },
        roles: [
          { orgId: ao.id, orgName: ao.name, roleName: "editor" as const },
        ],
        expires: new Date(Date.now() + 86_400_000).toISOString(),
      };
      await mockAuthWithSession(editorSession);

      const client = createTestClient();
      const updatedName = `Updated In Place ${uniqueId()}`;
      const result = await client.eventInstance.crupdate({
        id: instance.id,
        orgId: ao.id,
        name: updatedName,
        startDate: instance.startDate,
      });

      expect(result.id).toBe(instance.id);
      expect(result.name).toBe(updatedName);
    });

    it("should throw NOT_FOUND when updating a nonexistent id", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const client = createTestClient();
      await expect(
        client.eventInstance.crupdate({
          id: 999_999_999,
          orgId: 1,
          name: `Ghost ${uniqueId()}`,
          startDate: new Date().toISOString().split("T")[0]!,
        }),
      ).rejects.toThrow(/not found/i);
    });
  });

  describe("delete", () => {
    it("should delete event instance with admin role", async () => {
      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      // Create session with admin role on the AO org
      const session = {
        id: 1,
        email: "admin@example.com",
        user: {
          id: "1",
          email: "admin@example.com",
          name: "Admin",
          roles: [
            {
              orgId: ao.id,
              orgName: ao.name,
              roleName: "admin" as const,
            },
          ],
        },
        roles: [
          {
            orgId: ao.id,
            orgName: ao.name,
            roleName: "admin" as const,
          },
        ],
        expires: new Date(Date.now() + 1000 * 60 * 60 * 24).toISOString(),
      };
      await mockAuthWithSession(session);

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) throw new Error("Failed to create event instance");

      // Keep in cleanup list since soft delete still leaves the record
      const client = createTestClient();
      const result = await client.eventInstance.delete({
        id: eventInstance.id,
      });

      expect(result).toEqual({ eventInstanceId: eventInstance.id });

      // Verify soft deletion (isActive = false)
      const [deleted] = await db
        .select()
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.id, eventInstance.id));

      expect(deleted?.isActive).toBe(false);
    });

    // Deactivation is a soft delete: the same `isActive: false` write an editor
    // can already make through `crupdate`'s Status field. The admin console's
    // event-instances page is editor-gated, so an admin-only gate here would
    // only break its "Deactivate" button for its primary audience.
    it("should deactivate event instance with editor role on the org", async () => {
      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      await mockAuthWithSession(
        createEditorSession({ orgId: ao.id, orgName: ao.name }),
      );

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      const result = await client.eventInstance.delete({
        id: eventInstance.id,
      });

      expect(result).toEqual({ eventInstanceId: eventInstance.id });

      const [deleted] = await db
        .select()
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.id, eventInstance.id));

      expect(deleted?.isActive).toBe(false);
    });

    it("should reject deactivation from a session with no role on the org", async () => {
      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const otherRegion = await createTestRegion();
      if (!otherRegion) throw new Error("Failed to create other region");

      await mockAuthWithSession(
        createEditorSession({
          orgId: otherRegion.id,
          orgName: otherRegion.name,
        }),
      );

      const eventInstance = await createTestEventInstance(ao.id);
      if (!eventInstance) throw new Error("Failed to create event instance");

      const client = createTestClient();
      await expect(
        client.eventInstance.delete({ id: eventInstance.id }),
      ).rejects.toThrow();

      const [untouched] = await db
        .select()
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.id, eventInstance.id));

      expect(untouched?.isActive).toBe(true);
    });

    it("should throw NOT_FOUND for non-existent event instance", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const client = createTestClient();

      await expect(
        client.eventInstance.delete({
          id: 999999,
        }),
      ).rejects.toThrow();
    });
  });

  describe("sorting", () => {
    it("should sort by start date ascending", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      // Create events with different dates
      const today = new Date();
      const tomorrow = new Date(today);
      tomorrow.setDate(tomorrow.getDate() + 1);

      await createTestEventInstance(ao.id, {
        startDate: tomorrow.toISOString().split("T")[0]!,
      });
      await createTestEventInstance(ao.id, {
        startDate: today.toISOString().split("T")[0]!,
      });

      const client = createTestClient();
      const result = await client.eventInstance.all({
        aoOrgId: ao.id,
        sorting: [{ id: "startDate", desc: false }],
        pageIndex: 0,
        pageSize: 10,
      });

      if (result.eventInstances.length >= 2) {
        const dates = result.eventInstances.map((e) => e.startDate);
        // Should be sorted ascending
        for (let i = 1; i < dates.length; i++) {
          expect(dates[i]! >= dates[i - 1]!).toBe(true);
        }
      }
    });

    it("should sort by start date descending", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      // Create events with different dates
      const today = new Date();
      const tomorrow = new Date(today);
      tomorrow.setDate(tomorrow.getDate() + 1);

      await createTestEventInstance(ao.id, {
        startDate: today.toISOString().split("T")[0]!,
      });
      await createTestEventInstance(ao.id, {
        startDate: tomorrow.toISOString().split("T")[0]!,
      });

      const client = createTestClient();
      const result = await client.eventInstance.all({
        aoOrgId: ao.id,
        sorting: [{ id: "startDate", desc: true }],
        pageIndex: 0,
        pageSize: 10,
      });

      if (result.eventInstances.length >= 2) {
        const dates = result.eventInstances.map((e) => e.startDate);
        // Should be sorted descending
        for (let i = 1; i < dates.length; i++) {
          expect(dates[i]! <= dates[i - 1]!).toBe(true);
        }
      }
    });

    // The cases below deliberately order the sort column *opposite* to
    // startDate. An id the router doesn't map falls through to sorting by
    // startDate, which would return the reverse of what each test expects.
    it("should sort by end date, not fall back to start date", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const dayAfter = (days: number) => {
        const date = new Date();
        date.setDate(date.getDate() + days);
        return date.toISOString().split("T")[0]!;
      };

      const first = await createTestEventInstance(ao.id, {
        startDate: dayAfter(10),
        endDate: dayAfter(40),
      });
      const second = await createTestEventInstance(ao.id, {
        startDate: dayAfter(20),
        endDate: dayAfter(30),
      });
      const third = await createTestEventInstance(ao.id, {
        startDate: dayAfter(30),
        endDate: dayAfter(20),
      });
      if (!first || !second || !third) {
        throw new Error("Failed to create event instances");
      }

      const client = createTestClient();
      const result = await client.eventInstance.all({
        aoOrgId: ao.id,
        sorting: [{ id: "endDate", desc: false }],
        pageIndex: 0,
        pageSize: 50,
      });

      expect(result.eventInstances.map((e) => e.id)).toEqual([
        third.id,
        second.id,
        first.id,
      ]);
    });

    it("should sort by AO name, not fall back to start date", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const suffix = uniqueId();
      const firstAlphabetically = await createTestAO(
        region.id,
        undefined,
        `AAA AO ${suffix}`,
      );
      const lastAlphabetically = await createTestAO(
        region.id,
        undefined,
        `ZZZ AO ${suffix}`,
      );
      if (!firstAlphabetically || !lastAlphabetically) {
        throw new Error("Failed to create AOs");
      }

      const dayAfter = (days: number) => {
        const date = new Date();
        date.setDate(date.getDate() + days);
        return date.toISOString().split("T")[0]!;
      };

      // The alphabetically-first AO gets the *later* start date.
      const inAaa = await createTestEventInstance(firstAlphabetically.id, {
        startDate: dayAfter(30),
      });
      const inZzz = await createTestEventInstance(lastAlphabetically.id, {
        startDate: dayAfter(10),
      });
      if (!inAaa || !inZzz) {
        throw new Error("Failed to create event instances");
      }

      const client = createTestClient();
      const result = await client.eventInstance.all({
        regionOrgId: region.id,
        sorting: [{ id: "aoName", desc: false }],
        pageIndex: 0,
        pageSize: 50,
      });

      expect(result.eventInstances.map((e) => e.id)).toEqual([
        inAaa.id,
        inZzz.id,
      ]);
    });

    it("should sort by location name, not fall back to start date", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const suffix = uniqueId();
      const firstAlphabetically = await createTestLocation(region.id, {
        name: `AAA Location ${suffix}`,
      });
      const lastAlphabetically = await createTestLocation(region.id, {
        name: `ZZZ Location ${suffix}`,
      });
      if (!firstAlphabetically || !lastAlphabetically) {
        throw new Error("Failed to create locations");
      }

      const dayAfter = (days: number) => {
        const date = new Date();
        date.setDate(date.getDate() + days);
        return date.toISOString().split("T")[0]!;
      };

      // The alphabetically-first location gets the later start date.
      const atAaa = await createTestEventInstance(ao.id, {
        locationId: firstAlphabetically.id,
        startDate: dayAfter(30),
      });
      const atZzz = await createTestEventInstance(ao.id, {
        locationId: lastAlphabetically.id,
        startDate: dayAfter(10),
      });
      if (!atAaa || !atZzz) {
        throw new Error("Failed to create event instances");
      }

      const client = createTestClient();
      const result = await client.eventInstance.all({
        aoOrgId: ao.id,
        sorting: [{ id: "location", desc: false }],
        pageIndex: 0,
        pageSize: 50,
      });

      expect(result.eventInstances.map((e) => e.id)).toEqual([
        atAaa.id,
        atZzz.id,
      ]);
    });

    it("should sort by status, not fall back to start date", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create AO");

      const dayAfter = (days: number) => {
        const date = new Date();
        date.setDate(date.getDate() + days);
        return date.toISOString().split("T")[0]!;
      };

      // The inactive instance gets the later start date, so a fall-through to
      // startDate would put the active one first.
      const active = await createTestEventInstance(ao.id, {
        startDate: dayAfter(10),
        isActive: true,
      });
      const inactive = await createTestEventInstance(ao.id, {
        startDate: dayAfter(30),
        isActive: false,
      });
      if (!active || !inactive) {
        throw new Error("Failed to create event instances");
      }

      const client = createTestClient();
      const result = await client.eventInstance.all({
        aoOrgId: ao.id,
        statuses: ["active", "inactive"],
        sorting: [{ id: "isActive", desc: false }],
        pageIndex: 0,
        pageSize: 50,
      });

      expect(result.eventInstances.map((e) => e.id)).toEqual([
        inactive.id,
        active.id,
      ]);
    });

    // The table sends `sorting: []` until a column header is clicked, so the
    // empty-array case is the one users actually see on first load.
    it.each([
      ["omitted", undefined],
      ["an empty array", [] as { id: string; desc: boolean }[]],
    ])(
      "should default to start date, then name, then id when sorting is %s",
      async (_label, sorting) => {
        const session = await createAdminSession();
        await mockAuthWithSession(session);

        const region = await createTestRegion();
        if (!region) throw new Error("Failed to create region");

        const ao = await createTestAO(region.id);
        if (!ao) throw new Error("Failed to create AO");

        const dayAfter = (days: number) => {
          const date = new Date();
          date.setDate(date.getDate() + days);
          return date.toISOString().split("T")[0]!;
        };

        // Created in reverse of the expected order, and the inactive instance
        // sorts into the middle: status must not influence the default sort.
        const lateDate = await createTestEventInstance(ao.id, {
          startDate: dayAfter(30),
          name: "Aardvark",
        });
        const earlyNameZ = await createTestEventInstance(ao.id, {
          startDate: dayAfter(10),
          name: "Zulu",
          isActive: false,
        });
        const earlyNameA = await createTestEventInstance(ao.id, {
          startDate: dayAfter(10),
          name: "Alpha",
        });
        if (!lateDate || !earlyNameZ || !earlyNameA) {
          throw new Error("Failed to create event instances");
        }

        const client = createTestClient();
        const result = await client.eventInstance.all({
          aoOrgId: ao.id,
          statuses: ["active", "inactive"],
          sorting,
          pageIndex: 0,
          pageSize: 50,
        });

        expect(result.eventInstances.map((e) => e.id)).toEqual([
          earlyNameA.id,
          earlyNameZ.id,
          lateDate.id,
        ]);
      },
    );
  });

  // Q and Co-Q are found from the attendance record's type; a PAX record is
  // never a Q, even on the same event.
  describe("Q lookups", () => {
    const qLookupUserIds: number[] = [];
    const qLookupEventInstanceIds: number[] = [];

    // Runs before the outer afterAll, so attendance goes before its users.
    afterAll(async () => {
      for (const eventInstanceId of qLookupEventInstanceIds) {
        await db
          .delete(schema.attendance)
          .where(eq(schema.attendance.eventInstanceId, eventInstanceId));
      }
      for (const userId of qLookupUserIds) {
        await cleanup.user(userId);
      }
    });

    const daysFromToday = (days: number) => {
      const date = new Date();
      date.setUTCDate(date.getUTCDate() + days);
      return date.toISOString().split("T")[0]!;
    };

    const createRegionWithAo = async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region!.id);
      return { region: region!, ao: ao! };
    };

    const createUser = async () => {
      const [user] = await db
        .insert(schema.users)
        .values({
          email: `q-lookup-${uniqueId()}@example.com`,
          f3Name: `QLookup ${uniqueId()}`,
        })
        .returning();
      qLookupUserIds.push(user!.id);
      return user!;
    };

    const createInstance = async (orgId: number, startDate: string) => {
      const instance = await createTestEventInstance(orgId, { startDate });
      qLookupEventInstanceIds.push(instance!.id);
      return instance!;
    };

    // Attendance of the given type, planned unless isPlanned is false.
    const attend = async (
      eventInstanceId: number,
      userId: number,
      attendanceType: AttendanceType,
      isPlanned = true,
    ) => {
      await db
        .insert(schema.attendance)
        .values({ eventInstanceId, userId, isPlanned, attendanceType });
    };

    // One event with a Q, a Co-Q and a PAX.
    const createStaffedEvent = async (orgId: number, startDate: string) => {
      const instance = await createInstance(orgId, startDate);
      const q = await createUser();
      const coQ = await createUser();
      const pax = await createUser();
      await attend(instance.id, q.id, "q");
      await attend(instance.id, coQ.id, "co_q");
      await attend(instance.id, pax.id, "pax");
      return { instance, q, coQ, pax };
    };

    it("getUpcomingQs returns events where the user is Q or Co-Q, not PAX", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { region, ao } = await createRegionWithAo();
      const { instance, q, coQ, pax } = await createStaffedEvent(
        ao.id,
        daysFromToday(7),
      );
      const client = createTestClient();

      for (const user of [q, coQ]) {
        const result = await client.eventInstance.getUpcomingQs({
          userId: user.id,
          regionOrgId: region.id,
        });
        expect(result.eventInstances.map((e) => e.id)).toEqual([instance.id]);
      }
      const paxResult = await client.eventInstance.getUpcomingQs({
        userId: pax.id,
        regionOrgId: region.id,
      });
      expect(paxResult.eventInstances).toEqual([]);
    });

    it("getPastQs returns events where the user was Q or Co-Q, not PAX", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { region, ao } = await createRegionWithAo();
      const { instance, q, coQ, pax } = await createStaffedEvent(
        ao.id,
        daysFromToday(-7),
      );
      const client = createTestClient();

      for (const user of [q, coQ]) {
        const result = await client.eventInstance.getPastQs({
          userId: user.id,
          regionOrgId: region.id,
        });
        expect(result.eventInstances.map((e) => e.id)).toEqual([instance.id]);
      }
      const paxResult = await client.eventInstance.getPastQs({
        userId: pax.id,
        regionOrgId: region.id,
      });
      expect(paxResult.eventInstances).toEqual([]);
    });

    it("getEventsWithoutQ returns only events with no planned Q or Co-Q", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { region, ao } = await createRegionWithAo();
      const past = daysFromToday(-3);
      const withQ = await createInstance(ao.id, past);
      const withCoQ = await createInstance(ao.id, past);
      const paxOnly = await createInstance(ao.id, past);
      const empty = await createInstance(ao.id, past);
      // Its only Q is actual (backblast) attendance, so it has no planned Q.
      const actualQOnly = await createInstance(ao.id, past);
      await attend(withQ.id, (await createUser()).id, "q");
      await attend(withCoQ.id, (await createUser()).id, "co_q");
      await attend(paxOnly.id, (await createUser()).id, "pax");
      await attend(actualQOnly.id, (await createUser()).id, "q", false);

      const client = createTestClient();
      const result = await client.eventInstance.getEventsWithoutQ({
        regionOrgId: region.id,
      });

      expect(result.eventInstances.map((e) => e.id).sort()).toEqual(
        [paxOnly.id, empty.id, actualQOnly.id].sort(),
      );
    });

    it("calendarHomeSchedule reports planned Qs and whether the user is Q", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { region, ao } = await createRegionWithAo();
      const startDate = daysFromToday(5);
      const staffed = await createStaffedEvent(ao.id, startDate);
      const unstaffed = await createInstance(ao.id, startDate);
      const client = createTestClient();
      const plannedQNames = [staffed.q.f3Name, staffed.coQ.f3Name].sort();

      // Without attendance filters (the limit-first query)
      const asQ = await client.eventInstance.calendarHomeSchedule({
        userId: staffed.q.id,
        regionOrgId: region.id,
        startDate,
      });
      const staffedRow = asQ.events.find((e) => e.id === staffed.instance.id);
      expect(staffedRow?.plannedQs?.split(", ").sort()).toEqual(plannedQNames);
      expect(staffedRow?.userIsQ).toBe(true);
      expect(
        asQ.events.find((e) => e.id === unstaffed.id)?.plannedQs,
      ).toBeNull();

      const asPax = await client.eventInstance.calendarHomeSchedule({
        userId: staffed.pax.id,
        regionOrgId: region.id,
        startDate,
      });
      expect(
        asPax.events.find((e) => e.id === staffed.instance.id)?.userIsQ,
      ).toBe(false);

      // With an attendance filter (the filter-first query)
      const mine = await client.eventInstance.calendarHomeSchedule({
        userId: staffed.coQ.id,
        regionOrgId: region.id,
        startDate,
        onlyUserEvents: true,
      });
      expect(mine.events.map((e) => e.id)).toEqual([staffed.instance.id]);
      expect(mine.events[0]?.userIsQ).toBe(true);
      expect(mine.events[0]?.plannedQs?.split(", ").sort()).toEqual(
        plannedQNames,
      );

      const openQ = await client.eventInstance.calendarHomeSchedule({
        userId: staffed.pax.id,
        regionOrgId: region.id,
        startDate,
        openQOnly: true,
      });
      expect(openQ.events.map((e) => e.id)).toEqual([unstaffed.id]);
    });

    it("calendarHomeSchedule treats an event whose Q has no F3 name as staffed", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { region, ao } = await createRegionWithAo();
      const startDate = daysFromToday(5);
      const namelessQEvent = await createInstance(ao.id, startDate);
      const [namelessQ] = await db
        .insert(schema.users)
        .values({ email: `q-lookup-${uniqueId()}@example.com`, f3Name: null })
        .returning();
      qLookupUserIds.push(namelessQ!.id);
      await attend(namelessQEvent.id, namelessQ!.id, "q");
      // A profile can also save an empty F3 name.
      const emptyNameQEvent = await createInstance(ao.id, startDate);
      const [emptyNameQ] = await db
        .insert(schema.users)
        .values({ email: `q-lookup-${uniqueId()}@example.com`, f3Name: "" })
        .returning();
      qLookupUserIds.push(emptyNameQ!.id);
      await attend(emptyNameQEvent.id, emptyNameQ!.id, "q");
      const open = await createInstance(ao.id, startDate);

      const result =
        await createTestClient().eventInstance.calendarHomeSchedule({
          regionOrgId: region.id,
          startDate,
          openQOnly: true,
        });

      expect(result.events.map((e) => e.id)).toEqual([open.id]);

      // The names agree with the filter: a nameless Q still fills the slot.
      const all = await createTestClient().eventInstance.calendarHomeSchedule({
        regionOrgId: region.id,
        startDate,
      });
      for (const event of [namelessQEvent, emptyNameQEvent]) {
        expect(all.events.find((e) => e.id === event.id)?.plannedQs).toBe(
          "Unnamed",
        );
      }
    });

    it("calendarHomeSchedule counts only planned attendance", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { region, ao } = await createRegionWithAo();
      const startDate = daysFromToday(5);
      // Its only Q is actual (backblast) attendance, so it has no planned Q.
      const actualQOnly = await createInstance(ao.id, startDate);
      const user = await createUser();
      await attend(actualQOnly.id, user.id, "q", false);
      const client = createTestClient();

      const openQ = await client.eventInstance.calendarHomeSchedule({
        regionOrgId: region.id,
        startDate,
        openQOnly: true,
      });
      expect(openQ.events.map((e) => e.id)).toEqual([actualQOnly.id]);

      const mine = await client.eventInstance.calendarHomeSchedule({
        userId: user.id,
        regionOrgId: region.id,
        startDate,
        onlyUserEvents: true,
      });
      expect(mine.events).toEqual([]);

      const all = await client.eventInstance.calendarHomeSchedule({
        userId: user.id,
        regionOrgId: region.id,
        startDate,
      });
      const row = all.events.find((e) => e.id === actualQOnly.id);
      expect(row?.userAttending).toBe(false);
      expect(row?.userIsQ).toBe(false);
    });

    it("calendarHomeSchedule rejects onlyUserEvents without userId from a signed-in caller", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { region } = await createRegionWithAo();

      await expect(
        createTestClient().eventInstance.calendarHomeSchedule({
          regionOrgId: region.id,
          onlyUserEvents: true,
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    });

    it("calendarHomeSchedule fills the page when attendance filters skip many events", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { region, ao } = await createRegionWithAo();
      const startDate = daysFromToday(5);
      const pax = await createUser();
      // Six staffed events come first in schedule order (same date, lower
      // ids), so a query that reads only a few rows past the limit before
      // filtering would find no open event and none of the PAX's events.
      for (let i = 0; i < 6; i++) {
        await createStaffedEvent(ao.id, startDate);
      }
      const open = await createInstance(ao.id, startDate);
      await attend(open.id, pax.id, "pax");
      const client = createTestClient();

      const openQ = await client.eventInstance.calendarHomeSchedule({
        regionOrgId: region.id,
        startDate,
        openQOnly: true,
        limit: 1,
      });
      expect(openQ.events.map((e) => e.id)).toEqual([open.id]);

      const mine = await client.eventInstance.calendarHomeSchedule({
        userId: pax.id,
        regionOrgId: region.id,
        startDate,
        onlyUserEvents: true,
        limit: 1,
      });
      expect(mine.events.map((e) => e.id)).toEqual([open.id]);
      expect(mine.events[0]?.userAttending).toBe(true);
    });

    it("calendarHomeSchedule filters by event type but lists every type of a matching event", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { region, ao } = await createRegionWithAo();
      const startDate = daysFromToday(5);
      // Created in reverse name order, so ids alone would list them wrongly.
      const [ruck, bootcamp] = await db
        .insert(schema.eventTypes)
        .values(
          ["Ruck", "Bootcamp"].map((name) => ({
            name: `${name} ${uniqueId()}`,
            eventCategory: "first_f" as const,
          })),
        )
        .returning();
      createdEventTypeIds.push(ruck!.id, bootcamp!.id);
      const both = await createInstance(ao.id, startDate);
      const ruckOnly = await createInstance(ao.id, startDate);
      await db.insert(schema.eventInstancesXEventTypes).values([
        // Linked in reverse name order too.
        { eventInstanceId: both.id, eventTypeId: ruck!.id },
        { eventInstanceId: both.id, eventTypeId: bootcamp!.id },
        { eventInstanceId: ruckOnly.id, eventTypeId: ruck!.id },
      ]);
      const client = createTestClient();

      for (const filters of [{}, { openQOnly: true }]) {
        const result = await client.eventInstance.calendarHomeSchedule({
          regionOrgId: region.id,
          startDate,
          eventTypeIds: [bootcamp!.id],
          ...filters,
        });
        expect(result.events.map((e) => e.id)).toEqual([both.id]);
        // Sorted by name.
        expect(result.events[0]?.eventTypes.map((type) => type.id)).toEqual([
          bootcamp!.id,
          ruck!.id,
        ]);
      }
    });
  });
});
