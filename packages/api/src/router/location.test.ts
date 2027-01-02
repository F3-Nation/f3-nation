/**
 * Tests for Location Router endpoints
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
import { LAST_ANNUAL_REVIEW_REQUIRED_MESSAGE } from "@acme/validators";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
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

describe("Location Router", () => {
  // Track created locations for cleanup
  const createdLocationIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdEventIds: number[] = [];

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
    // Clean up events first -- they reference locations via a FK.
    for (const eventId of createdEventIds.reverse()) {
      try {
        await cleanup.event(eventId);
      } catch {
        // Ignore errors during cleanup
      }
    }
    // Clean up all created locations in reverse order
    for (const locationId of createdLocationIds.reverse()) {
      try {
        await cleanup.location(locationId);
      } catch {
        // Ignore errors during cleanup
      }
    }
    // Clean up created orgs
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

  // Helper to create a test AO under a region
  const createTestAO = async (regionId: number) => {
    const [ao] = await db
      .insert(schema.orgs)
      .values({
        name: `Test AO ${uniqueId()}`,
        orgType: "ao",
        parentId: regionId,
        isActive: true,
      })
      .returning();

    if (ao) {
      createdOrgIds.push(ao.id);
    }
    return ao;
  };

  describe("all", () => {
    it("preserves IDs and addresses for same-named locations across status filters", async ({
      onTestFinished,
    }) => {
      await mockAuthWithSession(await createAdminSession());
      const nation = await getOrCreateF3NationOrg();
      const [region] = await db
        .insert(schema.orgs)
        .values({
          name: `Shared location region ${uniqueId()}`,
          orgType: "region",
          parentId: nation.id,
          isActive: true,
        })
        .returning();
      if (!region) throw new Error("Failed to create test region");
      onTestFinished(async () => {
        await db
          .delete(schema.locations)
          .where(eq(schema.locations.orgId, region.id));
        await cleanup.org(region.id);
      });
      const name = `Shared location ${uniqueId()}`;
      const locations = await db
        .insert(schema.locations)
        .values([
          {
            name,
            orgId: region.id,
            isActive: true,
            addressStreet: "100 Demo Park Road",
            addressStreet2: "North entrance",
            addressCity: "Charlotte",
            addressState: "NC",
            addressZip: "28201",
            addressCountry: "US",
          },
          {
            name,
            orgId: region.id,
            isActive: false,
            addressStreet: "200 Demo School Road",
          },
        ])
        .returning();
      const client = createTestClient();
      for (const statuses of [
        ["active"],
        ["inactive"],
        ["active", "inactive"],
      ] as const) {
        const result = await client.location.all({
          regionIds: [region.id],
          statuses: [...statuses],
          sorting: [],
        });
        const expected = locations
          .filter((location) =>
            statuses.some(
              (status) => (status === "active") === location.isActive,
            ),
          )
          .map((location) => ({
            id: location.id,
            locationName: name,
            isActive: location.isActive,
            addressStreet: location.addressStreet,
            addressStreet2: location.addressStreet2,
            addressCity: location.addressCity,
            addressState: location.addressState,
            addressZip: location.addressZip,
            addressCountry: location.addressCountry,
          }));
        expect(result.totalCount).toBe(expected.length);
        expect(result.locations).toMatchObject(expected);
      }
    });

    it("pages tied sort values without repeats or omissions and preserves sort precedence", async () => {
      await mockAuthWithSession(await createAdminSession());
      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");
      const prefix = `Pagination ${uniqueId()}`;
      const locations = await db
        .insert(schema.locations)
        .values(
          Array.from({ length: 40 }, (_, index) => ({
            name: `${prefix} ${index % 2 ? "Alpha" : "Zulu"}`,
            orgId: region.id,
            isActive: true,
            latitude: 35.5,
            longitude: -80.5,
          })),
        )
        .returning({ id: schema.locations.id, name: schema.locations.name });
      createdLocationIds.push(...locations.map((location) => location.id));
      // Move a tied tuple so physical row order cannot stand in for ID order.
      await db
        .update(schema.locations)
        .set({ name: sql`${schema.locations.name}` })
        .where(eq(schema.locations.id, locations[0]!.id));

      const byId = [...locations].sort((a, b) => a.id - b.id);
      const client = createTestClient();
      const unsorted = await client.location.all({
        searchTerm: prefix,
        sorting: [],
        pageSize: 50,
      });
      expect(unsorted.locations.map((location) => location.id)).toEqual(
        byId.map((location) => location.id),
      );
      for (const desc of [false, true]) {
        for (const id of ["regionName", "locationName"]) {
          const expected = [...byId]
            .sort((a, b) =>
              id === "regionName"
                ? 0
                : (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) *
                  (desc ? -1 : 1),
            )
            .map((location) => location.id);
          for (const pageSize of [5, 7]) {
            const paged: number[] = [];
            for (
              let pageIndex = 0;
              pageIndex < Math.ceil(40 / pageSize);
              pageIndex++
            ) {
              const page = await client.location.all({
                searchTerm: prefix,
                sorting: [{ id, desc }],
                pageIndex,
                pageSize,
              });
              expect(page.totalCount).toBe(40);
              paged.push(...page.locations.map((location) => location.id));
            }
            expect(paged).toEqual(expected);
            expect(new Set(paged).size).toBe(40);
          }
        }
      }
      for (const sorting of [
        undefined,
        [
          { id: "regionName", desc: false },
          { id: "id", desc: true },
        ],
      ]) {
        const result = await client.location.all({
          searchTerm: prefix,
          sorting,
          pageSize: 50,
        });
        expect(result.locations.map((location) => location.id)).toEqual(
          byId.map((location) => location.id).reverse(),
        );
      }
    });

    it("should return a list of locations", async () => {
      const client = createTestClient();
      const result = await client.location.all({
        pageIndex: 0,
        pageSize: 10,
      });

      expect(result).toHaveProperty("locations");
      expect(result).toHaveProperty("totalCount");
      expect(Array.isArray(result.locations)).toBe(true);
    });

    it("should paginate results correctly", async () => {
      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");
      const prefix = `Pagination ${uniqueId()}`;
      const locations = await db
        .insert(schema.locations)
        .values(
          Array.from({ length: 3 }, (_, index) => ({
            name: `${prefix} ${index}`,
            orgId: region.id,
            isActive: true,
            latitude: 35.5,
            longitude: -80.5,
          })),
        )
        .returning({ id: schema.locations.id });
      createdLocationIds.push(...locations.map((location) => location.id));

      const client = createTestClient();
      const page = (pageIndex: number) =>
        client.location.all({ searchTerm: prefix, pageIndex, pageSize: 2 });
      const page1 = await page(0);
      const page2 = await page(1);

      expect(page1.totalCount).toBe(3);
      expect(page1.locations).toHaveLength(2);
      expect(page2.locations).toHaveLength(1);
      expect(page1.locations.map((location) => location.id)).not.toContain(
        page2.locations[0]?.id,
      );
    });

    it("should filter by status", async () => {
      const client = createTestClient();
      const activeLocations = await client.location.all({
        statuses: ["active"],
        pageIndex: 0,
        pageSize: 10,
      });

      expect(activeLocations.locations.every((l) => l.isActive === true)).toBe(
        true,
      );
    });

    it("should search by name", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      // Create a test region and location with unique name
      const region = await createTestRegion();
      if (!region) return;

      const uniqueName = `SearchableLocation ${uniqueId()}`;
      const [created] = await db
        .insert(schema.locations)
        .values({
          name: uniqueName,
          orgId: region.id,
          isActive: true,
          latitude: 35.0,
          longitude: -80.0,
        })
        .returning();

      if (created) {
        createdLocationIds.push(created.id);
      }

      const client = createTestClient();
      const result = await client.location.all({
        searchTerm: "SearchableLocation",
        pageIndex: 0,
        pageSize: 10,
      });

      // Results should include our created location
      const found = result.locations.some((l) => l.id === created?.id);
      expect(found).toBe(true);
    });

    it("should filter by region", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) return;

      // Create a location in this region
      const [created] = await db
        .insert(schema.locations)
        .values({
          name: `Region Filter Test ${uniqueId()}`,
          orgId: region.id,
          isActive: true,
          latitude: 35.0,
          longitude: -80.0,
        })
        .returning();

      if (created) {
        createdLocationIds.push(created.id);
      }

      const client = createTestClient();
      const result = await client.location.all({
        regionIds: [region.id],
        pageIndex: 0,
        pageSize: 10,
      });

      // All results should be in the specified region
      expect(result.locations.every((l) => l.regionId === region.id)).toBe(
        true,
      );
    });

    it("returns each location's review date and sorts by it", async () => {
      await mockAuthWithSession(await createAdminSession());
      const region = await createTestRegion();
      if (!region) throw new Error("test region not created");
      const reviews = ["2025-03-01", null, "2024-06-01"];
      const locations = await db
        .insert(schema.locations)
        .values(
          reviews.map((lastAnnualReview) => ({
            name: `Review Sort ${uniqueId()}`,
            orgId: region.id,
            isActive: true,
            lastAnnualReview,
          })),
        )
        .returning({ id: schema.locations.id });
      createdLocationIds.push(...locations.map((location) => location.id));
      const [march, never, june] = locations.map((location) => location.id);

      const list = (desc: boolean) =>
        createTestClient().location.all({
          regionIds: [region.id],
          pageIndex: 0,
          pageSize: 10,
          sorting: [{ id: "lastAnnualReview", desc }],
        });
      const ascending = await list(false);
      const descending = await list(true);

      expect(
        ascending.locations.map((location) => [
          location.id,
          location.lastAnnualReview,
        ]),
      ).toEqual([
        [june, "2024-06-01"],
        [march, "2025-03-01"],
        [never, null],
      ]);
      expect(descending.locations.map((location) => location.id)).toEqual([
        never,
        march,
        june,
      ]);
    });

    it("should hide a location whose only workout is private from anonymous callers, but not from a signed-in caller", async () => {
      // The test harness defaults to a signed-in admin session; a prior
      // test case may have left the auth mock on a specific session too,
      // so explicitly reset to anonymous before the "anonymous" assertions.
      await mockAuthWithSession(null);

      const region = await createTestRegion();
      if (!region) return;
      const ao = await createTestAO(region.id);
      if (!ao) return;

      const [privateOnlyLocation] = await db
        .insert(schema.locations)
        .values({
          name: `Private Only Location ${uniqueId()}`,
          orgId: region.id,
          isActive: true,
          latitude: 35.0,
          longitude: -80.0,
        })
        .returning();
      if (!privateOnlyLocation) return;
      createdLocationIds.push(privateOnlyLocation.id);

      const [privateEvent] = await db
        .insert(schema.events)
        .values({
          name: `Private Workout ${uniqueId()}`,
          orgId: ao.id,
          locationId: privateOnlyLocation.id,
          dayOfWeek: "monday",
          startTime: "0530",
          isActive: true,
          highlight: false,
          startDate: "2026-01-01",
          isPrivate: true,
        })
        .returning();
      if (!privateEvent) return;
      createdEventIds.push(privateEvent.id);

      const [inactiveOnlyLocation] = await db
        .insert(schema.locations)
        .values({
          name: `Inactive Only Location ${uniqueId()}`,
          orgId: region.id,
          isActive: true,
          latitude: 35.0,
          longitude: -80.0,
        })
        .returning();
      if (!inactiveOnlyLocation) return;
      createdLocationIds.push(inactiveOnlyLocation.id);

      const [inactiveEvent] = await db
        .insert(schema.events)
        .values({
          name: `Inactive Workout ${uniqueId()}`,
          orgId: ao.id,
          locationId: inactiveOnlyLocation.id,
          dayOfWeek: "monday",
          startTime: "0530",
          isActive: false,
          highlight: false,
          startDate: "2026-01-01",
          isPrivate: false,
        })
        .returning();
      if (!inactiveEvent) return;
      createdEventIds.push(inactiveEvent.id);

      const anonymousClient = createTestClient();
      const anonymousResult = await anonymousClient.location.all({
        statuses: ["active", "inactive"],
        pageIndex: 0,
        pageSize: 100,
      });
      const anonymousIds = anonymousResult.locations.map((l) => l.id);
      expect(anonymousIds).not.toContain(privateOnlyLocation.id);
      expect(anonymousIds).not.toContain(inactiveOnlyLocation.id);

      const session = await createAdminSession();
      await mockAuthWithSession(session);
      const signedInClient = createTestClient();
      const signedInResult = await signedInClient.location.all({
        statuses: ["active", "inactive"],
        pageIndex: 0,
        pageSize: 100,
      });
      const signedInIds = signedInResult.locations.map((l) => l.id);
      expect(signedInIds).toContain(privateOnlyLocation.id);
      expect(signedInIds).toContain(inactiveOnlyLocation.id);
    });
  });

  describe("byId", () => {
    it("should return a location by ID", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) return;

      // Create a test location
      const [testLocation] = await db
        .insert(schema.locations)
        .values({
          name: `ById Test ${uniqueId()}`,
          orgId: region.id,
          isActive: true,
          latitude: 35.0,
          longitude: -80.0,
        })
        .returning();

      if (!testLocation) return;
      createdLocationIds.push(testLocation.id);

      const client = createTestClient();
      const result = await client.location.byId({
        id: testLocation.id,
      });

      expect(result).toHaveProperty("location");
      expect(result.location).not.toBeNull();
      expect(result.location?.id).toBe(testLocation.id);
    });

    it("should return null for non-existent location", async () => {
      const client = createTestClient();
      const result = await client.location.byId({
        id: 999999,
      });

      expect(result.location).toBeNull();
    });
  });

  describe("crupdate", () => {
    it("should create a new location", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) return;

      // Give the session editor permission on this region
      const editorSession = createEditorSession({
        orgId: region.id,
        orgName: region.name,
      });
      await mockAuthWithSession(editorSession);

      const client = createTestClient();
      const locationName = `Test Location ${uniqueId()}`;

      const result = await client.location.crupdate({
        name: locationName,
        orgId: region.id,
        latitude: 35.5,
        longitude: -80.5,
        addressStreet: "123 Test St",
        addressCity: "Test City",
        addressState: "NC",
        addressZip: "28000",
        addressCountry: "USA",
        isActive: true,
      });

      expect(result).toHaveProperty("location");
      expect(result.location).not.toBeNull();
      expect(result.location?.name).toBe(locationName);

      if (result.location) {
        createdLocationIds.push(result.location.id);
      }
      // A new location counts as reviewed on the UTC day it was created.
      const [stored] = await db
        .select({
          lastAnnualReview: schema.locations.lastAnnualReview,
          created: schema.locations.created,
        })
        .from(schema.locations)
        .where(eq(schema.locations.id, result.location?.id ?? -1));
      expect(stored?.lastAnnualReview).toBeTruthy();
      expect(stored?.lastAnnualReview).toBe(stored?.created.slice(0, 10));
    });

    it("should require orgId", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const client = createTestClient();

      await expect(
        client.location.crupdate({
          name: "No Org Location",
          // @ts-expect-error - undefined is needed for the test
          orgId: undefined,
          latitude: 35.0,
          longitude: -80.0,
          isActive: true,
        }),
      ).rejects.toThrow();
    });

    it("should update an existing location", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) return;

      // Create a location first
      const [testLocation] = await db
        .insert(schema.locations)
        .values({
          name: `Original Location ${uniqueId()}`,
          orgId: region.id,
          isActive: true,
          latitude: 35.0,
          longitude: -80.0,
        })
        .returning();

      if (!testLocation) return;
      createdLocationIds.push(testLocation.id);

      // Give the session editor permission on this region
      const editorSession = createEditorSession({
        orgId: region.id,
        orgName: region.name,
      });
      await mockAuthWithSession(editorSession);

      const client = createTestClient();
      const updatedName = `Updated Location ${uniqueId()}`;

      const result = await client.location.crupdate({
        id: testLocation.id,
        name: updatedName,
        orgId: region.id,
        latitude: 36.0,
        longitude: -81.0,
        isActive: true,
      });

      expect(result.location?.id).toBe(testLocation.id);
      expect(result.location?.name).toBe(updatedName);
    });

    describe("lastAnnualReview", () => {
      const createEditableLocation = async () => {
        const session = await createAdminSession();
        await mockAuthWithSession(session);
        const region = await createTestRegion();
        if (!region) throw new Error("test region not created");
        const [location] = await db
          .insert(schema.locations)
          .values({
            name: `Review Location ${uniqueId()}`,
            orgId: region.id,
            isActive: true,
            lastAnnualReview: "2025-01-01",
          })
          .returning();
        if (!location) throw new Error("test location not created");
        createdLocationIds.push(location.id);
        await mockAuthWithSession(
          createEditorSession({ orgId: region.id, orgName: region.name }),
        );
        return location;
      };

      const storedReview = async (id: number) => {
        const [row] = await db
          .select({ lastAnnualReview: schema.locations.lastAnnualReview })
          .from(schema.locations)
          .where(eq(schema.locations.id, id));
        return row?.lastAnnualReview;
      };

      it("stores an ISO date", async () => {
        const location = await createEditableLocation();

        await createTestClient().location.crupdate({
          id: location.id,
          name: location.name,
          orgId: location.orgId,
          isActive: true,
          lastAnnualReview: "2026-06-01",
        });

        expect(await storedReview(location.id)).toBe("2026-06-01");
      });

      it("rejects future review dates on create and update", async () => {
        const location = await createEditableLocation();
        const client = createTestClient();
        const futureDate = new Date(Date.now() + 7 * 86_400_000)
          .toISOString()
          .slice(0, 10);

        const name = "Future review location " + uniqueId();

        const input = {
          name,
          orgId: location.orgId,
          isActive: true,
          lastAnnualReview: futureDate,
          reviewUtcOffsetMinutes: 0,
        };

        await expect(client.location.crupdate(input)).rejects.toMatchObject({
          code: "BAD_REQUEST",
          message: "Last annual review can't be in the future.",
        });

        expect(
          await db
            .select()
            .from(schema.locations)
            .where(eq(schema.locations.name, name)),
        ).toHaveLength(0);

        await expect(
          client.location.crupdate({
            ...input,
            id: location.id,
          }),
        ).rejects.toMatchObject({
          code: "BAD_REQUEST",
          message: "Last annual review can't be in the future.",
        });

        expect(await storedReview(location.id)).toBe("2025-01-01");
        const clock = vi
          .spyOn(Date, "now")
          .mockReturnValue(Date.parse("2026-01-01T10:00:00Z"));

        try {
          const boundaryInput = {
            ...input,
            id: location.id,
            lastAnnualReview: "2026-01-02",
          };

          await expect(
            client.location.crupdate({
              ...boundaryInput,
              reviewUtcOffsetMinutes: 0,
            }),
          ).rejects.toMatchObject({
            code: "BAD_REQUEST",
            message: "Last annual review can't be in the future.",
          });

          expect(await storedReview(location.id)).toBe("2025-01-01");

          await client.location.crupdate({
            ...boundaryInput,
            reviewUtcOffsetMinutes: 840,
          });

          expect(await storedReview(location.id)).toBe("2026-01-02");
        } finally {
          clock.mockRestore();
        }
      });

      it.each([841, -721, 60.5])(
        "rejects invalid review UTC offset %s",
        async (reviewUtcOffsetMinutes) => {
          const location = await createEditableLocation();
          const client = createTestClient();

          await expect(
            client.location.crupdate({
              id: location.id,
              name: location.name,
              orgId: location.orgId,
              isActive: true,
              lastAnnualReview: "2025-06-01",
              reviewUtcOffsetMinutes,
            }),
          ).rejects.toMatchObject({
            code: "BAD_REQUEST",
          });

          expect(await storedReview(location.id)).toBe("2025-01-01");
        },
      );

      it.each([
        ["next week", "Last annual review must be in ISO format (YYYY-MM-DD)"],
        ["0000-01-01", "Last annual review year must be 0001 or later"],
      ])(
        "rejects %s with its own message and leaves the row unchanged",
        async (lastAnnualReview, message) => {
          const location = await createEditableLocation();

          await expect(
            createTestClient().location.crupdate({
              id: location.id,
              name: location.name,
              orgId: location.orgId,
              isActive: true,
              lastAnnualReview,
            }),
          ).rejects.toMatchObject({
            code: "BAD_REQUEST",
            cause: { issues: [expect.objectContaining({ message })] },
          });

          expect(await storedReview(location.id)).toBe("2025-01-01");
        },
      );

      it("keeps the stored date when the field is omitted", async () => {
        const location = await createEditableLocation();

        await createTestClient().location.crupdate({
          id: location.id,
          name: location.name,
          orgId: location.orgId,
          isActive: true,
        });

        expect(await storedReview(location.id)).toBe("2025-01-01");
      });

      it("refuses null and leaves the stored date unchanged", async () => {
        const location = await createEditableLocation();

        await expect(
          createTestClient().location.crupdate({
            id: location.id,
            name: location.name,
            orgId: location.orgId,
            isActive: true,
            // @ts-expect-error -- a review date can be replaced but never removed
            lastAnnualReview: null,
          }),
        ).rejects.toMatchObject({
          code: "BAD_REQUEST",
          cause: {
            issues: [
              expect.objectContaining({
                message: LAST_ANNUAL_REVIEW_REQUIRED_MESSAGE,
              }),
            ],
          },
        });

        expect(await storedReview(location.id)).toBe("2025-01-01");
      });

      it("refuses an editor of another region and leaves the stored date unchanged", async () => {
        const location = await createEditableLocation();
        await mockAuthWithSession(await createAdminSession());
        const otherRegion = await createTestRegion();
        if (!otherRegion) throw new Error("other region not created");
        await mockAuthWithSession(
          createEditorSession({
            orgId: otherRegion.id,
            orgName: otherRegion.name,
          }),
        );

        await expect(
          createTestClient().location.crupdate({
            id: location.id,
            name: location.name,
            orgId: location.orgId,
            isActive: true,
            lastAnnualReview: "2026-06-01",
          }),
        ).rejects.toMatchObject({ code: "UNAUTHORIZED" });

        expect(await storedReview(location.id)).toBe("2025-01-01");
      });

      it("is returned by byId", async () => {
        const location = await createEditableLocation();

        const result = await createTestClient().location.byId({
          id: location.id,
        });

        expect(result.location?.lastAnnualReview).toBe("2025-01-01");
      });
    });

    it("should enforce editor permissions", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) return;

      // Create a session with no permission on this region
      const noPermSession = createEditorSession({
        orgId: 99999,
        orgName: "Other Org",
      });
      await mockAuthWithSession(noPermSession);

      const client = createTestClient();

      await expect(
        client.location.crupdate({
          name: "Unauthorized Location",
          orgId: region.id,
          latitude: 35.0,
          longitude: -80.0,
          isActive: true,
        }),
      ).rejects.toThrow();
    });
  });

  describe("crupdate destination org", () => {
    it("should reject moving a location to an org the caller can't edit", async () => {
      await mockAuthWithSession(await createAdminSession());
      const regionA = await createTestRegion();
      const regionB = await createTestRegion();
      if (!regionA || !regionB) throw new Error("Failed to create regions");

      const [location] = await db
        .insert(schema.locations)
        .values({
          name: `Rescope Location ${uniqueId()}`,
          orgId: regionA.id,
          isActive: true,
          latitude: 35.0,
          longitude: -80.0,
        })
        .returning();
      if (!location) throw new Error("Failed to create location");
      createdLocationIds.push(location.id);

      await mockAuthWithSession(
        createEditorSession({ orgId: regionA.id, orgName: regionA.name }),
      );

      await expect(
        createTestClient().location.crupdate({
          id: location.id,
          name: location.name,
          orgId: regionB.id,
          latitude: 35.0,
          longitude: -80.0,
          isActive: true,
        }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });

      const [stored] = await db
        .select({ orgId: schema.locations.orgId })
        .from(schema.locations)
        .where(eq(schema.locations.id, location.id));
      expect(stored?.orgId).toBe(regionA.id);
    });

    it("should reject pulling a location from an org the caller can't edit", async () => {
      await mockAuthWithSession(await createAdminSession());
      const regionA = await createTestRegion();
      const regionB = await createTestRegion();
      if (!regionA || !regionB) throw new Error("Failed to create regions");

      const [location] = await db
        .insert(schema.locations)
        .values({
          name: `Pulled Location ${uniqueId()}`,
          orgId: regionB.id,
          isActive: true,
          latitude: 35.0,
          longitude: -80.0,
        })
        .returning();
      if (!location) throw new Error("Failed to create location");
      createdLocationIds.push(location.id);

      await mockAuthWithSession(
        createEditorSession({ orgId: regionA.id, orgName: regionA.name }),
      );

      await expect(
        createTestClient().location.crupdate({
          id: location.id,
          name: location.name,
          orgId: regionA.id,
          latitude: 35.0,
          longitude: -80.0,
          isActive: true,
        }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });

      const [stored] = await db
        .select({ orgId: schema.locations.orgId })
        .from(schema.locations)
        .where(eq(schema.locations.id, location.id));
      expect(stored?.orgId).toBe(regionB.id);
    });

    it("should return NOT_FOUND for an org that doesn't exist", async () => {
      await mockAuthWithSession(await createAdminSession());
      const regionA = await createTestRegion();
      if (!regionA) throw new Error("Failed to create region");
      await mockAuthWithSession(
        createEditorSession({ orgId: regionA.id, orgName: regionA.name }),
      );

      await expect(
        createTestClient().location.crupdate({
          name: `Orphan Location ${uniqueId()}`,
          orgId: 999_999_999,
          latitude: 35.0,
          longitude: -80.0,
          isActive: true,
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("should return NOT_FOUND for a location id that doesn't exist", async () => {
      await mockAuthWithSession(await createAdminSession());
      const regionA = await createTestRegion();
      if (!regionA) throw new Error("Failed to create region");
      await mockAuthWithSession(
        createEditorSession({ orgId: regionA.id, orgName: regionA.name }),
      );

      await expect(
        createTestClient().location.crupdate({
          id: 2_000_000_000,
          name: `Ghost Location ${uniqueId()}`,
          orgId: regionA.id,
          latitude: 35.0,
          longitude: -80.0,
          isActive: true,
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });

      const stored = await db
        .select({ id: schema.locations.id })
        .from(schema.locations)
        .where(eq(schema.locations.id, 2_000_000_000));
      expect(stored).toEqual([]);
    });

    it("should reject creating a location in an org the caller can't edit", async () => {
      await mockAuthWithSession(await createAdminSession());
      const regionA = await createTestRegion();
      const regionB = await createTestRegion();
      if (!regionA || !regionB) throw new Error("Failed to create regions");
      await mockAuthWithSession(
        createEditorSession({ orgId: regionA.id, orgName: regionA.name }),
      );
      const name = `Planted Location ${uniqueId()}`;

      await expect(
        createTestClient().location.crupdate({
          name,
          orgId: regionB.id,
          latitude: 35.0,
          longitude: -80.0,
          isActive: true,
        }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });

      const stored = await db
        .select({ id: schema.locations.id })
        .from(schema.locations)
        .where(eq(schema.locations.name, name));
      createdLocationIds.push(...stored.map(({ id }) => id));
      expect(stored).toEqual([]);
    });

    it("should move a location when the caller edits both orgs", async () => {
      await mockAuthWithSession(await createAdminSession());
      const regionA = await createTestRegion();
      const regionB = await createTestRegion();
      if (!regionA || !regionB) throw new Error("Failed to create regions");
      const [location] = await db
        .insert(schema.locations)
        .values({
          name: `Moving Location ${uniqueId()}`,
          orgId: regionA.id,
          isActive: true,
          latitude: 35.0,
          longitude: -80.0,
        })
        .returning();
      if (!location) throw new Error("Failed to create location");
      createdLocationIds.push(location.id);

      const session = createEditorSession({
        orgId: regionA.id,
        orgName: regionA.name,
      });
      await mockAuthWithSession({
        ...session,
        roles: [
          ...session.roles!,
          {
            orgId: regionB.id,
            orgName: regionB.name,
            roleName: "editor" as const,
          },
        ],
      });

      const result = await createTestClient().location.crupdate({
        id: location.id,
        name: location.name,
        orgId: regionB.id,
        latitude: 35.0,
        longitude: -80.0,
        isActive: true,
      });

      expect(result.location?.orgId).toBe(regionB.id);
    });
  });

  describe("delete", () => {
    it("should soft delete a location (mark as inactive)", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) return;

      // Create a location to delete
      const [testLocation] = await db
        .insert(schema.locations)
        .values({
          name: `Delete Test Location ${uniqueId()}`,
          orgId: region.id,
          isActive: true,
          latitude: 35.0,
          longitude: -80.0,
        })
        .returning();

      if (!testLocation) return;
      createdLocationIds.push(testLocation.id);

      // Give the session admin permission on this region
      const adminSession = await createAdminSession();
      // Also add admin role for the region
      if (adminSession.roles && adminSession.user?.roles) {
        adminSession.roles.push({
          orgId: region.id,
          orgName: region.name,
          roleName: "admin",
        });
        adminSession.user.roles.push({
          orgId: region.id,
          orgName: region.name,
          roleName: "admin",
        });
      }
      await mockAuthWithSession(adminSession);

      const client = createTestClient();

      const result = await client.location.delete({
        id: testLocation.id,
      });

      expect(result.locationId).toBe(testLocation.id);

      // Verify it's marked as inactive
      const [deletedLocation] = await db
        .select()
        .from(schema.locations)
        .where(eq(schema.locations.id, testLocation.id));

      expect(deletedLocation?.isActive).toBe(false);
    });

    it("should require admin permission to delete", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) return;

      // Create a location
      const [testLocation] = await db
        .insert(schema.locations)
        .values({
          name: `Delete Auth Test ${uniqueId()}`,
          orgId: region.id,
          isActive: true,
          latitude: 35.0,
          longitude: -80.0,
        })
        .returning();

      if (!testLocation) return;
      createdLocationIds.push(testLocation.id);

      // Create a session with only editor permission (not admin)
      const editorSession = createEditorSession({
        orgId: region.id,
        orgName: region.name,
      });
      await mockAuthWithSession(editorSession);

      const client = createTestClient();

      await expect(
        client.location.delete({
          id: testLocation.id,
        }),
      ).rejects.toThrow();
    });
  });

  describe("inBoundingBox", () => {
    it("should return locations within bounding box", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) return;

      // Create a location within a specific bounding box
      const [testLocation] = await db
        .insert(schema.locations)
        .values({
          name: `BoundingBox Test ${uniqueId()}`,
          orgId: region.id,
          isActive: true,
          latitude: 35.5,
          longitude: -80.5,
        })
        .returning();

      if (!testLocation) return;
      createdLocationIds.push(testLocation.id);

      const client = createTestClient();

      const result = await client.location.inBoundingBox({
        minLat: 35.0,
        maxLat: 36.0,
        minLng: -81.0,
        maxLng: -80.0,
      });

      expect(result).toHaveProperty("locations");
      expect(result).toHaveProperty("count");
      expect(result).toHaveProperty("boundingBox");

      // Our location should be in the results
      const found = result.locations.some((l) => l.id === testLocation.id);
      expect(found).toBe(true);
    });

    it("should not return locations outside bounding box", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) return;

      // Create a location outside the bounding box we'll query
      const [testLocation] = await db
        .insert(schema.locations)
        .values({
          name: `Outside BoundingBox ${uniqueId()}`,
          orgId: region.id,
          isActive: true,
          latitude: 40.0, // Way outside
          longitude: -70.0,
        })
        .returning();

      if (!testLocation) return;
      createdLocationIds.push(testLocation.id);

      const client = createTestClient();

      const result = await client.location.inBoundingBox({
        minLat: 35.0,
        maxLat: 36.0,
        minLng: -81.0,
        maxLng: -80.0,
      });

      // Our location should NOT be in the results
      const found = result.locations.some((l) => l.id === testLocation.id);
      expect(found).toBe(false);
    });

    it("should filter by active status", async () => {
      const client = createTestClient();

      const result = await client.location.inBoundingBox({
        minLat: -90.0,
        maxLat: 90.0,
        minLng: -180.0,
        maxLng: 180.0,
        isActive: true,
      });

      // All returned locations should be active
      expect(result.locations.every((l) => l.isActive === true)).toBe(true);
    });
  });
});
