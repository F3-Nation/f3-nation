/**
 * Tests for Cascade Service
 *
 * These tests require:
 * - TEST_DATABASE_URL environment variable to be set
 * - Test database to be seeded with test data
 */

import { vi } from "vitest";

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return {
      limit: vi.fn().mockResolvedValue({
        success: true,
        limit: 10,
        remaining: 9,
        reset: Date.now() + 60000,
      }),
    };
  }),
}));

import { and, eq, gte, inArray, schema, sql } from "@acme/db";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db, getOrCreateF3NationOrg, uniqueId } from "../__tests__/test-utils";
import type { SeriesData, SeriesSnapshot } from "./cascade-service";
import {
  changedInstanceFields,
  createEventInstancesForSeries,
  deleteFutureInstancesForSeries,
  isStructuralChange,
  recreateFutureInstances,
  softDeleteFutureInstancesForOrg,
  softDeleteFutureInstancesForSeries,
  softDeleteSeriesForOrg,
  updateFutureInstances,
} from "./cascade-service";

describe("Cascade Service", () => {
  // Track created entities for cleanup
  const createdEventIds: number[] = [];
  const createdEventTypeIds: number[] = [];
  const createdEventTagIds: number[] = [];
  const createdLocationIds: number[] = [];
  const createdOrgIds: number[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterAll(async () => {
    // Clean up event instances first (FK references events via seriesId)
    for (const eventId of createdEventIds) {
      try {
        // Delete all join rows for instances of this series by resolving
        // instance IDs from the event_instances table.
        const instances = await db
          .select({ id: schema.eventInstances.id })
          .from(schema.eventInstances)
          .where(eq(schema.eventInstances.seriesId, eventId));

        for (const instance of instances) {
          await db
            .delete(schema.eventInstancesXEventTypes)
            .where(
              eq(schema.eventInstancesXEventTypes.eventInstanceId, instance.id),
            );
          await db
            .delete(schema.eventTagsXEventInstances)
            .where(
              eq(schema.eventTagsXEventInstances.eventInstanceId, instance.id),
            );
        }
      } catch {
        // ignore
      }
    }
    // Delete event instances by seriesId
    for (const eventId of createdEventIds) {
      try {
        await db
          .delete(schema.eventInstances)
          .where(eq(schema.eventInstances.seriesId, eventId));
      } catch {
        // ignore
      }
    }
    // Delete events
    for (const eventId of createdEventIds.reverse()) {
      try {
        await db
          .delete(schema.eventsXEventTypes)
          .where(eq(schema.eventsXEventTypes.eventId, eventId));
        await db.delete(schema.events).where(eq(schema.events.id, eventId));
      } catch {
        // ignore
      }
    }
    // Delete event types
    for (const eventTypeId of createdEventTypeIds.reverse()) {
      try {
        await db
          .delete(schema.eventTypes)
          .where(eq(schema.eventTypes.id, eventTypeId));
      } catch {
        // ignore
      }
    }
    for (const eventTagId of createdEventTagIds.reverse()) {
      try {
        await db
          .delete(schema.eventTagsXEvents)
          .where(eq(schema.eventTagsXEvents.eventTagId, eventTagId));
        await db
          .delete(schema.eventTagsXEventInstances)
          .where(eq(schema.eventTagsXEventInstances.eventTagId, eventTagId));
        await db
          .delete(schema.eventTags)
          .where(eq(schema.eventTags.id, eventTagId));
      } catch {
        // ignore
      }
    }
    // Delete locations
    for (const locationId of createdLocationIds.reverse()) {
      try {
        await db
          .update(schema.events)
          .set({ locationId: null })
          .where(eq(schema.events.locationId, locationId));
        await db
          .delete(schema.locations)
          .where(eq(schema.locations.id, locationId));
      } catch {
        // ignore
      }
    }
    // Delete orgs
    for (const orgId of createdOrgIds.reverse()) {
      try {
        await db
          .delete(schema.rolesXUsersXOrg)
          .where(eq(schema.rolesXUsersXOrg.orgId, orgId));
        await db.delete(schema.orgs).where(eq(schema.orgs.id, orgId));
      } catch {
        // ignore
      }
    }
  }, 30000);

  // --- Helpers ---

  const createTestRegion = async () => {
    const nationOrg = await getOrCreateF3NationOrg();
    const [region] = await db
      .insert(schema.orgs)
      .values({
        name: `Cascade Region ${uniqueId()}`,
        orgType: "region",
        parentId: nationOrg.id,
        isActive: true,
      })
      .returning();
    if (region) createdOrgIds.push(region.id);
    return region!;
  };

  const createTestAO = async (regionId: number) => {
    const [ao] = await db
      .insert(schema.orgs)
      .values({
        name: `Cascade AO ${uniqueId()}`,
        orgType: "ao",
        parentId: regionId,
        isActive: true,
      })
      .returning();
    if (ao) createdOrgIds.push(ao.id);
    return ao!;
  };

  const createTestLocation = async (orgId: number) => {
    const [location] = await db
      .insert(schema.locations)
      .values({
        name: `Cascade Location ${uniqueId()}`,
        orgId,
        isActive: true,
        latitude: 35.5,
        longitude: -80.5,
      })
      .returning();
    if (location) createdLocationIds.push(location.id);
    return location!;
  };

  const createTestEventType = async () => {
    const [eventType] = await db
      .insert(schema.eventTypes)
      .values({
        name: `Cascade EventType ${uniqueId()}`,
        eventCategory: "first_f",
        isActive: true,
      })
      .returning();
    if (eventType) createdEventTypeIds.push(eventType.id);
    return eventType!;
  };

  const createTestEventTag = async () => {
    const [eventTag] = await db
      .insert(schema.eventTags)
      .values({ name: `Cascade EventTag ${uniqueId()}`, isActive: true })
      .returning();
    if (eventTag) createdEventTagIds.push(eventTag.id);
    return eventTag!;
  };

  /** Create a series (event with recurrence pattern) in the DB and return SeriesData */
  const createTestSeries = async (
    aoId: number,
    locationId: number | null,
    overrides?: Partial<SeriesData>,
  ) => {
    const defaults = {
      name: `Cascade Series ${uniqueId()}`,
      orgId: aoId,
      locationId,
      dayOfWeek: "monday" as const,
      startDate: "2026-01-01",
      endDate: null,
      startTime: "0530",
      endTime: "0615",
      recurrencePattern: "weekly" as const,
      recurrenceInterval: 1,
      indexWithinInterval: 1,
      isActive: true,
      isPrivate: false,
      highlight: false,
      description: null,
      meta: null,
    };
    const data = { ...defaults, ...overrides };

    const [event] = await db
      .insert(schema.events)
      .values({
        name: data.name,
        orgId: data.orgId,
        locationId: data.locationId,
        dayOfWeek: data.dayOfWeek,
        startDate: data.startDate,
        endDate: data.endDate,
        startTime: data.startTime,
        endTime: data.endTime,
        recurrencePattern: data.recurrencePattern,
        recurrenceInterval: data.recurrenceInterval,
        indexWithinInterval: data.indexWithinInterval,
        isActive: data.isActive,
        isPrivate: data.isPrivate,
        highlight: data.highlight,
        description: data.description,
        meta: data.meta,
      })
      .returning();

    if (event) createdEventIds.push(event.id);

    const series: SeriesData = {
      id: event!.id,
      ...data,
    };
    return series;
  };

  // --- Pure function tests ---

  describe("isStructuralChange", () => {
    it("should return false when no structural fields change", () => {
      const existing = { name: "old", startTime: "0530" };
      const updated = { name: "new", startTime: "0600" };
      expect(isStructuralChange(existing, updated)).toBe(false);
    });

    it("should return true when dayOfWeek changes", () => {
      expect(
        isStructuralChange({ dayOfWeek: "monday" }, { dayOfWeek: "wednesday" }),
      ).toBe(true);
    });

    it("should return true when recurrencePattern changes", () => {
      expect(
        isStructuralChange(
          { recurrencePattern: "weekly" },
          { recurrencePattern: "monthly" },
        ),
      ).toBe(true);
    });

    it("should return true when recurrenceInterval changes", () => {
      expect(
        isStructuralChange(
          { recurrenceInterval: 1 },
          { recurrenceInterval: 2 },
        ),
      ).toBe(true);
    });

    it("should return true when indexWithinInterval changes", () => {
      expect(
        isStructuralChange(
          { indexWithinInterval: 1 },
          { indexWithinInterval: 2 },
        ),
      ).toBe(true);
    });

    it("should return true when startDate changes", () => {
      expect(
        isStructuralChange(
          { startDate: "2026-01-01" },
          { startDate: "2026-02-01" },
        ),
      ).toBe(true);
    });

    it("should return true when endDate changes", () => {
      expect(
        isStructuralChange(
          { endDate: "2026-12-31" },
          { endDate: "2027-06-30" },
        ),
      ).toBe(true);
    });

    it("should return false when fields are undefined", () => {
      expect(isStructuralChange({ dayOfWeek: "monday" }, {})).toBe(false);
      expect(isStructuralChange({}, { dayOfWeek: "monday" })).toBe(false);
    });
  });

  describe("changedInstanceFields", () => {
    const snapshot: SeriesSnapshot = {
      id: 1,
      orgId: 10,
      locationId: 20,
      name: "Bootcamp",
      description: "Meet at the track",
      startDate: "2026-01-05",
      endDate: null,
      startTime: "0530",
      endTime: "0615",
      dayOfWeek: "monday",
      recurrencePattern: "weekly",
      recurrenceInterval: 1,
      indexWithinInterval: null,
      isActive: true,
      isPrivate: false,
      highlight: false,
      meta: { color: "red", nested: { a: 1 } },
      eventTypeIds: [1, 2],
      eventTagIds: [3, 4],
    };

    it("returns nothing when only the order of ids or meta keys differs", () => {
      expect(
        changedInstanceFields(snapshot, {
          ...snapshot,
          meta: { nested: { a: 1 }, color: "red" },
          eventTypeIds: [2, 1],
          eventTagIds: [4, 3],
        }),
      ).toEqual([]);
    });

    it("lists only the fields that changed", () => {
      expect(
        changedInstanceFields(snapshot, {
          ...snapshot,
          description: "Meet at the new track",
        }),
      ).toEqual(["description"]);
      expect(
        changedInstanceFields(snapshot, {
          ...snapshot,
          startTime: "0600",
          isPrivate: true,
          meta: null,
          eventTypeIds: [1],
          eventTagIds: [],
        }),
      ).toEqual([
        "startTime",
        "endTime",
        "isPrivate",
        "meta",
        "eventTypeIds",
        "eventTagIds",
      ]);
      expect(
        changedInstanceFields(snapshot, {
          ...snapshot,
          locationId: 21,
          name: "Bootcamp 2",
          orgId: 11,
          highlight: true,
        }),
      ).toEqual(["locationId", "name", "orgId", "highlight"]);
    });

    it("lists start and end time together when only one of them changed", () => {
      expect(
        changedInstanceFields(snapshot, { ...snapshot, endTime: "0600" }),
      ).toEqual(["startTime", "endTime"]);
    });
  });

  // --- Database integration tests ---

  describe("createEventInstancesForSeries", () => {
    it("should create weekly instances for a series", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const location = await createTestLocation(region.id);

      const series = await createTestSeries(ao.id, location.id, {
        dayOfWeek: "monday",
        recurrencePattern: "weekly",
        recurrenceInterval: 1,
        startDate: "2026-04-01",
        endDate: "2026-06-30",
      });

      const count = await createEventInstancesForSeries(
        db,
        series,
        4,
        "2026-04-01",
      );

      // ~13 Mondays between Apr 1 and Jun 30, 2026
      expect(count).toBeGreaterThanOrEqual(12);
      expect(count).toBeLessThanOrEqual(14);

      // Verify actual instances in DB
      const instances = await db
        .select()
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      expect(instances.length).toBe(count);
      // All instances should inherit series properties
      for (const inst of instances) {
        expect(inst.name).toBe(series.name);
        expect(inst.orgId).toBe(series.orgId);
        expect(inst.locationId).toBe(series.locationId);
        expect(inst.startTime).toBe(series.startTime);
        expect(inst.endTime).toBe(series.endTime);
        expect(inst.isActive).toBe(true);
        expect(inst.seriesId).toBe(series.id);
      }
    });

    it("should create biweekly instances (interval=2)", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "wednesday",
        recurrencePattern: "weekly",
        recurrenceInterval: 2,
        startDate: "2026-04-01",
        endDate: "2026-06-30",
      });

      const count = await createEventInstancesForSeries(
        db,
        series,
        4,
        "2026-04-01",
      );

      // ~13 Wednesdays / 2 ≈ 6-7
      expect(count).toBeGreaterThanOrEqual(5);
      expect(count).toBeLessThanOrEqual(8);
    });

    it("should create monthly instances", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      // First Monday of every month
      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "monday",
        recurrencePattern: "monthly",
        recurrenceInterval: 1,
        indexWithinInterval: 1,
        startDate: "2026-01-01",
        endDate: "2026-12-31",
      });

      const count = await createEventInstancesForSeries(
        db,
        series,
        4,
        "2026-01-01",
      );

      // 12 months => 12 first Mondays
      expect(count).toBe(12);
    });

    it("should create the last weekday of each month when indexWithinInterval is 0", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "monday",
        recurrencePattern: "monthly",
        recurrenceInterval: 1,
        indexWithinInterval: 0,
        startDate: "2026-01-01",
        endDate: "2026-04-30",
      });

      const count = await createEventInstancesForSeries(
        db,
        series,
        4,
        "2026-01-01",
      );
      const instances = await db
        .select({ startDate: schema.eventInstances.startDate })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      expect(count).toBe(4);
      expect(instances.map(({ startDate }) => startDate).sort()).toEqual([
        "2026-01-26",
        "2026-02-23",
        "2026-03-30",
        "2026-04-27",
      ]);
    });

    it("should omit a last weekday before fromDate for monthly series", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "monday",
        recurrencePattern: "monthly",
        recurrenceInterval: 1,
        indexWithinInterval: 0,
        startDate: "2026-01-27",
        endDate: "2026-04-20",
      });

      const count = await createEventInstancesForSeries(
        db,
        series,
        4,
        "2026-01-27",
      );
      const instances = await db
        .select({ startDate: schema.eventInstances.startDate })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      expect(count).toBe(2);
      expect(instances.map(({ startDate }) => startDate).sort()).toEqual([
        "2026-02-23",
        "2026-03-30",
      ]);
    });

    it("should start an every-other-month last-weekday series in the first month after its start date", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      // January's last Monday (2026-01-26) falls before the series start, so
      // it must not consume the first interval slot.
      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "monday",
        recurrencePattern: "monthly",
        recurrenceInterval: 2,
        indexWithinInterval: 0,
        startDate: "2026-01-27",
        endDate: "2026-06-30",
      });

      const count = await createEventInstancesForSeries(
        db,
        series,
        4,
        "2026-01-27",
      );
      const instances = await db
        .select({ startDate: schema.eventInstances.startDate })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      expect(count).toBe(3);
      expect(instances.map(({ startDate }) => startDate).sort()).toEqual([
        "2026-02-23",
        "2026-04-27",
        "2026-06-29",
      ]);
    });

    it("should create only the final weekday when a month ends on that weekday", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      // 2026-08-31 is a Monday, so 2026-08-24 is not the last Monday.
      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "monday",
        recurrencePattern: "monthly",
        recurrenceInterval: 1,
        indexWithinInterval: 0,
        startDate: "2026-08-01",
        endDate: "2026-08-31",
      });

      const count = await createEventInstancesForSeries(
        db,
        series,
        4,
        "2026-08-01",
      );
      const instances = await db
        .select({ startDate: schema.eventInstances.startDate })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      expect(count).toBe(1);
      expect(instances.map(({ startDate }) => startDate)).toEqual([
        "2026-08-31",
      ]);
    });

    it("should create every weekly occurrence when indexWithinInterval is 0", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "monday",
        recurrencePattern: "weekly",
        recurrenceInterval: 1,
        indexWithinInterval: 0,
        startDate: "2026-01-01",
        endDate: "2026-01-31",
      });

      const count = await createEventInstancesForSeries(
        db,
        series,
        4,
        "2026-01-01",
      );
      const instances = await db
        .select({ startDate: schema.eventInstances.startDate })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      expect(count).toBe(4);
      expect(instances.map(({ startDate }) => startDate).sort()).toEqual([
        "2026-01-05",
        "2026-01-12",
        "2026-01-19",
        "2026-01-26",
      ]);
    });

    it("should create last weekdays across year boundaries and honor monthly intervals", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "monday",
        recurrencePattern: "monthly",
        recurrenceInterval: 1,
        indexWithinInterval: 0,
        startDate: "2025-12-01",
        endDate: "2026-02-28",
      });

      const count = await createEventInstancesForSeries(
        db,
        series,
        4,
        "2025-12-01",
      );
      const instances = await db
        .select({ startDate: schema.eventInstances.startDate })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      expect(count).toBe(3);
      expect(instances.map(({ startDate }) => startDate).sort()).toEqual([
        "2025-12-29",
        "2026-01-26",
        "2026-02-23",
      ]);

      const intervalSeries = await createTestSeries(ao.id, null, {
        dayOfWeek: "monday",
        recurrencePattern: "monthly",
        recurrenceInterval: 2,
        indexWithinInterval: 0,
        startDate: "2025-12-01",
        endDate: "2026-02-28",
      });

      const intervalCount = await createEventInstancesForSeries(
        db,
        intervalSeries,
        4,
        "2025-12-01",
      );
      const intervalInstances = await db
        .select({ startDate: schema.eventInstances.startDate })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, intervalSeries.id));

      expect(intervalCount).toBe(2);
      expect(
        intervalInstances.map(({ startDate }) => startDate).sort(),
      ).toEqual(["2025-12-29", "2026-02-23"]);
    });

    it("should preserve monthly interval stepping for last-weekday instances", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "monday",
        recurrencePattern: "monthly",
        recurrenceInterval: 2,
        indexWithinInterval: 0,
        startDate: "2026-01-01",
        endDate: "2026-04-30",
      });

      const count = await createEventInstancesForSeries(
        db,
        series,
        4,
        "2026-01-01",
      );
      const instances = await db
        .select({ startDate: schema.eventInstances.startDate })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      expect(count).toBe(2);
      expect(instances.map(({ startDate }) => startDate).sort()).toEqual([
        "2026-01-26",
        "2026-03-30",
      ]);
    });

    it("should return 0 for series without recurrence", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: null,
        recurrencePattern: null,
      });

      const count = await createEventInstancesForSeries(db, series);
      expect(count).toBe(0);
    });

    it("should create event type join rows when eventTypeIds is provided", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const eventType = await createTestEventType();

      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "friday",
        recurrencePattern: "weekly",
        recurrenceInterval: 1,
        startDate: "2026-04-01",
        endDate: "2026-04-30",
        eventTypeIds: [eventType.id],
      });

      const count = await createEventInstancesForSeries(
        db,
        series,
        4,
        "2026-04-01",
      );

      expect(count).toBeGreaterThan(0);

      // Verify join table entries
      const instances = await db
        .select({ id: schema.eventInstances.id })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      const joinRows = await db
        .select()
        .from(schema.eventInstancesXEventTypes)
        .where(eq(schema.eventInstancesXEventTypes.eventTypeId, eventType.id));

      // Every instance should have an event type association
      const instanceIds = new Set(instances.map((i) => i.id));
      const joinInstanceIds = joinRows
        .filter((j) => instanceIds.has(j.eventInstanceId))
        .map((j) => j.eventInstanceId);

      expect(joinInstanceIds.length).toBe(instances.length);
    });

    it("should roll back instances when tag associations fail", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const series = await createTestSeries(ao.id, null, {
        startDate: "2026-04-01",
        endDate: "2026-04-30",
        eventTagIds: [999999999],
      });

      await expect(
        createEventInstancesForSeries(db, series, 4, "2026-04-01"),
      ).rejects.toThrow();

      const instances = await db
        .select()
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));
      expect(instances).toEqual([]);
    });

    it("should not create instances past the endDate", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "monday",
        recurrencePattern: "weekly",
        recurrenceInterval: 1,
        startDate: "2026-04-01",
        endDate: "2026-04-15",
      });

      const count = await createEventInstancesForSeries(
        db,
        series,
        4,
        "2026-04-01",
      );

      // Only 2-3 Mondays in Apr 1-15 range (Apr 6, Apr 13)
      expect(count).toBeLessThanOrEqual(3);

      const instances = await db
        .select()
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      for (const inst of instances) {
        expect(inst.startDate <= "2026-04-15").toBe(true);
      }
    });

    it("should apply tags to every created and recreated instance", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const tagIds = [
        (await createTestEventTag()).id,
        (await createTestEventTag()).id,
      ];
      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "monday",
        startDate: "2026-04-01",
        endDate: "2026-04-30",
        eventTagIds: tagIds,
      });
      await createEventInstancesForSeries(db, series, 4, "2026-04-01");
      const check = async () => {
        const instances = await db
          .select({ id: schema.eventInstances.id })
          .from(schema.eventInstances)
          .where(eq(schema.eventInstances.seriesId, series.id));
        for (const instance of instances) {
          const rows = await db
            .select({ id: schema.eventTagsXEventInstances.eventTagId })
            .from(schema.eventTagsXEventInstances)
            .where(
              eq(schema.eventTagsXEventInstances.eventInstanceId, instance.id),
            );
          expect(rows.map((row) => row.id).sort()).toEqual([...tagIds].sort());
        }
      };
      await check();
      await recreateFutureInstances(
        db,
        { ...series, dayOfWeek: "tuesday" },
        "2026-04-01",
      );
      await check();
    });
  });

  describe("softDeleteSeriesForOrg", () => {
    it("should soft delete all series for an org", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      // Create two series for this org
      await createTestSeries(ao.id, null, {
        recurrencePattern: "weekly",
        dayOfWeek: "monday",
      });
      await createTestSeries(ao.id, null, {
        recurrencePattern: "weekly",
        dayOfWeek: "tuesday",
      });

      const deletedCount = await softDeleteSeriesForOrg(db, ao.id);
      expect(deletedCount).toBe(2);

      // Verify they're inactive
      const events = await db
        .select()
        .from(schema.events)
        .where(eq(schema.events.orgId, ao.id));

      for (const event of events) {
        expect(event.isActive).toBe(false);
      }
    });

    it("should not affect events without recurrence patterns", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      // Create a non-recurring event
      const [nonRecurring] = await db
        .insert(schema.events)
        .values({
          name: `NonRecurring ${uniqueId()}`,
          orgId: ao.id,
          locationId: null,
          dayOfWeek: null,
          startDate: "2026-01-01",
          isActive: true,
          highlight: false,
          isPrivate: false,
          recurrencePattern: null,
        })
        .returning();
      if (nonRecurring) createdEventIds.push(nonRecurring.id);

      const deletedCount = await softDeleteSeriesForOrg(db, ao.id);
      expect(deletedCount).toBe(0);

      // Non-recurring event should still be active
      const [event] = await db
        .select()
        .from(schema.events)
        .where(eq(schema.events.id, nonRecurring!.id));
      expect(event!.isActive).toBe(true);
    });
  });

  describe("softDeleteFutureInstancesForOrg", () => {
    it("should soft delete future instances for an org", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "monday",
        recurrencePattern: "weekly",
        startDate: "2026-04-01",
        endDate: "2026-05-31",
      });

      await createEventInstancesForSeries(db, series, 4, "2026-04-01");

      const deletedCount = await softDeleteFutureInstancesForOrg(
        db,
        ao.id,
        "2026-04-15",
      );

      expect(deletedCount).toBeGreaterThan(0);

      // Instances before cutoff date should still be active
      const activeInstances = await db
        .select()
        .from(schema.eventInstances)
        .where(
          and(
            eq(schema.eventInstances.orgId, ao.id),
            eq(schema.eventInstances.isActive, true),
          ),
        );

      for (const inst of activeInstances) {
        expect(inst.startDate < "2026-04-15").toBe(true);
      }
    });
  });

  describe("softDeleteFutureInstancesForSeries", () => {
    it("should soft delete future instances for a specific series", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "wednesday",
        recurrencePattern: "weekly",
        startDate: "2026-04-01",
        endDate: "2026-05-31",
      });

      await createEventInstancesForSeries(db, series, 4, "2026-04-01");

      const totalBefore = await db
        .select()
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      const deletedCount = await softDeleteFutureInstancesForSeries(
        db,
        series,
        null,
        "2026-05-01",
      );

      expect(deletedCount).toBeGreaterThan(0);
      expect(deletedCount).toBeLessThan(totalBefore.length);

      // Check remaining active instances are all before the cutoff
      const stillActive = await db
        .select()
        .from(schema.eventInstances)
        .where(
          and(
            eq(schema.eventInstances.seriesId, series.id),
            eq(schema.eventInstances.isActive, true),
          ),
        );

      for (const inst of stillActive) {
        expect(inst.startDate < "2026-05-01").toBe(true);
      }
    });
  });

  describe("deleteFutureInstancesForSeries", () => {
    it("should hard delete future instances for a series", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "thursday",
        recurrencePattern: "weekly",
        startDate: "2026-04-01",
        endDate: "2026-05-31",
      });

      await createEventInstancesForSeries(db, series, 4, "2026-04-01");

      const totalBefore = await db
        .select()
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      const deletedCount = await deleteFutureInstancesForSeries(
        db,
        series.id,
        "2026-05-01",
      );

      expect(deletedCount).toBeGreaterThan(0);

      // Remaining instances should only be pre-cutoff
      const remaining = await db
        .select()
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      expect(remaining.length).toBe(totalBefore.length - deletedCount);
      for (const inst of remaining) {
        expect(inst.startDate < "2026-05-01").toBe(true);
      }
    });

    it("deletes from today when no cutoff date is given", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "thursday",
        recurrencePattern: "weekly",
        startDate: "2026-12-01",
        endDate: "2027-03-31",
      });
      await createEventInstancesForSeries(db, series, 1, "2026-12-01");
      // Thursday inside the fixture, with a meeting the day before and more
      // after. The real clock would make this fail outside Dec 2026–Mar 2027.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-10T15:00:00Z"));
      try {
        const deletedCount = await deleteFutureInstancesForSeries(
          db,
          series.id,
        );

        expect(deletedCount).toBeGreaterThan(0);
        const remaining = await db
          .select()
          .from(schema.eventInstances)
          .where(eq(schema.eventInstances.seriesId, series.id));
        expect(remaining.map((inst) => inst.startDate)).toContain("2026-12-03");
        expect(remaining.map((inst) => inst.startDate)).not.toContain(
          "2026-12-10",
        );
        for (const inst of remaining) {
          expect(inst.startDate < "2026-12-10").toBe(true);
        }
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("updateFutureInstances", () => {
    it("should update non-structural fields on future instances", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const location = await createTestLocation(region.id);

      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "tuesday",
        recurrencePattern: "weekly",
        startDate: "2026-04-01",
        endDate: "2026-05-31",
      });

      await createEventInstancesForSeries(db, series, 4, "2026-04-01");

      // Update the series data with new non-structural fields
      const updatedSeries: SeriesData = {
        ...series,
        name: "Updated Series Name",
        description: "New description",
        locationId: location.id,
        startTime: "0600",
        endTime: "0700",
        isPrivate: true,
        highlight: true,
      };

      const updatedCount = await updateFutureInstances(
        db,
        updatedSeries,
        "2026-04-15",
      );

      expect(updatedCount).toBeGreaterThan(0);

      // Verify the updates
      const updatedInstances = await db
        .select()
        .from(schema.eventInstances)
        .where(
          and(
            eq(schema.eventInstances.seriesId, series.id),
            gte(schema.eventInstances.startDate, "2026-04-15"),
          ),
        );

      for (const inst of updatedInstances) {
        expect(inst.name).toBe("Updated Series Name");
        expect(inst.description).toBe("New description");
        expect(inst.locationId).toBe(location.id);
        expect(inst.startTime).toBe("0600");
        expect(inst.endTime).toBe("0700");
        expect(inst.isPrivate).toBe(true);
        expect(inst.highlight).toBe(true);
      }
    });

    it("should update event type associations for future instances", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const eventType1 = await createTestEventType();
      const eventType2 = await createTestEventType();

      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "friday",
        recurrencePattern: "weekly",
        startDate: "2026-04-01",
        endDate: "2026-04-30",
        eventTypeIds: [eventType1.id],
      });

      await createEventInstancesForSeries(db, series, 4, "2026-04-01");

      // Change event type
      const updatedSeries: SeriesData = {
        ...series,
        eventTypeIds: [eventType2.id],
      };

      await updateFutureInstances(db, updatedSeries, "2026-04-01");

      // Verify new event type associations
      const instances = await db
        .select({ id: schema.eventInstances.id })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      for (const inst of instances) {
        const joinRows = await db
          .select()
          .from(schema.eventInstancesXEventTypes)
          .where(eq(schema.eventInstancesXEventTypes.eventInstanceId, inst.id));
        expect(joinRows.length).toBe(1);
        expect(joinRows[0]!.eventTypeId).toBe(eventType2.id);
      }
    });

    it("clears future event type associations when the list is empty", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const eventType = await createTestEventType();
      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "friday",
        recurrencePattern: "weekly",
        startDate: "2026-04-01",
        endDate: "2026-04-30",
        eventTypeIds: [eventType.id],
      });
      await createEventInstancesForSeries(db, series, 4, "2026-04-01");
      await updateFutureInstances(
        db,
        { ...series, eventTypeIds: [eventType.id] },
        "2026-04-01",
      );

      await updateFutureInstances(
        db,
        { ...series, eventTypeIds: [] },
        "2026-04-01",
      );

      const instances = await db
        .select({ id: schema.eventInstances.id })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));
      expect(instances.length).toBeGreaterThan(0);
      for (const inst of instances) {
        const joinRows = await db
          .select()
          .from(schema.eventInstancesXEventTypes)
          .where(eq(schema.eventInstancesXEventTypes.eventInstanceId, inst.id));
        expect(joinRows).toEqual([]);
      }
    });

    it("should replace and clear future instance tags", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const firstTag = await createTestEventTag();
      const secondTag = await createTestEventTag();
      const series = await createTestSeries(ao.id, null, {
        eventTagIds: [firstTag.id],
        startDate: "2026-04-01",
        endDate: "2026-04-30",
      });
      await createEventInstancesForSeries(db, series, 4, "2026-04-01");
      await updateFutureInstances(
        db,
        { ...series, eventTagIds: [secondTag.id] },
        "2026-04-01",
      );
      const instances = await db
        .select({ id: schema.eventInstances.id })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));
      for (const instance of instances) {
        const rows = await db
          .select()
          .from(schema.eventTagsXEventInstances)
          .where(
            eq(schema.eventTagsXEventInstances.eventInstanceId, instance.id),
          );
        expect(rows.map((row) => row.eventTagId)).toEqual([secondTag.id]);
      }
      await updateFutureInstances(
        db,
        { ...series, eventTagIds: [] },
        "2026-04-01",
      );
      const remaining = await db
        .select()
        .from(schema.eventTagsXEventInstances)
        .where(
          inArray(
            schema.eventTagsXEventInstances.eventInstanceId,
            instances.map((i) => i.id),
          ),
        );
      expect(remaining).toEqual([]);
    });

    it("should preserve instance tag overrides when tags are omitted", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const firstTag = await createTestEventTag();
      const overrideTag = await createTestEventTag();
      const series = await createTestSeries(ao.id, null, {
        eventTagIds: [firstTag.id],
        startDate: "2026-04-01",
        endDate: "2026-04-30",
      });

      await createEventInstancesForSeries(db, series, 4, "2026-04-01");
      const [instance] = await db
        .select({ id: schema.eventInstances.id })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));
      if (!instance) return;

      await db
        .delete(schema.eventTagsXEventInstances)
        .where(
          eq(schema.eventTagsXEventInstances.eventInstanceId, instance.id),
        );
      await db.insert(schema.eventTagsXEventInstances).values({
        eventInstanceId: instance.id,
        eventTagId: overrideTag.id,
      });

      await updateFutureInstances(
        db,
        { ...series, eventTagIds: undefined },
        "2026-04-01",
      );

      const rows = await db
        .select({ eventTagId: schema.eventTagsXEventInstances.eventTagId })
        .from(schema.eventTagsXEventInstances)
        .where(
          eq(schema.eventTagsXEventInstances.eventInstanceId, instance.id),
        );
      expect(rows.map((row) => row.eventTagId)).toEqual([overrideTag.id]);
    });

    it("should keep a date's own time, location and note when the series changes", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const seriesLocation = await createTestLocation(region.id);
      const awayLocation = await createTestLocation(region.id);
      const newLocation = await createTestLocation(region.id);
      const series = await createTestSeries(ao.id, seriesLocation.id, {
        dayOfWeek: "thursday",
        startDate: "2026-04-01",
        endDate: "2026-04-30",
        description: "Meet at the track",
      });

      await createEventInstancesForSeries(db, series, 4, "2026-04-01");
      const instances = await db
        .select({ id: schema.eventInstances.id })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id))
        .orderBy(schema.eventInstances.startDate);
      const [changed, plain, drifted, longer] = instances;
      if (!changed || !plain || !drifted || !longer)
        throw new Error("Expected four instances");

      // An admin moves one date: new time and place, its own note and name.
      await db
        .update(schema.eventInstances)
        .set({
          seriesException: "different-time",
          startTime: "0630",
          endTime: "0715",
          locationId: awayLocation.id,
          description: "Turkey Bowl at the park",
          name: "Turkey Bowl",
        })
        .where(eq(schema.eventInstances.id, changed.id));
      // A date that drifted from the series without being marked: it still
      // follows the series, as every unmarked date always has.
      await db
        .update(schema.eventInstances)
        .set({ name: "Legacy name", description: "" })
        .where(eq(schema.eventInstances.id, drifted.id));
      // A marked date that only runs longer: its start still matches, but
      // the times move as a pair so it can't end before it starts.
      await db
        .update(schema.eventInstances)
        .set({ seriesException: "different-time", endTime: "0700" })
        .where(eq(schema.eventInstances.id, longer.id));

      await updateFutureInstances(
        db,
        {
          ...series,
          startTime: "0545",
          endTime: "0630",
          locationId: newLocation.id,
          description: "Meet at the new track",
          name: "Renamed Series",
          isPrivate: true,
        },
        "2026-04-01",
        { previous: series },
      );

      const byId = new Map(
        (
          await db
            .select()
            .from(schema.eventInstances)
            .where(eq(schema.eventInstances.seriesId, series.id))
        ).map((row) => [row.id, row]),
      );

      expect(byId.get(plain.id)).toMatchObject({
        startTime: "0545",
        endTime: "0630",
        locationId: newLocation.id,
        description: "Meet at the new track",
        name: "Renamed Series",
        isPrivate: true,
      });
      expect(byId.get(changed.id)).toMatchObject({
        seriesException: "different-time",
        startTime: "0630",
        endTime: "0715",
        locationId: awayLocation.id,
        description: "Turkey Bowl at the park",
        name: "Turkey Bowl",
        // Privacy always follows the series.
        isPrivate: true,
      });
      expect(byId.get(drifted.id)).toMatchObject({
        name: "Renamed Series",
        description: "Meet at the new track",
        startTime: "0545",
      });
      expect(byId.get(longer.id)).toMatchObject({
        startTime: "0530",
        endTime: "0700",
        // Fields the date didn't change still follow the series.
        locationId: newLocation.id,
        name: "Renamed Series",
      });
    });

    it("should carry a series change to a date whose old value was null", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const series = await createTestSeries(ao.id, null, {
        startDate: "2026-04-01",
        endDate: "2026-04-30",
        description: null,
      });
      await createEventInstancesForSeries(db, series, 4, "2026-04-01");
      const [marked, unmarked] = await db
        .select({ id: schema.eventInstances.id })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id))
        .orderBy(schema.eventInstances.startDate);
      if (!marked || !unmarked) throw new Error("Expected two instances");
      // Marked, with the same null description as the series: only the
      // null-safe comparison lets it take the new description.
      await db
        .update(schema.eventInstances)
        .set({ seriesException: "different-time" })
        .where(eq(schema.eventInstances.id, marked.id));

      await updateFutureInstances(
        db,
        { ...series, description: "Now with directions" },
        "2026-04-01",
        { previous: series },
      );

      const rows = await db
        .select({
          id: schema.eventInstances.id,
          description: schema.eventInstances.description,
        })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));
      const descriptionOf = (id: number) =>
        rows.find((row) => row.id === id)?.description;
      expect(descriptionOf(marked.id)).toBe("Now with directions");
      expect(descriptionOf(unmarked.id)).toBe("Now with directions");
    });

    it("should return 0 when there are no future instances", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "monday",
        recurrencePattern: "weekly",
        startDate: "2026-04-01",
        endDate: "2026-04-15",
      });

      // Create instances in the past (won't match a far-future cutoff)
      await createEventInstancesForSeries(db, series, 4, "2026-04-01");

      const updatedCount = await updateFutureInstances(
        db,
        series,
        "2099-01-01",
      );
      expect(updatedCount).toBe(0);
    });

    it("leaves a date on its new series when that date moves while the update waits", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const eventType = await createTestEventType();
      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "tuesday",
        recurrencePattern: "weekly",
        startDate: "2026-04-01",
        endDate: "2026-05-31",
        name: "Original Series",
      });
      const other = await createTestSeries(ao.id, null, {
        dayOfWeek: "friday",
        recurrencePattern: "weekly",
        startDate: "2026-04-03",
        endDate: "2026-05-31",
        name: "Other Series",
      });
      await createEventInstancesForSeries(db, series, 4, "2026-04-01");

      const instances = await db
        .select({
          id: schema.eventInstances.id,
          name: schema.eventInstances.name,
        })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id))
        .orderBy(schema.eventInstances.id);
      const moved = instances[0];
      const stayed = instances[1];
      if (!moved || !stayed) throw new Error("Expected two instances");

      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let rowMoved!: () => void;
      const movedRow = new Promise<void>((resolve) => {
        rowMoved = resolve;
      });
      const mover = db.transaction(async (tx) => {
        await tx
          .update(schema.eventInstances)
          .set({ seriesId: other.id })
          .where(eq(schema.eventInstances.id, moved.id));
        rowMoved();
        await gate;
      });

      const waitForLock = async () => {
        const deadline = Date.now() + 5_000;
        while (Date.now() < deadline) {
          const waiting = await db.execute(
            sql`SELECT pid FROM pg_stat_activity
                WHERE datname = current_database()
                  AND wait_event_type = 'Lock'
                  AND pid <> pg_backend_pid()`,
          );
          if (waiting.length > 0) return;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        throw new Error("updateFutureInstances never waited on the date row");
      };

      await movedRow;
      const updater = updateFutureInstances(
        db,
        { ...series, name: "Swept Name", eventTypeIds: [eventType.id] },
        "2026-04-01",
      );

      try {
        await waitForLock();
        release();
        await mover;
        const updatedCount = await updater;
        expect(updatedCount).toBe(instances.length - 1);

        const [movedAfter] = await db
          .select({
            seriesId: schema.eventInstances.seriesId,
            name: schema.eventInstances.name,
          })
          .from(schema.eventInstances)
          .where(eq(schema.eventInstances.id, moved.id));
        expect(movedAfter).toMatchObject({
          seriesId: other.id,
          name: moved.name,
        });

        const [stayedAfter] = await db
          .select({
            seriesId: schema.eventInstances.seriesId,
            name: schema.eventInstances.name,
          })
          .from(schema.eventInstances)
          .where(eq(schema.eventInstances.id, stayed.id));
        expect(stayedAfter).toMatchObject({
          seriesId: series.id,
          name: "Swept Name",
        });

        const links = await db
          .select({
            eventInstanceId: schema.eventInstancesXEventTypes.eventInstanceId,
          })
          .from(schema.eventInstancesXEventTypes)
          .where(
            inArray(schema.eventInstancesXEventTypes.eventInstanceId, [
              moved.id,
              stayed.id,
            ]),
          );
        expect(links.map((link) => link.eventInstanceId)).toEqual([stayed.id]);
      } finally {
        release();
        await Promise.allSettled([mover, updater]);
      }
    }, 20_000);
  });

  describe("recreateFutureInstances", () => {
    it("should create expected last Mondays when recreating an empty monthly series", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "tuesday",
        recurrencePattern: "monthly",
        recurrenceInterval: 1,
        indexWithinInterval: 0,
        startDate: "2026-01-01",
        endDate: "2026-04-30",
      });

      const beforeInstances = await db
        .select({ id: schema.eventInstances.id })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));
      expect(beforeInstances).toEqual([]);

      const result = await recreateFutureInstances(
        db,
        { ...series, dayOfWeek: "monday" },
        "2026-01-01",
        4,
      );
      const instances = await db
        .select({ startDate: schema.eventInstances.startDate })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      expect(result.deleted).toBe(0);
      expect(result.created).toBe(4);
      expect(instances.map(({ startDate }) => startDate).sort()).toEqual([
        "2026-01-26",
        "2026-02-23",
        "2026-03-30",
        "2026-04-27",
      ]);
    });

    it("should delete and recreate instances for structural changes", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "monday",
        recurrencePattern: "weekly",
        startDate: "2026-04-01",
        endDate: "2026-06-30",
      });

      // Create initial instances
      await createEventInstancesForSeries(db, series, 4, "2026-04-01");

      const beforeInstances = await db
        .select()
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      // Recreate with a structural change (e.g. changed dayOfWeek)
      const updatedSeries: SeriesData = {
        ...series,
        dayOfWeek: "wednesday",
      };

      const result = await recreateFutureInstances(
        db,
        updatedSeries,
        "2026-04-01",
        4,
      );

      expect(result.deleted).toBe(beforeInstances.length);
      expect(result.created).toBeGreaterThan(0);

      // Verify new instances exist and are all on Wednesdays
      const newInstances = await db
        .select()
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      expect(newInstances.length).toBe(result.created);
      for (const inst of newInstances) {
        const date = new Date(inst.startDate + "T12:00:00Z");
        expect(date.getUTCDay()).toBe(3); // Wednesday = 3
      }
    });

    it("should preserve pre-cutoff instances and recreate post-cutoff", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "tuesday",
        recurrencePattern: "weekly",
        startDate: "2026-04-01",
        endDate: "2026-05-31",
      });

      await createEventInstancesForSeries(db, series, 4, "2026-04-01");

      const allBefore = await db
        .select()
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      const preCutoff = allBefore.filter((i) => i.startDate < "2026-05-01");

      const result = await recreateFutureInstances(db, series, "2026-05-01", 4);

      // Pre-cutoff instances should still exist
      const remaining = await db
        .select()
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      const remainingPreCutoff = remaining.filter(
        (i) => i.startDate < "2026-05-01",
      );

      expect(remainingPreCutoff.length).toBe(preCutoff.length);
      expect(result.deleted).toBeGreaterThan(0);
      expect(result.created).toBeGreaterThan(0);
    });

    it("should keep an every-other-month last-weekday series in phase when recreated off-cycle", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "monday",
        recurrencePattern: "monthly",
        recurrenceInterval: 2,
        indexWithinInterval: 0,
        startDate: "2026-01-01",
        endDate: "2026-06-30",
      });

      await createEventInstancesForSeries(db, series, 4, "2026-01-01");

      const result = await recreateFutureInstances(db, series, "2026-02-01", 4);
      const instances = await db
        .select({ startDate: schema.eventInstances.startDate })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      expect(result.deleted).toBe(2);
      expect(result.created).toBe(2);
      expect(instances.map(({ startDate }) => startDate).sort()).toEqual([
        "2026-01-26",
        "2026-03-30",
        "2026-05-25",
      ]);
    });

    it("should keep an every-other-month numbered-occurrence series in phase when recreated off-cycle", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      // Second Monday, every other month, starting on 2026-01-12.
      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "monday",
        recurrencePattern: "monthly",
        recurrenceInterval: 2,
        indexWithinInterval: 2,
        startDate: "2026-01-12",
        endDate: "2026-06-30",
      });

      const expectedDates = ["2026-01-12", "2026-03-09", "2026-05-11"];

      await createEventInstancesForSeries(db, series, 4, "2026-01-12");
      const before = await db
        .select({ startDate: schema.eventInstances.startDate })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      expect(before.map(({ startDate }) => startDate).sort()).toEqual(
        expectedDates,
      );

      const result = await recreateFutureInstances(db, series, "2026-02-01", 4);
      const after = await db
        .select({ startDate: schema.eventInstances.startDate })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      expect(result.deleted).toBe(2);
      expect(result.created).toBe(2);
      expect(after.map(({ startDate }) => startDate).sort()).toEqual(
        expectedDates,
      );
    });

    it("should keep a biweekly series in phase when recreated mid-cycle", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "wednesday",
        recurrencePattern: "weekly",
        recurrenceInterval: 2,
        startDate: "2026-04-01",
        endDate: "2026-05-31",
      });

      await createEventInstancesForSeries(db, series, 4, "2026-04-01");

      await recreateFutureInstances(db, series, "2026-04-08", 4);
      const instances = await db
        .select({ startDate: schema.eventInstances.startDate })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      expect(instances.map(({ startDate }) => startDate).sort()).toEqual([
        "2026-04-01",
        "2026-04-15",
        "2026-04-29",
        "2026-05-13",
        "2026-05-27",
      ]);
    });

    it("should count a numbered occurrence that falls on the series start date once", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      // 2026-01-12 is the second Monday of January.
      const series = await createTestSeries(ao.id, null, {
        dayOfWeek: "monday",
        recurrencePattern: "monthly",
        recurrenceInterval: 1,
        indexWithinInterval: 2,
        startDate: "2026-01-12",
        endDate: "2026-03-31",
      });

      await createEventInstancesForSeries(db, series, 4, "2026-01-12");
      const instances = await db
        .select({ startDate: schema.eventInstances.startDate })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.seriesId, series.id));

      expect(instances.map(({ startDate }) => startDate).sort()).toEqual([
        "2026-01-12",
        "2026-02-09",
        "2026-03-09",
      ]);
    });
  });
});
