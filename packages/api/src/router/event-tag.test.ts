/**
 * Tests for Event Tag Router endpoints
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

import { eq, schema, sql } from "@acme/db";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  cleanup,
  createAdminSession,
  createTestClient,
  db,
  getOrCreateF3NationOrg,
  mockAuthWithSession,
  uniqueId,
} from "../__tests__/test-utils";

describe("Event Tag Router", () => {
  // Track created resources for cleanup
  const createdEventTagIds: number[] = [];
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
    // Clean up in reverse order
    for (const eventTagId of createdEventTagIds.reverse()) {
      try {
        // First delete any event tag links
        await db
          .delete(schema.eventTagsXEventInstances)
          .where(eq(schema.eventTagsXEventInstances.eventTagId, eventTagId));
        await db
          .delete(schema.eventTagsXEvents)
          .where(eq(schema.eventTagsXEvents.eventTagId, eventTagId));
        // Then delete the event tag
        await db
          .delete(schema.eventTags)
          .where(eq(schema.eventTags.id, eventTagId));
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

  // Helper to create a test region
  const createTestRegion = async () => {
    const nationOrg = await getOrCreateF3NationOrg();
    const [region] = await db
      .insert(schema.orgs)
      .values({
        name: `Test Region ${uniqueId()}`,
        orgType: "region",
        parentId: nationOrg.id,
        isActive: true,
      })
      .returning();

    if (region) {
      createdOrgIds.push(region.id);
    }
    return region;
  };

  // Helper to create a test event tag
  const createTestEventTag = async (options?: {
    name?: string;
    specificOrgId?: number | null;
    isActive?: boolean;
  }) => {
    const [eventTag] = await db
      .insert(schema.eventTags)
      .values({
        name: options?.name ?? `Test Event Tag ${uniqueId()}`,
        specificOrgId: options?.specificOrgId ?? null,
        isActive: options?.isActive ?? true,
        color: "#FF0000",
      })
      .returning();

    if (eventTag) {
      createdEventTagIds.push(eventTag.id);
    }
    return eventTag;
  };

  describe("all", () => {
    it("provides stable pagination for tied values and preserves sort precedence", async () => {
      await mockAuthWithSession(await createAdminSession());
      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");
      const prefix = `Pagination ${uniqueId()}`;
      const tags = await db
        .insert(schema.eventTags)
        .values(
          Array.from({ length: 40 }, (_, index) => ({
            name: `${prefix} ${index % 2 ? "Alpha" : "Zulu"}`,
            specificOrgId: region.id,
            isActive: true,
            color: "#FF0000",
          })),
        )
        .returning({ id: schema.eventTags.id, name: schema.eventTags.name });
      createdEventTagIds.push(...tags.map((tag) => tag.id));
      // Move a tied tuple so physical row order cannot stand in for ID order.
      await db
        .update(schema.eventTags)
        .set({ name: sql`${schema.eventTags.name}` })
        .where(eq(schema.eventTags.id, tags[0]!.id));

      const byId = [...tags].sort((a, b) => a.id - b.id);
      const cases: {
        sorting: { id: string; desc: boolean }[] | undefined;
        expected: number[];
      }[] = [
        { sorting: [], expected: byId.map((tag) => tag.id) },
        {
          sorting: undefined,
          expected: byId.map((tag) => tag.id).reverse(),
        },
        {
          sorting: [
            { id: "specificOrgName", desc: false },
            { id: "id", desc: true },
          ],
          expected: byId.map((tag) => tag.id).reverse(),
        },
      ];
      for (const desc of [false, true]) {
        for (const id of ["specificOrgName", "name"]) {
          cases.push({
            sorting: [{ id, desc }],
            expected: [...byId]
              .sort((a, b) =>
                id === "specificOrgName"
                  ? 0
                  : (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) *
                    (desc ? -1 : 1),
              )
              .map((tag) => tag.id),
          });
        }
      }

      const client = createTestClient();
      for (const { sorting, expected } of cases) {
        for (const pageSize of [5, 7]) {
          const paged: number[] = [];
          for (
            let pageIndex = 0;
            pageIndex < Math.ceil(40 / pageSize);
            pageIndex++
          ) {
            const page = await client.eventTag.all({
              searchTerm: prefix,
              sorting,
              pageIndex,
              pageSize,
            });
            expect(page.totalCount).toBe(40);
            paged.push(...page.eventTags.map((tag) => tag.id));
          }
          const context = `eventTag.all sorting=${JSON.stringify(sorting)}, pageSize=${pageSize}`;
          expect
            .soft({ context, ids: paged })
            .toEqual({ context, ids: expected });
          expect.soft({ context, uniqueCount: new Set(paged).size }).toEqual({
            context,
            uniqueCount: 40,
          });
        }
      }
    });

    it("should return a list of event tags", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const client = createTestClient();
      const result = await client.eventTag.all({
        pageIndex: 0,
        pageSize: 10,
      });

      expect(result).toHaveProperty("eventTags");
      expect(result).toHaveProperty("totalCount");
      expect(Array.isArray(result.eventTags)).toBe(true);
    });

    it("should paginate results correctly", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");
      const tagIds: number[] = [];
      for (let i = 0; i < 4; i++) {
        const tag = await createTestEventTag({ specificOrgId: region.id });
        if (!tag) throw new Error("Failed to create test event tag");
        tagIds.push(tag.id);
      }

      const client = createTestClient();
      const onlyThisRegion = {
        orgIds: [region.id],
        ignoreNationEventTags: true,
      };
      const page1 = await client.eventTag.all({
        ...onlyThisRegion,
        pageIndex: 0,
        pageSize: 2,
      });

      const page2 = await client.eventTag.all({
        ...onlyThisRegion,
        pageIndex: 1,
        pageSize: 2,
      });

      // Without a sort, the newest event tag comes first.
      const newestFirst = [...tagIds].reverse();
      expect(page1.eventTags.map((et) => et.id)).toEqual(
        newestFirst.slice(0, 2),
      );
      expect(page2.eventTags.map((et) => et.id)).toEqual(newestFirst.slice(2));
      expect(page1.totalCount).toBe(4);
      expect(page2.totalCount).toBe(4);
    });

    it("applies a LIMIT when pageSize is supplied without pageIndex", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      for (let i = 0; i < 3; i++) {
        await createTestEventTag({ name: `Limit Test ${uniqueId()}` });
      }

      const client = createTestClient();
      const result = await client.eventTag.all({ pageSize: 2 });

      // Hard equality, not toBeLessThanOrEqual — an empty array would
      // satisfy a <= assertion even if pageSize-alone silently returned
      // everything, exactly the bug this pagination fix exists to catch.
      expect(result.eventTags.length).toBe(2);
      expect(result.totalCount).toBeGreaterThan(2);
    });

    it("should search by name", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const uniqueName = `SearchableEventTag ${uniqueId()}`;
      const eventTag = await createTestEventTag({ name: uniqueName });

      const client = createTestClient();
      const result = await client.eventTag.all({
        searchTerm: "SearchableEventTag",
        pageIndex: 0,
        pageSize: 10,
      });

      // Results should include our created event tag
      const found = result.eventTags.some((et) => et.id === eventTag?.id);
      expect(found).toBe(true);
    });

    it("should filter by org", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) return;

      // Create an event tag for this region
      const eventTag = await createTestEventTag({
        specificOrgId: region.id,
      });

      const client = createTestClient();
      const result = await client.eventTag.all({
        orgIds: [region.id],
        pageIndex: 0,
        pageSize: 10,
      });

      // Should include our created event tag
      const found = result.eventTags.some((et) => et.id === eventTag?.id);
      expect(found).toBe(true);
    });

    it("should include nation-wide event tags by default", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) return;

      // Create a nation-wide event tag (no specificOrgId)
      const nationEventTag = await createTestEventTag({
        name: `Nation Event Tag ${uniqueId()}`,
        specificOrgId: null,
      });

      const client = createTestClient();
      const result = await client.eventTag.all({
        orgIds: [region.id],
        pageIndex: 0,
        pageSize: 100,
      });

      // Should include nation-wide event tag
      const found = result.eventTags.some((et) => et.id === nationEventTag?.id);
      expect(found).toBe(true);
    });

    it("should exclude nation-wide event tags when ignoreNationEventTags is true", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) return;

      // Create a region-specific event tag
      const regionEventTag = await createTestEventTag({
        name: `Region Event Tag ${uniqueId()}`,
        specificOrgId: region.id,
      });

      // Create a nation-wide event tag
      const nationEventTag = await createTestEventTag({
        name: `Nation Event Tag ${uniqueId()}`,
        specificOrgId: null,
      });

      const client = createTestClient();
      const result = await client.eventTag.all({
        orgIds: [region.id],
        ignoreNationEventTags: true,
        pageIndex: 0,
        pageSize: 100,
      });

      // Should include region-specific event tag
      const foundRegionTag = result.eventTags.some(
        (et) => et.id === regionEventTag?.id,
      );
      expect(foundRegionTag).toBe(true);

      // Should NOT include nation-wide event tag
      const foundNationTag = result.eventTags.some(
        (et) => et.id === nationEventTag?.id,
      );
      expect(foundNationTag).toBe(false);
    });

    it("should filter by status", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const client = createTestClient();
      const activeResult = await client.eventTag.all({
        statuses: ["active"],
        pageIndex: 0,
        pageSize: 10,
      });

      expect(activeResult.eventTags.every((et) => et.isActive === true)).toBe(
        true,
      );
    });
  });

  describe("byId", () => {
    it("should return event tag by ID", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const eventTag = await createTestEventTag();
      if (!eventTag) return;

      const client = createTestClient();
      const result = await client.eventTag.byId({
        id: eventTag.id,
      });

      expect(result).toHaveProperty("eventTag");
      expect(result.eventTag).not.toBeNull();
      expect(result.eventTag.id).toBe(eventTag.id);
    });

    it("should throw NOT_FOUND for non-existent event tag", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const client = createTestClient();

      await expect(
        client.eventTag.byId({
          id: 999999,
        }),
      ).rejects.toThrow();
    });
  });

  describe("byOrgId", () => {
    it("should return event tags for a specific org", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) return;

      // Create an event tag for this org
      const eventTag = await createTestEventTag({
        specificOrgId: region.id,
      });

      const client = createTestClient();
      const result = await client.eventTag.byOrgId({
        orgId: region.id,
      });

      expect(result).toHaveProperty("eventTags");
      expect(Array.isArray(result.eventTags)).toBe(true);

      // Should include our created event tag
      const found = result.eventTags.some((et) => et.id === eventTag?.id);
      expect(found).toBe(true);
    });

    it("should return empty for org with no event tags", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) return;

      const client = createTestClient();
      const result = await client.eventTag.byOrgId({
        orgId: region.id,
      });

      // Should return empty array (no event tags for this specific org)
      expect(result.eventTags).toEqual([]);
    });

    it("should filter by active status", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) return;

      // Create active and inactive event tags
      await createTestEventTag({
        specificOrgId: region.id,
        isActive: true,
      });

      await createTestEventTag({
        specificOrgId: region.id,
        isActive: false,
      });

      const client = createTestClient();
      const result = await client.eventTag.byOrgId({
        orgId: region.id,
        isActive: true,
      });

      // All returned should be active
      expect(result.eventTags.every((et) => et.isActive === true)).toBe(true);
    });
  });

  describe("crupdate", () => {
    it("should create a new event tag for nation", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const client = createTestClient();
      const eventTagName = `Test Event Tag ${uniqueId()}`;

      const result = await client.eventTag.crupdate({
        name: eventTagName,
        color: "#00FF00",
        isActive: true,
      });

      expect(result).toHaveProperty("eventTag");
      expect(Array.isArray(result.eventTag)).toBe(true);
      expect(result.eventTag.length).toBeGreaterThan(0);

      const created = result.eventTag[0];
      if (!created) throw new Error("Failed to create event tag");
      createdEventTagIds.push(created.id);
      expect(created.name).toBe(eventTagName);
    });

    it("should create event tag for a specific org", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");

      const client = createTestClient();
      const eventTagName = `Org Specific Event Tag ${uniqueId()}`;

      const result = await client.eventTag.crupdate({
        name: eventTagName,
        color: "#0000FF",
        specificOrgId: region.id,
        isActive: true,
      });

      expect(result).toHaveProperty("eventTag");
      expect(Array.isArray(result.eventTag)).toBe(true);

      const created = result.eventTag[0];
      if (!created) throw new Error("Failed to create event tag");
      createdEventTagIds.push(created.id);
      expect(created.name).toBe(eventTagName);
      expect(created.specificOrgId).toBe(region.id);
    });

    it("should update an existing event tag", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const eventTag = await createTestEventTag();
      if (!eventTag) return;

      const client = createTestClient();
      const updatedName = `Updated Event Tag ${uniqueId()}`;

      const result = await client.eventTag.crupdate({
        id: eventTag.id,
        name: updatedName,
        color: "#FFFF00",
        isActive: true,
      });

      expect(result).toHaveProperty("eventTag");
      expect(Array.isArray(result.eventTag)).toBe(true);

      const updated = result.eventTag[0];
      expect(updated?.id).toBe(eventTag.id);
      expect(updated?.name).toBe(updatedName);
    });
  });

  describe("delete", () => {
    it("should soft delete event tag for nation admin", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const eventTag = await createTestEventTag();
      if (!eventTag) return;

      const client = createTestClient();
      await client.eventTag.delete({
        id: eventTag.id,
      });

      // Verify soft deletion (isActive should be false)
      const [deleted] = await db
        .select()
        .from(schema.eventTags)
        .where(eq(schema.eventTags.id, eventTag.id));

      expect(deleted).toBeDefined();
      expect(deleted?.isActive).toBe(false);
    });

    it("should silently succeed for non-existent event tag", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const client = createTestClient();

      // The delete endpoint doesn't throw for non-existent records
      // It just silently updates nothing, and still returns the requested
      // id - locking in that contract now that delete has a real .output().
      await expect(
        client.eventTag.delete({
          id: 999999,
        }),
      ).resolves.toEqual({ eventTagId: 999999 });
    });
  });

  describe("sorting", () => {
    it("should sort by name", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      // Insertion order matches neither direction of the name sort, so ID order
      // can't pass for name order.
      const prefix = `Sort ${uniqueId()}`;
      for (const suffix of ["B", "A", "C"]) {
        await createTestEventTag({ name: `${prefix} ${suffix}` });
      }

      const client = createTestClient();
      const result = await client.eventTag.all({
        searchTerm: prefix,
        sorting: [{ id: "name", desc: false }],
        pageIndex: 0,
        pageSize: 100,
      });

      expect(result.eventTags.map((et) => et.name)).toEqual([
        `${prefix} A`,
        `${prefix} B`,
        `${prefix} C`,
      ]);
    });
  });
});
