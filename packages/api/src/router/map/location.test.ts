/**
 * Tests for Map Location Router endpoints
 *
 * These tests require:
 * - TEST_DATABASE_URL environment variable to be set
 * - Test database to be seeded with test data
 */

import { and, eq, schema, sql } from "@acme/db";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  cleanup,
  createAdminSession,
  createMixedOrgTree,
  createTestClient,
  db,
  getOrCreateF3NationOrg,
  mockAuthWithSession,
  uniqueId,
} from "../../__tests__/test-utils";
import { clearMapDataCache } from "../../lib/map-data-cache";
import { ORG_TREE_MAX_DEPTH } from "../../org-tree";

describe("Map Location Router", () => {
  // Track created entities for cleanup
  const createdEventIds: number[] = [];
  // Standalone instances (no seriesId) are not reached by cleanup.event's
  // cascade, and their location/org FKs would block the deletions below.
  const createdEventInstanceIds: number[] = [];
  const createdLocationIds: number[] = [];
  const createdOrgIds: number[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    // Tests write map data and read it straight back.
    clearMapDataCache();
  });

  afterAll(async () => {
    // Clean up in reverse order, respecting FK constraints
    for (const eventId of createdEventIds.reverse()) {
      try {
        await cleanup.event(eventId);
      } catch {
        // Ignore errors during cleanup
      }
    }
    for (const instanceId of createdEventInstanceIds.reverse()) {
      try {
        await db
          .delete(schema.eventInstances)
          .where(eq(schema.eventInstances.id, instanceId));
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

  // Helper to create test area (sits between the nation and a region)
  const createTestArea = async () => {
    const nationOrg = await getOrCreateF3NationOrg();
    const [area] = await db
      .insert(schema.orgs)
      .values({
        name: `Test Area ${uniqueId()}`,
        orgType: "area",
        parentId: nationOrg.id,
        isActive: true,
      })
      .returning();

    if (area) {
      createdOrgIds.push(area.id);
    }
    return area;
  };

  /**
   * Generic org level with an explicit parent, for building ancestor chains
   * beyond the real hierarchy for depth-boundary and cycle tests.
   * The recursive ancestor-active check
   * only walks `parentId`, so the `orgType` label here is arbitrary.
   */
  const createTestOrgLevel = async (parentId: number) => {
    const [org] = await db
      .insert(schema.orgs)
      .values({
        name: `Test Org Level ${uniqueId()}`,
        orgType: "sector",
        parentId,
        isActive: true,
      })
      .returning();

    if (org) {
      createdOrgIds.push(org.id);
    }
    return org;
  };

  // Helper to create test region
  const createTestRegion = async (opts?: {
    logoUrl?: string | null;
    parentId?: number;
  }) => {
    const nationOrg = await getOrCreateF3NationOrg();
    const [region] = await db
      .insert(schema.orgs)
      .values({
        name: `Test Region ${uniqueId()}`,
        orgType: "region",
        parentId: opts?.parentId ?? nationOrg.id,
        isActive: true,
        ...(opts?.logoUrl !== undefined ? { logoUrl: opts.logoUrl } : {}),
      })
      .returning();

    if (region) {
      createdOrgIds.push(region.id);
    }
    return region;
  };

  // Helper to create test AO
  const createTestAO = async (
    regionId: number,
    opts?: { logoUrl?: string | null },
  ) => {
    const [ao] = await db
      .insert(schema.orgs)
      .values({
        name: `Test AO ${uniqueId()}`,
        orgType: "ao",
        parentId: regionId,
        isActive: true,
        ...(opts?.logoUrl !== undefined ? { logoUrl: opts.logoUrl } : {}),
      })
      .returning();

    if (ao) {
      createdOrgIds.push(ao.id);
    }
    return ao;
  };

  // Helper to create test location
  const createTestLocation = async (orgId: number) => {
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

  /**
   * Postgres `CURRENT_DATE` as a `YYYY-MM-DD` string.
   *
   * The router's date window compares `start_date`/`end_date` against
   * `CURRENT_DATE`, which the *database session's* timezone resolves. Anchoring
   * the boundary fixtures on the value the database itself reports keeps them
   * deterministic even when the test process runs in a different timezone.
   */
  const getDbCurrentDate = async (): Promise<string> => {
    const rows = await db.execute<{ today: string }>(
      sql`SELECT CURRENT_DATE::text AS today`,
    );
    const today = rows[0]?.today;
    if (!today) {
      throw new Error("Failed to read CURRENT_DATE from the test database");
    }
    return today;
  };

  /** Shifts a `YYYY-MM-DD` string by whole days using UTC math (DST-proof). */
  const shiftDays = (isoDate: string, days: number): string => {
    const [year, month, day] = isoDate.split("-").map(Number);
    if (year == null || month == null || day == null) {
      throw new Error(`Unexpected date string: ${isoDate}`);
    }
    return new Date(Date.UTC(year, month - 1, day + days))
      .toISOString()
      .split("T")[0]!;
  };

  /**
   * Tomorrow as the *database* reports it, so inclusion fixtures land inside
   * the `CURRENT_DATE`..`CURRENT_DATE + 30 days` window the router filters on
   * regardless of the test process's timezone.
   */
  const getDbTomorrow = async (): Promise<string> =>
    shiftDays(await getDbCurrentDate(), 1);

  // Helper to create a test event with explicit start/end dates
  const createDatedEvent = async (opts: {
    aoId: number;
    locationId: number;
    label: string;
    dayOfWeek: (typeof schema.events.$inferInsert)["dayOfWeek"];
    startDate: string;
    endDate?: string | null;
    recurrencePattern?: "weekly" | "monthly" | null;
    recurrenceInterval?: number | null;
    indexWithinInterval?: number | null;
  }) => {
    const [event] = await db
      .insert(schema.events)
      .values({
        name: `${opts.label} ${uniqueId()}`,
        orgId: opts.aoId,
        locationId: opts.locationId,
        dayOfWeek: opts.dayOfWeek,
        startTime: "0530",
        isActive: true,
        highlight: false,
        startDate: opts.startDate,
        endDate: opts.endDate ?? null,
        ...(opts.recurrencePattern !== undefined
          ? { recurrencePattern: opts.recurrencePattern }
          : {}),
        ...(opts.recurrenceInterval !== undefined
          ? { recurrenceInterval: opts.recurrenceInterval }
          : {}),
        ...(opts.indexWithinInterval !== undefined
          ? { indexWithinInterval: opts.indexWithinInterval }
          : {}),
        isPrivate: false,
      })
      .returning();

    if (!event) throw new Error(`Failed to create event: ${opts.label}`);
    createdEventIds.push(event.id);
    return event;
  };

  /**
   * Builds a region + AO + location carrying one event per date-window case, so a
   * single query response can be asserted against every boundary at once.
   *
   * `today` is the database's `CURRENT_DATE`; the window is
   * `start_date <= today + 6 days AND (end_date IS NULL OR end_date >= today)`.
   */
  const createDateWindowFixture = async () => {
    const today = await getDbCurrentDate();

    const region = await createTestRegion();
    if (!region) throw new Error("Failed to create test region");
    const ao = await createTestAO(region.id);
    if (!ao) throw new Error("Failed to create test AO");
    const location = await createTestLocation(region.id);
    if (!location) throw new Error("Failed to create test location");

    const base = { aoId: ao.id, locationId: location.id } as const;

    // Included: starts exactly on the last day of the six-day window.
    const startsOnBoundary = await createDatedEvent({
      ...base,
      label: "Starts On Boundary",
      dayOfWeek: "monday",
      startDate: shiftDays(today, 6),
    });

    // Excluded: starts one day past the six-day window.
    const startsPastBoundary = await createDatedEvent({
      ...base,
      label: "Starts Past Boundary",
      dayOfWeek: "tuesday",
      startDate: shiftDays(today, 7),
    });

    // Included: ends today — the last day it should still be shown.
    const endsToday = await createDatedEvent({
      ...base,
      label: "Ends Today",
      dayOfWeek: "wednesday",
      startDate: shiftDays(today, -30),
      endDate: today,
    });

    // Excluded: ended yesterday.
    const endedYesterday = await createDatedEvent({
      ...base,
      label: "Ended Yesterday",
      dayOfWeek: "thursday",
      startDate: shiftDays(today, -30),
      endDate: shiftDays(today, -1),
    });

    // Included: open-ended recurring event with no end date.
    const noEndDate = await createDatedEvent({
      ...base,
      label: "No End Date",
      dayOfWeek: "friday",
      startDate: shiftDays(today, -30),
      endDate: null,
    });

    return {
      today,
      location,
      included: [startsOnBoundary, endsToday, noEndDate],
      excluded: [startsPastBoundary, endedYesterday],
    };
  };

  describe("eventsAndLocations", () => {
    it("should inherit region logo when AO has no logo", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const regionLogo = "https://example.com/region-logo.png";

      // Create region with a custom logo, AO without one
      const region = await createTestRegion({ logoUrl: regionLogo });
      if (!region) throw new Error("Failed to create test region");

      const ao = await createTestAO(region.id, { logoUrl: null });
      if (!ao) throw new Error("Failed to create test AO");

      const location = await createTestLocation(region.id);
      if (!location) throw new Error("Failed to create test location");

      const [event] = await db
        .insert(schema.events)
        .values({
          name: `Logo Inherit Event ${uniqueId()}`,
          orgId: ao.id,
          locationId: location.id,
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

      const client = createTestClient();
      const result = await client.map.location.eventsAndLocations();

      // Map data format: [locationId, name, logo, lat, lon, fullAddress, events[]]
      const locationData = result.find(
        (loc: [number, ...unknown[]]) => loc[0] === location.id,
      );

      expect(locationData).toBeDefined();
      // logo is at index 2; should be the region logo since AO has none
      expect(locationData?.[2]).toBe(regionLogo);
    });

    it("should use AO logo when AO has its own logo", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const regionLogo = "https://example.com/region-logo2.png";
      const aoLogo = "https://example.com/ao-logo.png";

      // Create region with a logo and AO with its own logo
      const region = await createTestRegion({ logoUrl: regionLogo });
      if (!region) throw new Error("Failed to create test region");

      const ao = await createTestAO(region.id, { logoUrl: aoLogo });
      if (!ao) throw new Error("Failed to create test AO");

      const location = await createTestLocation(region.id);
      if (!location) throw new Error("Failed to create test location");

      const [event] = await db
        .insert(schema.events)
        .values({
          name: `AO Logo Event ${uniqueId()}`,
          orgId: ao.id,
          locationId: location.id,
          dayOfWeek: "tuesday",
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

      const client = createTestClient();
      const result = await client.map.location.eventsAndLocations();

      const locationData = result.find(
        (loc: [number, ...unknown[]]) => loc[0] === location.id,
      );

      expect(locationData).toBeDefined();
      // AO's own logo should take precedence over region logo
      expect(locationData?.[2]).toBe(aoLogo);
    });

    it("should return locations with events for the map", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const client = createTestClient();
      const result = await client.map.location.eventsAndLocations();

      expect(Array.isArray(result)).toBe(true);
    });

    it("should exclude private events from map data", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) return;

      const ao = await createTestAO(region.id);
      if (!ao) return;

      const location = await createTestLocation(region.id);
      if (!location) return;

      // Create a public event (should appear on map)
      const [publicEvent] = await db
        .insert(schema.events)
        .values({
          name: `Public Map Event ${uniqueId()}`,
          orgId: ao.id,
          locationId: location.id,
          dayOfWeek: "monday",
          startTime: "0530",
          isActive: true,
          highlight: false,
          startDate: "2026-01-01",
          isPrivate: false,
        })
        .returning();

      if (publicEvent) {
        createdEventIds.push(publicEvent.id);
      }

      // Create a private event (should NOT appear on map)
      const [privateEvent] = await db
        .insert(schema.events)
        .values({
          name: `Private Map Event ${uniqueId()}`,
          orgId: ao.id,
          locationId: location.id,
          dayOfWeek: "tuesday",
          startTime: "0600",
          isActive: true,
          highlight: false,
          startDate: "2026-01-01",
          isPrivate: true,
        })
        .returning();

      if (privateEvent) {
        createdEventIds.push(privateEvent.id);
      }

      const client = createTestClient();
      const result = await client.map.location.eventsAndLocations();

      // Find the location in the results
      // Map data format: [locationId, name, logo, lat, lon, fullAddress, events[]]
      const locationData = result.find(
        (loc: [number, ...unknown[]]) => loc[0] === location.id,
      );

      if (locationData) {
        // Events are at index 6 in the tuple
        const events = locationData[6] as [number, ...unknown[]][];

        // Public event should be in the events
        const hasPublicEvent = events.some(
          (event: [number, ...unknown[]]) => event[0] === publicEvent?.id,
        );
        expect(hasPublicEvent).toBe(true);

        // Private event should NOT be in the events
        const hasPrivateEvent = events.some(
          (event: [number, ...unknown[]]) => event[0] === privateEvent?.id,
        );
        expect(hasPrivateEvent).toBe(false);
      }
    });

    it("should exclude inactive events from map data", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) return;

      const ao = await createTestAO(region.id);
      if (!ao) return;

      const location = await createTestLocation(region.id);
      if (!location) return;

      // Create an inactive event (should NOT appear on map)
      const [inactiveEvent] = await db
        .insert(schema.events)
        .values({
          name: `Inactive Map Event ${uniqueId()}`,
          orgId: ao.id,
          locationId: location.id,
          dayOfWeek: "wednesday",
          startTime: "0700",
          isActive: false,
          highlight: false,
          startDate: "2026-01-01",
          isPrivate: false,
        })
        .returning();

      if (inactiveEvent) {
        createdEventIds.push(inactiveEvent.id);
      }

      const client = createTestClient();
      const result = await client.map.location.eventsAndLocations();

      // Find the location in the results
      const locationData = result.find(
        (loc: [number, ...unknown[]]) => loc[0] === location.id,
      );

      if (locationData) {
        const events = locationData[6] as [number, ...unknown[]][];

        // Inactive event should NOT be in the events
        const hasInactiveEvent = events.some(
          (event: [number, ...unknown[]]) => event[0] === inactiveEvent?.id,
        );
        expect(hasInactiveEvent).toBe(false);
      }
    });

    describe("AO grouping", () => {
      it("should include per-event AO name when multiple AOs share a location", async () => {
        const session = await createAdminSession();
        await mockAuthWithSession(session);

        const region = await createTestRegion();
        if (!region) throw new Error("Failed to create test region");

        // Create two AOs with known names under the same region
        const redFoxName = `Red Fox ${uniqueId()}`;
        const ppName = `Pavement Pounders ${uniqueId()}`;

        const [redFoxAo] = await db
          .insert(schema.orgs)
          .values({
            name: redFoxName,
            orgType: "ao",
            parentId: region.id,
            isActive: true,
          })
          .returning();
        if (!redFoxAo) throw new Error("Failed to create Red Fox AO");
        createdOrgIds.push(redFoxAo.id);

        const [ppAo] = await db
          .insert(schema.orgs)
          .values({
            name: ppName,
            orgType: "ao",
            parentId: region.id,
            isActive: true,
          })
          .returning();
        if (!ppAo) throw new Error("Failed to create Pavement Pounders AO");
        createdOrgIds.push(ppAo.id);

        // Both AOs share the same location
        const location = await createTestLocation(region.id);
        if (!location) throw new Error("Failed to create test location");

        const [rfEvent] = await db
          .insert(schema.events)
          .values({
            name: `RF Event ${uniqueId()}`,
            orgId: redFoxAo.id,
            locationId: location.id,
            dayOfWeek: "saturday",
            startTime: "0700",
            isActive: true,
            highlight: false,
            startDate: "2026-01-01",
            isPrivate: false,
          })
          .returning();
        if (rfEvent) createdEventIds.push(rfEvent.id);

        const [ppEvent] = await db
          .insert(schema.events)
          .values({
            name: `PP Event ${uniqueId()}`,
            orgId: ppAo.id,
            locationId: location.id,
            dayOfWeek: "friday",
            startTime: "0530",
            isActive: true,
            highlight: false,
            startDate: "2026-01-01",
            isPrivate: false,
          })
          .returning();
        if (ppEvent) createdEventIds.push(ppEvent.id);

        const client = createTestClient();
        const result = await client.map.location.eventsAndLocations();

        const locationData = result.find(
          (loc: [number, ...unknown[]]) => loc[0] === location.id,
        );
        expect(locationData).toBeDefined();

        // Events are at tuple index 6
        const events = locationData![6] as unknown[][];
        expect(events.length).toBe(2);

        // Event tuple index 5 is aoName
        const aoNames = events.map((e) => e[5] as string);
        expect(aoNames).toContain(redFoxName);
        expect(aoNames).toContain(ppName);
      });

      it("should group multiple events under the same AO name", async () => {
        const session = await createAdminSession();
        await mockAuthWithSession(session);

        const region = await createTestRegion();
        if (!region) throw new Error("Failed to create test region");

        const aoName = `Single AO ${uniqueId()}`;
        const [ao] = await db
          .insert(schema.orgs)
          .values({
            name: aoName,
            orgType: "ao",
            parentId: region.id,
            isActive: true,
          })
          .returning();
        if (!ao) throw new Error("Failed to create test AO");
        createdOrgIds.push(ao.id);

        const location = await createTestLocation(region.id);
        if (!location) throw new Error("Failed to create test location");

        const [event1] = await db
          .insert(schema.events)
          .values({
            name: `Event A ${uniqueId()}`,
            orgId: ao.id,
            locationId: location.id,
            dayOfWeek: "monday",
            startTime: "0530",
            isActive: true,
            highlight: false,
            startDate: "2026-01-01",
            isPrivate: false,
          })
          .returning();
        if (event1) createdEventIds.push(event1.id);

        const [event2] = await db
          .insert(schema.events)
          .values({
            name: `Event B ${uniqueId()}`,
            orgId: ao.id,
            locationId: location.id,
            dayOfWeek: "wednesday",
            startTime: "0600",
            isActive: true,
            highlight: false,
            startDate: "2026-01-01",
            isPrivate: false,
          })
          .returning();
        if (event2) createdEventIds.push(event2.id);

        const client = createTestClient();
        const result = await client.map.location.eventsAndLocations();

        const locationData = result.find(
          (loc: [number, ...unknown[]]) => loc[0] === location.id,
        );
        expect(locationData).toBeDefined();

        const events = locationData![6] as unknown[][];
        expect(events.length).toBe(2);

        // Both events should carry the same AO name (tuple index 5)
        const aoNames = events.map((e) => e[5] as string);
        expect(aoNames).toEqual([aoName, aoName]);
      });
    });

    it("should only show active public events on the map", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) return;

      const ao = await createTestAO(region.id);
      if (!ao) return;

      const location = await createTestLocation(region.id);
      if (!location) return;

      // Create an active public event (should appear)
      const [activePublicEvent] = await db
        .insert(schema.events)
        .values({
          name: `Active Public ${uniqueId()}`,
          orgId: ao.id,
          locationId: location.id,
          dayOfWeek: "thursday",
          startTime: "0530",
          isActive: true,
          highlight: false,
          startDate: "2026-01-01",
          isPrivate: false,
        })
        .returning();

      if (activePublicEvent) {
        createdEventIds.push(activePublicEvent.id);
      }

      // Create an inactive private event (should NOT appear - both conditions fail)
      const [inactivePrivateEvent] = await db
        .insert(schema.events)
        .values({
          name: `Inactive Private ${uniqueId()}`,
          orgId: ao.id,
          locationId: location.id,
          dayOfWeek: "friday",
          startTime: "0600",
          isActive: false,
          highlight: false,
          startDate: "2026-01-01",
          isPrivate: true,
        })
        .returning();

      if (inactivePrivateEvent) {
        createdEventIds.push(inactivePrivateEvent.id);
      }

      const client = createTestClient();
      const result = await client.map.location.eventsAndLocations();

      // Find the location in the results
      const locationData = result.find(
        (loc: [number, ...unknown[]]) => loc[0] === location.id,
      );

      if (locationData) {
        const events = locationData[6] as [number, ...unknown[]][];

        // Active public event should be in the events
        const hasActivePublic = events.some(
          (event: [number, ...unknown[]]) => event[0] === activePublicEvent?.id,
        );
        expect(hasActivePublic).toBe(true);

        // Inactive private event should NOT be in the events
        const hasInactivePrivate = events.some(
          (event: [number, ...unknown[]]) =>
            event[0] === inactivePrivateEvent?.id,
        );
        expect(hasInactivePrivate).toBe(false);
      }
    });
  });

  describe("regionsWithLocation", () => {
    const findRegion = <T extends { id: number }>(
      result: { regionsWithLocation: T[] },
      regionId: number,
    ) => result.regionsWithLocation.filter((r) => r.id === regionId);

    const insertLocation = async (
      orgId: number,
      opts: { lat?: number | null; lon?: number | null; isActive?: boolean },
    ) => {
      const [location] = await db
        .insert(schema.locations)
        .values({
          name: `Test Location ${uniqueId()}`,
          orgId,
          isActive: opts.isActive ?? true,
          latitude: opts.lat === undefined ? 35.5 : opts.lat,
          longitude: opts.lon === undefined ? -80.5 : opts.lon,
        })
        .returning();
      if (!location) throw new Error("Failed to create test location");
      createdLocationIds.push(location.id);
      return location;
    };

    it("returns one row per region, at its lowest-id located location", async () => {
      await mockAuthWithSession(await createAdminSession());
      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");
      await createTestAO(region.id);
      await createTestAO(region.id);
      await createTestAO(region.id);
      // No coordinates: skipped even though it has the lowest id.
      await insertLocation(region.id, { lat: null, lon: null });
      const first = await insertLocation(region.id, { lat: 36.1, lon: -81.6 });
      await insertLocation(region.id, { lat: 37.0, lon: -82.0 });
      await insertLocation(region.id, { lat: 38.0, lon: -83.0 });

      const rows = findRegion(
        await createTestClient().map.location.regionsWithLocation(),
        region.id,
      );

      expect(rows).toEqual([
        expect.objectContaining({
          id: region.id,
          name: region.name,
          locationId: first.id,
          lat: 36.1,
          lon: -81.6,
        }),
      ]);
    });

    it("uses a child org's logo, preferring one that has a logo", async () => {
      await mockAuthWithSession(await createAdminSession());
      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");
      await createTestAO(region.id, { logoUrl: null });
      await createTestAO(region.id, { logoUrl: "" });
      await createTestAO(region.id, { logoUrl: "https://example.com/ao.png" });
      await insertLocation(region.id, {});

      const [row] = findRegion(
        await createTestClient().map.location.regionsWithLocation(),
        region.id,
      );

      expect(row?.logo).toBe("https://example.com/ao.png");
    });

    it("excludes inactive regions, regions without child orgs, and regions with no active located location", async () => {
      await mockAuthWithSession(await createAdminSession());
      const inactive = await createTestRegion();
      const childless = await createTestRegion();
      const noActiveLocation = await createTestRegion();
      if (!inactive || !childless || !noActiveLocation)
        throw new Error("Failed to create test regions");
      await db
        .update(schema.orgs)
        .set({ isActive: false })
        .where(eq(schema.orgs.id, inactive.id));
      await createTestAO(inactive.id);
      await insertLocation(inactive.id, {});
      await insertLocation(childless.id, {});
      await createTestAO(noActiveLocation.id);
      await insertLocation(noActiveLocation.id, { isActive: false });
      await insertLocation(noActiveLocation.id, { lat: null, lon: null });

      const result =
        await createTestClient().map.location.regionsWithLocation();

      expect(findRegion(result, inactive.id)).toEqual([]);
      expect(findRegion(result, childless.id)).toEqual([]);
      expect(findRegion(result, noActiveLocation.id)).toEqual([]);
    });

    it("skips a non-region org that has children and a located location", async () => {
      await mockAuthWithSession(await createAdminSession());
      const area = await createTestArea();
      if (!area) throw new Error("Failed to create test area");
      // An area qualifies on every other condition: it has a child region
      // and an active location with coordinates of its own.
      await createTestRegion({ parentId: area.id });
      await insertLocation(area.id, {});

      const result =
        await createTestClient().map.location.regionsWithLocation();

      expect(findRegion(result, area.id)).toEqual([]);
    });
  });

  /**
   * Counts active regions from the org rows, walking each parent chain here
   * rather than through the router's SQL, so a wrong count can't hide in the
   * expected value. The walk stops at ORG_TREE_MAX_DEPTH because public reads
   * ignore inactive ancestors beyond it; the bound also ends a parent cycle.
   */
  const countActiveRegionRows = async ({
    requireActiveAncestors,
  }: {
    requireActiveAncestors: boolean;
  }) => {
    const rows = await db
      .select({
        id: schema.orgs.id,
        parentId: schema.orgs.parentId,
        orgType: schema.orgs.orgType,
        isActive: schema.orgs.isActive,
      })
      .from(schema.orgs);
    const orgsById = new Map(rows.map((row) => [row.id, row]));
    const parentOf = (row: (typeof rows)[number]) =>
      row.parentId === null ? undefined : orgsById.get(row.parentId);
    const hasActiveAncestors = (row: (typeof rows)[number]) => {
      let ancestor = parentOf(row);
      for (let depth = 1; ancestor && depth <= ORG_TREE_MAX_DEPTH; depth++) {
        if (!ancestor.isActive) return false;
        ancestor = parentOf(ancestor);
      }
      return true;
    };
    return rows.filter(
      (row) =>
        row.orgType === "region" &&
        row.isActive &&
        (!requireActiveAncestors || hasActiveAncestors(row)),
    ).length;
  };

  describe("regions and regionCount", () => {
    it("lists a region with its logo and counts only active regions", async () => {
      await mockAuthWithSession(await createAdminSession());
      const client = createTestClient();
      const before = await countActiveRegionRows({
        requireActiveAncestors: false,
      });
      const region = await createTestRegion({
        logoUrl: "https://example.com/region.png",
      });
      if (!region) throw new Error("Failed to create test region");

      const { regions } = await client.map.location.regions();
      expect(regions).toEqual(
        expect.arrayContaining([
          {
            id: region.id,
            name: region.name,
            logo: "https://example.com/region.png",
            website: region.website,
          },
        ]),
      );
      expect((await client.map.location.regionCount()).count).toBe(before + 1);

      await db
        .update(schema.orgs)
        .set({ isActive: false })
        .where(eq(schema.orgs.id, region.id));
      expect((await client.map.location.regionCount()).count).toBe(before);
      expect(
        (await client.map.location.regions()).regions.some(
          (row) => row.id === region.id,
        ),
      ).toBe(true);
    });

    it("accepts a numeric region id sent as text", async () => {
      await mockAuthWithSession(null);
      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");
      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");

      const { aos } = await createTestClient().map.location.getAOsInRegion({
        regionId: ` ${region.id} `,
      });

      expect(aos).toEqual([
        { id: ao.id, name: ao.name, workouts: [], address: null },
      ]);
    });

    it("returns each AO's default location street and city as its address", async () => {
      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");

      const aoWithAddress = async (
        address: {
          addressStreet?: string | null;
          addressStreet2?: string | null;
          addressCity?: string | null;
          addressState?: string | null;
        } | null,
        opts: {
          locationIsActive?: boolean;
          workout?: "public" | "private" | "inactive" | "none";
        } = {},
      ) => {
        const ao = await createTestAO(region.id);
        if (!ao) throw new Error("Failed to create test AO");
        if (!address) return ao;
        const location = await createTestLocation(ao.id);
        if (!location) throw new Error("Failed to create test location");
        await db
          .update(schema.locations)
          .set({ ...address, isActive: opts.locationIsActive ?? true })
          .where(eq(schema.locations.id, location.id));
        await db
          .update(schema.orgs)
          .set({ defaultLocationId: location.id })
          .where(eq(schema.orgs.id, ao.id));
        const workout = opts.workout ?? "public";
        if (workout !== "none") {
          const event = await createDatedEvent({
            aoId: ao.id,
            locationId: location.id,
            label: "Address Workout",
            dayOfWeek: "monday",
            startDate: "2020-01-06",
          });
          await db
            .update(schema.events)
            .set({
              isPrivate: workout === "private",
              isActive: workout !== "inactive",
            })
            .where(eq(schema.events.id, event.id));
        }
        return ao;
      };

      const full = await aoWithAddress({
        addressStreet: " 123 Main St ",
        addressStreet2: "Suite 4",
        addressCity: "Wichita",
        addressState: "KS",
      });
      const cityOnly = await aoWithAddress({
        addressStreet: "  ",
        addressCity: "Wichita",
      });
      const streetOnly = await aoWithAddress({ addressStreet: "45 Oak Ave" });
      const blank = await aoWithAddress({
        addressStreet: "",
        addressCity: " ",
      });
      const noLocation = await aoWithAddress(null);
      const retiredLocation = await aoWithAddress(
        { addressStreet: "9 Rail Rd", addressCity: "Wichita" },
        { locationIsActive: false },
      );
      // Not on the public map: no workout, or only private or retired ones.
      const hidden = { addressStreet: "5 Quiet Ln", addressCity: "Wichita" };
      const noWorkout = await aoWithAddress(hidden, { workout: "none" });
      const privateWorkout = await aoWithAddress(hidden, {
        workout: "private",
      });
      const retiredWorkout = await aoWithAddress(hidden, {
        workout: "inactive",
      });
      // A location the AO owns but that isn't its default is not its address.
      const otherLocation = await createTestLocation(noLocation.id);
      if (!otherLocation) throw new Error("Failed to create test location");
      await db
        .update(schema.locations)
        .set({ addressStreet: "77 Elm St", addressCity: "Wichita" })
        .where(eq(schema.locations.id, otherLocation.id));

      const addresses = async () => {
        const { aos } = await createTestClient().map.location.getAOsInRegion({
          regionId: region.id,
        });
        return Object.fromEntries(aos.map(({ id, address }) => [id, address]));
      };
      const shared = {
        [full.id]: "123 Main St, Wichita",
        [cityOnly.id]: "Wichita",
        [streetOnly.id]: "45 Oak Ave",
        [blank.id]: null,
        [noLocation.id]: null,
        [retiredLocation.id]: null,
      };

      await mockAuthWithSession(null);
      expect(await addresses()).toEqual({
        ...shared,
        [noWorkout.id]: null,
        [privateWorkout.id]: null,
        [retiredWorkout.id]: null,
      });

      await mockAuthWithSession(await createAdminSession());
      expect(await addresses()).toEqual({
        ...shared,
        [noWorkout.id]: "5 Quiet Ln, Wichita",
        [privateWorkout.id]: "5 Quiet Ln, Wichita",
        [retiredWorkout.id]: "5 Quiet Ln, Wichita",
      });
    });
  });

  describe("public companion organization visibility", () => {
    const branches: {
      state: "active" | "retired region" | "retired area" | "retired AO";
      region: NonNullable<Awaited<ReturnType<typeof createTestRegion>>>;
      ao: NonNullable<Awaited<ReturnType<typeof createTestAO>>>;
      regionLocation: NonNullable<
        Awaited<ReturnType<typeof createTestLocation>>
      >;
      aoLocation: NonNullable<Awaited<ReturnType<typeof createTestLocation>>>;
      event: Awaited<ReturnType<typeof createDatedEvent>>;
    }[] = [];
    const baselineCounts = { anonymous: 0, signedIn: 0 };
    const baselineRegionCounts = { anonymous: 0, signedIn: 0 };

    beforeAll(async () => {
      await mockAuthWithSession(null);
      baselineCounts.anonymous =
        (await createTestClient().map.location.workoutCount()).count ?? 0;
      baselineRegionCounts.anonymous = await countActiveRegionRows({
        requireActiveAncestors: true,
      });
      await mockAuthWithSession(await createAdminSession());
      baselineCounts.signedIn =
        (await createTestClient().map.location.workoutCount()).count ?? 0;
      baselineRegionCounts.signedIn = await countActiveRegionRows({
        requireActiveAncestors: false,
      });

      for (const state of [
        "active",
        "retired region",
        "retired area",
        "retired AO",
      ] as const) {
        const area = await createTestArea();
        if (!area) throw new Error("Failed to create companion area");
        const region = await createTestRegion({ parentId: area.id });
        if (!region) throw new Error("Failed to create companion region");
        const ao = await createTestAO(region.id);
        if (!ao) throw new Error("Failed to create companion AO");
        const regionLocation = await createTestLocation(region.id);
        const aoLocation = await createTestLocation(ao.id);
        if (!regionLocation || !aoLocation)
          throw new Error("Failed to create companion locations");
        const event = await createDatedEvent({
          aoId: ao.id,
          locationId: aoLocation.id,
          label: `Companion ${state}`,
          dayOfWeek: "monday",
          startDate: "2026-01-01",
        });

        const retiredOrg =
          state === "retired region"
            ? region
            : state === "retired area"
              ? area
              : state === "retired AO"
                ? ao
                : null;
        if (retiredOrg) {
          await db
            .update(schema.orgs)
            .set({ isActive: false })
            .where(eq(schema.orgs.id, retiredOrg.id));
        }
        branches.push({ state, region, ao, regionLocation, aoLocation, event });
      }
    });

    it.each([false, true])(
      "filters region coordinates without changing signed-in results (signedIn=%s)",
      async (signedIn) => {
        await mockAuthWithSession(signedIn ? await createAdminSession() : null);
        const { regionsWithLocation } =
          await createTestClient().map.location.regionsWithLocation();

        for (const { state, region, regionLocation } of branches) {
          const visible =
            state !== "retired region" &&
            (signedIn || state !== "retired area");
          expect(
            regionsWithLocation.filter((row) => row.id === region.id),
          ).toEqual(
            visible
              ? [
                  expect.objectContaining({
                    id: region.id,
                    locationId: regionLocation.id,
                  }),
                ]
              : [],
          );
        }
      },
    );

    it.each([false, true])(
      "counts only eligible workouts without changing signed-in totals (signedIn=%s)",
      async (signedIn) => {
        await mockAuthWithSession(signedIn ? await createAdminSession() : null);
        const { count } = await createTestClient().map.location.workoutCount();

        expect(count).toBe(
          signedIn
            ? baselineCounts.signedIn + branches.length
            : baselineCounts.anonymous + 1,
        );
      },
    );

    it.each([false, true])(
      "counts active regions, leaving out retired branches when signed out (signedIn=%s)",
      async (signedIn) => {
        await mockAuthWithSession(signedIn ? await createAdminSession() : null);
        const { count } = await createTestClient().map.location.regionCount();

        // Signed in: every region but the retired one. Signed out: also not
        // the region under the retired area.
        expect(count).toBe(
          signedIn
            ? baselineRegionCounts.signedIn + branches.length - 1
            : baselineRegionCounts.anonymous + branches.length - 2,
        );
      },
    );

    it.each([false, true])(
      "filters location region names without changing signed-in lookups (signedIn=%s)",
      async (signedIn) => {
        await mockAuthWithSession(signedIn ? await createAdminSession() : null);
        const { lookup } =
          await createTestClient().map.location.locationIdToRegionNameLookup();

        for (const { state, region, regionLocation, aoLocation } of branches) {
          expect(lookup[regionLocation.id]).toBe(
            signedIn || !["retired region", "retired area"].includes(state)
              ? region.name
              : undefined,
          );
          expect(lookup[aoLocation.id]).toBe(
            signedIn || state === "active" ? region.name : undefined,
          );
        }
      },
    );

    it.each([false, true])(
      "filters AO workout names without changing signed-in results (signedIn=%s)",
      async (signedIn) => {
        await mockAuthWithSession(signedIn ? await createAdminSession() : null);

        for (const { state, region, ao, event } of branches) {
          const { aos } = await createTestClient().map.location.getAOsInRegion({
            regionId: region.id,
          });
          expect(aos).toEqual(
            state !== "retired AO" && (signedIn || state === "active")
              ? [
                  {
                    id: ao.id,
                    name: ao.name,
                    workouts: [event.name],
                    address: null,
                  },
                ]
              : [],
          );
        }
      },
    );

    it.each([false, true])(
      "keeps cached region data separate in either caller order (signedInFirst=%s)",
      async (signedInFirst) => {
        const retiredAreaBranch = branches.find(
          ({ state }) => state === "retired area",
        );
        if (!retiredAreaBranch)
          throw new Error("Missing retired-area companion fixture");

        for (const signedIn of [signedInFirst, !signedInFirst]) {
          await mockAuthWithSession(
            signedIn ? await createAdminSession() : null,
          );
          const { regionsWithLocation } =
            await createTestClient().map.location.regionsWithLocation();
          expect(
            regionsWithLocation.some(
              ({ id }) => id === retiredAreaBranch.region.id,
            ),
          ).toBe(signedIn);
        }
      },
    );
  });

  describe("upcomingInstances", () => {
    it("should return an instance's description only when it differs from its series' description", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");

      const location = await createTestLocation(region.id);
      if (!location) throw new Error("Failed to create test location");

      const seriesDescription = "Meet at the track\nBring a coupon";
      const [event] = await db
        .insert(schema.events)
        .values({
          name: `Described Series ${uniqueId()}`,
          orgId: ao.id,
          locationId: location.id,
          description: seriesDescription,
          dayOfWeek: "thursday",
          startTime: "0545",
          isActive: true,
          highlight: false,
          startDate: "2026-01-01",
          isPrivate: false,
        })
        .returning();

      if (!event) throw new Error("Failed to create series event");
      createdEventIds.push(event.id);

      const startDate = await getDbTomorrow();
      const editedNote = `No beatdown today, meet at the park ${uniqueId()}`;

      const [edited, copied, blank, reformatted] = await db
        .insert(schema.eventInstances)
        .values(
          [
            editedNote,
            seriesDescription,
            " \n ",
            // CRLF between lines as well as trailing: only the REPLACE fold
            // makes this match the series' LF text.
            "Meet at the track\r\nBring a coupon\r\n",
          ].map((description) => ({
            name: `Closed Instance ${uniqueId()}`,
            orgId: ao.id,
            seriesId: event.id,
            locationId: location.id,
            description,
            startDate,
            startTime: "0545",
            isActive: true,
            highlight: false,
            isPrivate: false,
            seriesException: "closed" as const,
          })),
        )
        .returning({ id: schema.eventInstances.id });
      if (!edited || !copied || !blank || !reformatted)
        throw new Error("Failed to create instances");
      createdEventInstanceIds.push(
        edited.id,
        copied.id,
        blank.id,
        reformatted.id,
      );

      const [oneOff] = await db
        .insert(schema.eventInstances)
        .values({
          name: `One-off ${uniqueId()}`,
          orgId: ao.id,
          seriesId: null,
          locationId: location.id,
          description: "Annual Turkey Bowl",
          startDate,
          startTime: "0700",
          isActive: true,
          highlight: false,
          isPrivate: false,
        })
        .returning({ id: schema.eventInstances.id });
      if (!oneOff) throw new Error("Failed to create one-off instance");
      createdEventInstanceIds.push(oneOff.id);

      const client = createTestClient();
      const result = await client.map.location.upcomingInstances();
      const descriptionOf = (id: number) =>
        result.find((instance) => instance.id === id)?.description;

      expect(descriptionOf(edited.id)).toBe(editedNote);
      expect(descriptionOf(copied.id)).toBeNull();
      expect(descriptionOf(blank.id)).toBeNull();
      expect(descriptionOf(reformatted.id)).toBeNull();
      expect(descriptionOf(oneOff.id)).toBe("Annual Turkey Bowl");
    });

    it("should use the region's logo when a one-off's AO logo is empty", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const regionLogo = `https://example.com/region-${uniqueId()}.png`;
      const region = await createTestRegion({ logoUrl: regionLogo });
      if (!region) throw new Error("Failed to create test region");
      const ao = await createTestAO(region.id, { logoUrl: "" });
      if (!ao) throw new Error("Failed to create test AO");
      const location = await createTestLocation(region.id);
      if (!location) throw new Error("Failed to create test location");

      const [oneOff] = await db
        .insert(schema.eventInstances)
        .values({
          name: `Logo One-off ${uniqueId()}`,
          orgId: ao.id,
          seriesId: null,
          locationId: location.id,
          startDate: await getDbTomorrow(),
          startTime: "0700",
          isActive: true,
          highlight: false,
          isPrivate: false,
        })
        .returning({ id: schema.eventInstances.id });
      if (!oneOff) throw new Error("Failed to create one-off instance");
      createdEventInstanceIds.push(oneOff.id);

      const client = createTestClient();
      const result = await client.map.location.upcomingInstances();
      expect(result.find((row) => row.id === oneOff.id)?.aoLogo).toBe(
        regionLogo,
      );
    });

    it("should include a series-linked instance when the parent event has no location", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");

      const instanceLocation = await createTestLocation(region.id);
      if (!instanceLocation) throw new Error("Failed to create test location");

      const [event] = await db
        .insert(schema.events)
        .values({
          name: `Roving Series ${uniqueId()}`,
          orgId: ao.id,
          locationId: null,
          dayOfWeek: "monday",
          startTime: "0530",
          isActive: true,
          highlight: false,
          startDate: "2026-01-01",
          isPrivate: false,
        })
        .returning();

      if (!event) throw new Error("Failed to create roving series event");
      createdEventIds.push(event.id);

      const startDate = await getDbTomorrow();

      await db.insert(schema.eventInstances).values({
        name: `Roving Instance ${uniqueId()}`,
        orgId: ao.id,
        seriesId: event.id,
        locationId: instanceLocation.id,
        startDate,
        startTime: "0600",
        endTime: "0700",
        isActive: true,
        highlight: false,
        isPrivate: false,
      });

      const client = createTestClient();
      const result = await client.map.location.upcomingInstances();

      const rovingInstance = result.find(
        (instance) => instance.seriesId === event.id,
      );

      expect(rovingInstance).toEqual(
        expect.objectContaining({
          seriesId: event.id,
          locationId: instanceLocation.id,
          lat: instanceLocation.latitude,
          lon: instanceLocation.longitude,
          aoName: ao.name,
        }),
      );
    });

    it("should include a series-linked instance whose location differs from its parent event's location", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");

      const parentLocation = await createTestLocation(region.id);
      const awayLocation = await createTestLocation(region.id);
      if (!parentLocation || !awayLocation)
        throw new Error("Failed to create test locations");

      // Parent series has a concrete location, so neither the exception branch
      // nor the null-parent-location branch of the predicate applies here.
      const [event] = await db
        .insert(schema.events)
        .values({
          name: `Anchored Series ${uniqueId()}`,
          orgId: ao.id,
          locationId: parentLocation.id,
          dayOfWeek: "monday",
          startTime: "0530",
          isActive: true,
          highlight: false,
          startDate: "2026-01-01",
          isPrivate: false,
        })
        .returning();

      if (!event) throw new Error("Failed to create anchored series event");
      createdEventIds.push(event.id);

      const startDate = await getDbTomorrow();

      await db.insert(schema.eventInstances).values({
        name: `Away Instance ${uniqueId()}`,
        orgId: ao.id,
        seriesId: event.id,
        locationId: awayLocation.id,
        startDate,
        startTime: "0600",
        endTime: "0700",
        isActive: true,
        highlight: false,
        isPrivate: false,
        // No seriesException — the location difference alone must qualify it.
        seriesException: null,
      });

      const client = createTestClient();
      const result = await client.map.location.upcomingInstances();

      const awayInstance = result.find(
        (instance) =>
          instance.seriesId === event.id &&
          instance.locationId === awayLocation.id,
      );

      expect(awayInstance).toEqual(
        expect.objectContaining({
          seriesId: event.id,
          locationId: awayLocation.id,
          lat: awayLocation.latitude,
          lon: awayLocation.longitude,
          seriesException: null,
        }),
      );
    });

    it("should exclude a series-linked instance sitting at its parent event's location", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");

      const parentLocation = await createTestLocation(region.id);
      if (!parentLocation) throw new Error("Failed to create test location");

      const [event] = await db
        .insert(schema.events)
        .values({
          name: `Same Location Series ${uniqueId()}`,
          orgId: ao.id,
          locationId: parentLocation.id,
          dayOfWeek: "monday",
          startTime: "0530",
          isActive: true,
          highlight: false,
          startDate: "2026-01-01",
          isPrivate: false,
        })
        .returning();

      if (!event) throw new Error("Failed to create series event");
      createdEventIds.push(event.id);

      const startDate = await getDbTomorrow();

      await db.insert(schema.eventInstances).values({
        name: `Ordinary Instance ${uniqueId()}`,
        orgId: ao.id,
        seriesId: event.id,
        locationId: parentLocation.id,
        startDate,
        startTime: "0530",
        isActive: true,
        highlight: false,
        isPrivate: false,
        seriesException: null,
      });

      const client = createTestClient();
      const result = await client.map.location.upcomingInstances();

      // An unremarkable occurrence at the series' own location is already drawn
      // from the series itself, so widening the predicate must not start
      // returning every instance in the window.
      const ordinary = result.find(
        (instance) =>
          instance.seriesId === event.id &&
          instance.locationId === parentLocation.id,
      );

      expect(ordinary).toBeUndefined();
    });

    it("should include a locationless series exception so it can flag its parent's status", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");

      const parentLocation = await createTestLocation(region.id);
      if (!parentLocation) throw new Error("Failed to create test location");

      const [event] = await db
        .insert(schema.events)
        .values({
          name: `Cancelled Series ${uniqueId()}`,
          orgId: ao.id,
          locationId: parentLocation.id,
          dayOfWeek: "monday",
          startTime: "0530",
          isActive: true,
          highlight: false,
          startDate: "2026-01-01",
          isPrivate: false,
        })
        .returning();

      if (!event) throw new Error("Failed to create series event");
      createdEventIds.push(event.id);

      const startDate = await getDbTomorrow();

      // A closure carries no location of its own — there is nowhere for it to
      // happen. It still has to reach the client, which uses it to mark the
      // parent series closed without drawing a pin.
      await db.insert(schema.eventInstances).values({
        name: `Cancelled Instance ${uniqueId()}`,
        orgId: ao.id,
        seriesId: event.id,
        locationId: null,
        startDate,
        isActive: true,
        highlight: false,
        isPrivate: false,
        seriesException: "closed",
      });

      const client = createTestClient();
      const result = await client.map.location.upcomingInstances();

      const closure = result.find((instance) => instance.seriesId === event.id);

      expect(closure).toEqual(
        expect.objectContaining({
          seriesId: event.id,
          seriesException: "closed",
          locationId: null,
          // No coordinates, so the client's merge step skips marker creation.
          lat: null,
          lon: null,
          fullAddress: null,
        }),
      );
    });

    // Regression: the sibling "locationless series exception" test above passes
    // on the seriesException arm of the predicate and never reaches the location
    // comparison. This case has NO exception and a *located* parent, so it lands
    // squarely on that comparison — where `ne(NULL, parentLocationId)` yields SQL
    // NULL rather than true, silently dropping the row until an explicit
    // isNull(eventInstances.locationId) arm was added.
    it("should include a locationless instance of a located series when no exception applies", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");

      const parentLocation = await createTestLocation(region.id);
      if (!parentLocation) throw new Error("Failed to create test location");

      const [event] = await db
        .insert(schema.events)
        .values({
          name: `Located Series ${uniqueId()}`,
          orgId: ao.id,
          locationId: parentLocation.id,
          dayOfWeek: "monday",
          startTime: "0530",
          isActive: true,
          highlight: false,
          startDate: "2026-01-01",
          isPrivate: false,
        })
        .returning();

      if (!event) throw new Error("Failed to create located series event");
      createdEventIds.push(event.id);

      const startDate = await getDbTomorrow();

      await db.insert(schema.eventInstances).values({
        name: `Locationless Instance ${uniqueId()}`,
        orgId: ao.id,
        seriesId: event.id,
        // The occurrence itself has no location — this is the NULL side that
        // made the parent-location comparison unknown.
        locationId: null,
        startDate,
        startTime: "0600",
        endTime: "0700",
        isActive: true,
        highlight: false,
        isPrivate: false,
        seriesException: null,
      });

      const client = createTestClient();
      const result = await client.map.location.upcomingInstances();

      const locationless = result.find(
        (instance) => instance.seriesId === event.id,
      );

      expect(locationless).toEqual(
        expect.objectContaining({
          seriesId: event.id,
          locationId: null,
          seriesException: null,
          // No coordinates, so the client's merge step skips marker creation —
          // same contract as the locationless exception case above.
          lat: null,
          lon: null,
        }),
      );
    });

    it("should exclude an instance whose location is inactive", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");

      const [inactiveLocation] = await db
        .insert(schema.locations)
        .values({
          name: `Retired Location ${uniqueId()}`,
          orgId: region.id,
          isActive: false,
          latitude: 35.5,
          longitude: -80.5,
        })
        .returning();

      if (!inactiveLocation)
        throw new Error("Failed to create inactive location");
      createdLocationIds.push(inactiveLocation.id);

      const startDate = await getDbTomorrow();

      // Standalone (no seriesId) so it clears the outer predicate, and flagged
      // as an exception too — the only reason to exclude it is the inactive
      // location, which the LEFT JOIN must not have stopped enforcing.
      const [instance] = await db
        .insert(schema.eventInstances)
        .values({
          name: `Instance At Retired Location ${uniqueId()}`,
          orgId: ao.id,
          locationId: inactiveLocation.id,
          startDate,
          isActive: true,
          highlight: false,
          isPrivate: false,
          seriesException: "closed",
        })
        .returning();

      if (!instance) throw new Error("Failed to create event instance");
      createdEventInstanceIds.push(instance.id);

      const client = createTestClient();
      const result = await client.map.location.upcomingInstances();

      expect(
        result.find((returned) => returned.id === instance.id),
      ).toBeUndefined();
    });

    // A one-off instance is the row admins soft-delete (`eventInstance.delete`
    // flips isActive) or hide, so these two flags carry the whole weight of
    // "this occurrence is gone" — nothing upstream is also false to catch it.
    // Both cases are standalone, which clears the outer predicate on the
    // seriesId-is-null arm and leaves the instance's own flag as the sole
    // disqualifier.
    describe.each([
      { label: "deactivated", flags: { isActive: false, isPrivate: false } },
      { label: "private", flags: { isActive: true, isPrivate: true } },
    ])("instance is $label", ({ label, flags }) => {
      it("should exclude it from upcoming instances", async () => {
        const session = await createAdminSession();
        await mockAuthWithSession(session);

        const region = await createTestRegion();
        if (!region) throw new Error("Failed to create test region");

        const ao = await createTestAO(region.id);
        if (!ao) throw new Error("Failed to create test AO");

        const location = await createTestLocation(region.id);
        if (!location) throw new Error("Failed to create test location");

        const startDate = await getDbTomorrow();

        // Active AO, active region, active location, in-window date, no parent
        // series to inherit anything from.
        const [instance] = await db
          .insert(schema.eventInstances)
          .values({
            name: `Hidden One-Off ${label} ${uniqueId()}`,
            orgId: ao.id,
            seriesId: null,
            locationId: location.id,
            startDate,
            startTime: "0600",
            endTime: "0700",
            highlight: false,
            ...flags,
          })
          .returning();

        if (!instance) throw new Error("Failed to create event instance");
        createdEventInstanceIds.push(instance.id);

        const client = createTestClient();
        const result = await client.map.location.upcomingInstances();

        expect(
          result.find((returned) => returned.id === instance.id),
        ).toBeUndefined();
      });
    });

    // Guards the pair above: without it, a fixture that failed some *other*
    // predicate would make them pass for the wrong reason.
    it("should include the same one-off when it is active and public", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");

      const location = await createTestLocation(region.id);
      if (!location) throw new Error("Failed to create test location");

      const startDate = await getDbTomorrow();

      const [instance] = await db
        .insert(schema.eventInstances)
        .values({
          name: `Visible One-Off ${uniqueId()}`,
          orgId: ao.id,
          seriesId: null,
          locationId: location.id,
          startDate,
          startTime: "0600",
          endTime: "0700",
          highlight: false,
          isActive: true,
          isPrivate: false,
        })
        .returning();

      if (!instance) throw new Error("Failed to create event instance");
      createdEventInstanceIds.push(instance.id);

      const client = createTestClient();
      const result = await client.map.location.upcomingInstances();

      expect(result.find((returned) => returned.id === instance.id)).toEqual(
        expect.objectContaining({
          id: instance.id,
          seriesId: null,
          locationId: location.id,
        }),
      );
    });
    // A series' visibility and retirement are not copied down onto its
    // instances, so an instance can stay active and public after its parent is
    // hidden. It must still inherit the parent's state here, or a hidden
    // workout reappears through markers, details, and pin statuses.
    describe.each([
      { label: "private", parent: { isPrivate: true, isActive: true } },
      { label: "inactive", parent: { isPrivate: false, isActive: false } },
    ])("parent series is $label", ({ label, parent }) => {
      it("should exclude an active public instance of that series", async () => {
        const session = await createAdminSession();
        await mockAuthWithSession(session);

        const region = await createTestRegion();
        if (!region) throw new Error("Failed to create test region");

        const ao = await createTestAO(region.id);
        if (!ao) throw new Error("Failed to create test AO");

        const parentLocation = await createTestLocation(region.id);
        if (!parentLocation) throw new Error("Failed to create test location");

        const [event] = await db
          .insert(schema.events)
          .values({
            name: `Hidden Series ${label} ${uniqueId()}`,
            orgId: ao.id,
            locationId: parentLocation.id,
            dayOfWeek: "monday",
            startTime: "0530",
            highlight: false,
            startDate: "2026-01-01",
            ...parent,
          })
          .returning();

        if (!event) throw new Error("Failed to create hidden series event");
        createdEventIds.push(event.id);

        const startDate = await getDbTomorrow();

        // The instance's own flags say "show me", and the exception clears the
        // outer predicate — the parent's state is the only disqualifier.
        const [instance] = await db
          .insert(schema.eventInstances)
          .values({
            name: `Orphaned Instance ${label} ${uniqueId()}`,
            orgId: ao.id,
            seriesId: event.id,
            locationId: parentLocation.id,
            startDate,
            startTime: "0600",
            endTime: "0700",
            isActive: true,
            highlight: false,
            isPrivate: false,
            seriesException: "closed",
          })
          .returning();

        if (!instance) throw new Error("Failed to create event instance");

        const client = createTestClient();
        const result = await client.map.location.upcomingInstances();

        expect(
          result.find((returned) => returned.id === instance.id),
        ).toBeUndefined();
      });
    });

    it("hides an inactive Territory branch while retaining a direct-Area branch", async () => {
      await mockAuthWithSession(await createAdminSession());
      const tree = await createMixedOrgTree(createdOrgIds);
      const startDate = await getDbTomorrow();
      const instanceIds: number[] = [];
      const locationIds: number[] = [];
      const recurringWorkouts: {
        locationId: number;
        eventId: number;
        regionId: number;
      }[] = [];
      for (const branch of [tree.territoryBranch, tree.directBranch]) {
        const location = await createTestLocation(branch.region.id);
        if (!location) throw new Error("Failed to create mixed-tree location");
        locationIds.push(location.id);
        const recurringEvent = await createDatedEvent({
          aoId: branch.ao.id,
          locationId: location.id,
          label: "Mixed Territory recurring visibility",
          dayOfWeek: "monday",
          startDate: shiftDays(startDate, -2),
        });
        recurringWorkouts.push({
          locationId: location.id,
          eventId: recurringEvent.id,
          regionId: branch.region.id,
        });
        const [instance] = await db
          .insert(schema.eventInstances)
          .values({
            name: `Mixed Territory visibility ${uniqueId()}`,
            orgId: branch.ao.id,
            locationId: location.id,
            startDate,
            startTime: "0600",
            isActive: true,
            highlight: false,
            isPrivate: false,
          })
          .returning({ id: schema.eventInstances.id });
        if (!instance) throw new Error("Failed to create mixed-tree instance");
        createdEventInstanceIds.push(instance.id);
        instanceIds.push(instance.id);
      }
      const [territoryLocationId, directLocationId] = locationIds;
      if (!territoryLocationId || !directLocationId) {
        throw new Error("Missing mixed-tree locations");
      }
      const client = createTestClient();
      const activeMarkers = await client.map.location.eventsAndLocations();
      expect(activeMarkers.map((location) => location[0])).toEqual(
        expect.arrayContaining(locationIds),
      );
      for (const { locationId, eventId, regionId } of recurringWorkouts) {
        const workout = await client.map.location.locationWorkout({
          locationId,
        });
        expect(workout.location).toMatchObject({
          id: locationId,
          regionId,
          regionType: "region",
        });
        expect(workout.location?.events.map((event) => event.id)).toContain(
          eventId,
        );
      }
      const active = await client.map.location.upcomingInstances();
      expect(active.map((instance) => instance.id)).toEqual(
        expect.arrayContaining(instanceIds),
      );
      await db
        .update(schema.orgs)
        .set({ isActive: false })
        .where(eq(schema.orgs.id, tree.territory.id));
      // The map datasets are cached for up to MAP_DATA_TTL_MS; a real edit
      // shows within that window, a test can't wait for it.
      clearMapDataCache();
      const inactive = await client.map.location.upcomingInstances();
      expect(inactive.map((instance) => instance.id)).not.toContain(
        instanceIds[0],
      );
      expect(inactive.map((instance) => instance.id)).toContain(instanceIds[1]);
      const inactiveMarkers = await client.map.location.eventsAndLocations();
      expect(inactiveMarkers.map((location) => location[0])).not.toContain(
        territoryLocationId,
      );
      expect(inactiveMarkers.map((location) => location[0])).toContain(
        directLocationId,
      );
      const hiddenWorkout = await client.map.location.locationWorkout({
        locationId: territoryLocationId,
      });
      expect(hiddenWorkout.location).toBeNull();
      const visibleWorkout = await client.map.location.locationWorkout({
        locationId: directLocationId,
      });
      expect(visibleWorkout.location).toMatchObject({
        id: directLocationId,
        regionId: tree.directBranch.region.id,
        regionType: "region",
      });
      expect(
        visibleWorkout.location?.events.map((event) => event.id),
      ).toContain(recurringWorkouts[1]?.eventId);
    });

    it("should exclude a qualifying instance whose region is inactive", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");

      const location = await createTestLocation(region.id);
      if (!location) throw new Error("Failed to create test location");

      const startDate = await getDbTomorrow();

      // Standalone and public, AO still active — the retired region is the
      // only reason this must not become a public marker or pin status.
      const [instance] = await db
        .insert(schema.eventInstances)
        .values({
          name: `Instance In Retired Region ${uniqueId()}`,
          orgId: ao.id,
          locationId: location.id,
          startDate,
          startTime: "0600",
          isActive: true,
          highlight: false,
          isPrivate: false,
        })
        .returning();

      if (!instance) throw new Error("Failed to create event instance");
      createdEventInstanceIds.push(instance.id);

      await db
        .update(schema.orgs)
        .set({ isActive: false })
        .where(eq(schema.orgs.id, region.id));

      const client = createTestClient();
      const result = await client.map.location.upcomingInstances();

      expect(
        result.find((returned) => returned.id === instance.id),
      ).toBeUndefined();
    });

    it("should exclude a qualifying instance whose area is inactive", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const area = await createTestArea();
      if (!area) throw new Error("Failed to create test area");

      const region = await createTestRegion({ parentId: area.id });
      if (!region) throw new Error("Failed to create test region");

      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");

      const location = await createTestLocation(region.id);
      if (!location) throw new Error("Failed to create test location");

      const startDate = await getDbTomorrow();

      // Deleting an area does not cascade below it, so the AO and its region
      // both stay active — the retired grandparent is the only reason this
      // instance must not surface as a public marker or pin status.
      const [instance] = await db
        .insert(schema.eventInstances)
        .values({
          name: `Instance In Retired Area ${uniqueId()}`,
          orgId: ao.id,
          locationId: location.id,
          startDate,
          startTime: "0600",
          isActive: true,
          highlight: false,
          isPrivate: false,
        })
        .returning();

      if (!instance) throw new Error("Failed to create event instance");
      createdEventInstanceIds.push(instance.id);

      await db
        .update(schema.orgs)
        .set({ isActive: false })
        .where(eq(schema.orgs.id, area.id));

      const client = createTestClient();
      const result = await client.map.location.upcomingInstances();

      expect(
        result.find((returned) => returned.id === instance.id),
      ).toBeUndefined();
    });

    it("should exclude a qualifying instance whose ancestor five levels up is inactive", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      // Depth-6 chain (ao + 5 ancestors), matching the shape the hierarchy
      // takes once an additional tier is inserted above region. The old
      // fixed-depth join only checked 4 ancestor levels above the AO, so a
      // deactivation this far up would have been missed.
      const nationOrg = await getOrCreateF3NationOrg();
      const topLevel = await createTestOrgLevel(nationOrg.id);
      if (!topLevel) throw new Error("Failed to create test org level");
      const levelFour = await createTestOrgLevel(topLevel.id);
      if (!levelFour) throw new Error("Failed to create test org level");
      const levelThree = await createTestOrgLevel(levelFour.id);
      if (!levelThree) throw new Error("Failed to create test org level");
      const area = await createTestOrgLevel(levelThree.id);
      if (!area) throw new Error("Failed to create test org level");
      const region = await createTestRegion({ parentId: area.id });
      if (!region) throw new Error("Failed to create test region");
      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");
      const location = await createTestLocation(region.id);
      if (!location) throw new Error("Failed to create test location");

      const startDate = await getDbTomorrow();

      const [instance] = await db
        .insert(schema.eventInstances)
        .values({
          name: `Instance Five Levels Below Retired Org ${uniqueId()}`,
          orgId: ao.id,
          locationId: location.id,
          startDate,
          startTime: "0600",
          isActive: true,
          highlight: false,
          isPrivate: false,
        })
        .returning();

      if (!instance) throw new Error("Failed to create event instance");
      createdEventInstanceIds.push(instance.id);

      await db
        .update(schema.orgs)
        .set({ isActive: false })
        .where(eq(schema.orgs.id, topLevel.id));

      const client = createTestClient();
      const result = await client.map.location.upcomingInstances();

      expect(
        result.find((returned) => returned.id === instance.id),
      ).toBeUndefined();
    });

    /**
     * Chain of `count` synthetic org levels from `startParentId` down to a
     * leaf: chain[0]'s parent is startParentId, chain[i + 1]'s parent is
     * chain[i]. Lets the two boundary tests below place a deactivated
     * ancestor at an exact depth relative to the ao that appends below
     * chain[chain.length - 1].
     */
    const createOrgLevelChain = async (
      startParentId: number,
      count: number,
    ) => {
      const chain: NonNullable<
        Awaited<ReturnType<typeof createTestOrgLevel>>
      >[] = [];
      let parentId = startParentId;
      for (let i = 0; i < count; i++) {
        const level = await createTestOrgLevel(parentId);
        if (!level) throw new Error("Failed to create test org level");
        chain.push(level);
        parentId = level.id;
      }
      return chain;
    };

    it("excludes an instance whose inactive ancestor sits exactly at ORG_TREE_MAX_DEPTH", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      // ao (depth 0) -> region (depth 1) -> chain[18..0] (depth 2..20), so
      // chain[0] is deactivated exactly at the cap the fix keeps checking --
      // matching checkHasRoleOnOrg/getDescendantOrgIds, which keep the same
      // boundary row.
      const nationOrg = await getOrCreateF3NationOrg();
      const chain = await createOrgLevelChain(
        nationOrg.id,
        ORG_TREE_MAX_DEPTH - 1,
      );
      const atCapOrg = chain[0];
      const nearestToRegion = chain[chain.length - 1];
      if (!atCapOrg || !nearestToRegion) {
        throw new Error("Failed to build at-cap org chain");
      }
      const region = await createTestRegion({ parentId: nearestToRegion.id });
      if (!region) throw new Error("Failed to create test region");
      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");
      const location = await createTestLocation(region.id);
      if (!location) throw new Error("Failed to create test location");

      const startDate = await getDbTomorrow();
      const [instance] = await db
        .insert(schema.eventInstances)
        .values({
          name: `Instance At Depth Cap ${uniqueId()}`,
          orgId: ao.id,
          locationId: location.id,
          startDate,
          startTime: "0600",
          isActive: true,
          highlight: false,
          isPrivate: false,
        })
        .returning();

      if (!instance) throw new Error("Failed to create event instance");
      createdEventInstanceIds.push(instance.id);

      await db
        .update(schema.orgs)
        .set({ isActive: false })
        .where(eq(schema.orgs.id, atCapOrg.id));

      const client = createTestClient();
      const result = await client.map.location.upcomingInstances();

      expect(
        result.find((returned) => returned.id === instance.id),
      ).toBeUndefined();
    });

    it("does not exclude an instance whose only inactive ancestor sits beyond ORG_TREE_MAX_DEPTH", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      // Same shape as the at-cap test, one level deeper: chain[0] sits at
      // depth (ORG_TREE_MAX_DEPTH + 1), the boundary row the fix now
      // excludes from the active check (logIfOrgTreeExceedsMaxDepth,
      // org-tree.ts, is how this case gets production visibility instead).
      const nationOrg = await getOrCreateF3NationOrg();
      const chain = await createOrgLevelChain(nationOrg.id, ORG_TREE_MAX_DEPTH);
      const beyondCapOrg = chain[0];
      const nearestToRegion = chain[chain.length - 1];
      if (!beyondCapOrg || !nearestToRegion) {
        throw new Error("Failed to build beyond-cap org chain");
      }
      const region = await createTestRegion({ parentId: nearestToRegion.id });
      if (!region) throw new Error("Failed to create test region");
      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");
      const location = await createTestLocation(region.id);
      if (!location) throw new Error("Failed to create test location");

      const startDate = await getDbTomorrow();
      const [instance] = await db
        .insert(schema.eventInstances)
        .values({
          name: `Instance Beyond Depth Cap ${uniqueId()}`,
          orgId: ao.id,
          locationId: location.id,
          startDate,
          startTime: "0600",
          isActive: true,
          highlight: false,
          isPrivate: false,
        })
        .returning();

      if (!instance) throw new Error("Failed to create event instance");
      createdEventInstanceIds.push(instance.id);

      await db
        .update(schema.orgs)
        .set({ isActive: false })
        .where(eq(schema.orgs.id, beyondCapOrg.id));

      const client = createTestClient();
      const result = await client.map.location.upcomingInstances();

      expect(
        result.find((returned) => returned.id === instance.id),
      ).toBeDefined();
    });

    it("terminates when the org hierarchy contains a cycle", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const nationOrg = await getOrCreateF3NationOrg();
      const levelA = await createTestOrgLevel(nationOrg.id);
      if (!levelA) throw new Error("Failed to create test org level");
      const levelB = await createTestOrgLevel(levelA.id);
      if (!levelB) throw new Error("Failed to create test org level");

      // Rewire levelA's parent to levelB, its own descendant, so the
      // ancestor-active check's recursive walk hits a cycle: levelA ->
      // levelB -> levelA -> ... . A broken cycle guard would hang or error
      // here instead of resolving.
      await db
        .update(schema.orgs)
        .set({ parentId: levelB.id })
        .where(eq(schema.orgs.id, levelA.id));

      try {
        const region = await createTestRegion({ parentId: levelB.id });
        if (!region) throw new Error("Failed to create test region");
        const ao = await createTestAO(region.id);
        if (!ao) throw new Error("Failed to create test AO");
        const location = await createTestLocation(region.id);
        if (!location) throw new Error("Failed to create test location");

        const startDate = await getDbTomorrow();
        const [instance] = await db
          .insert(schema.eventInstances)
          .values({
            name: `Instance In Cyclic Hierarchy ${uniqueId()}`,
            orgId: ao.id,
            locationId: location.id,
            startDate,
            startTime: "0600",
            isActive: true,
            highlight: false,
            isPrivate: false,
          })
          .returning();

        if (!instance) throw new Error("Failed to create event instance");
        createdEventInstanceIds.push(instance.id);

        await db
          .update(schema.orgs)
          .set({ isActive: false })
          .where(eq(schema.orgs.id, levelA.id));

        const client = createTestClient();
        const result = await client.map.location.upcomingInstances();

        expect(
          result.find((returned) => returned.id === instance.id),
        ).toBeUndefined();
      } finally {
        // orgs.parentId has no ON DELETE action, so afterAll's cleanup can't
        // delete levelA and levelB while they still reference each other.
        // Break the cycle here (even on assertion failure) so cleanup doesn't
        // silently leak these rows into the next test run.
        await db
          .update(schema.orgs)
          .set({ parentId: nationOrg.id })
          .where(eq(schema.orgs.id, levelA.id));
      }
    });
  });

  /**
   * The date window (`withinCurrentEventDateWindow` in location.ts) gates both
   * eventsAndLocations and locationWorkout. These cases pin its boundaries so a
   * regression can't silently hide upcoming workouts or keep ended ones on the
   * map.
   */
  describe("current event date window", () => {
    it("should include only in-window events in eventsAndLocations", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const fixture = await createDateWindowFixture();

      const client = createTestClient();
      const result = await client.map.location.eventsAndLocations();

      // Map data format: [locationId, name, logo, lat, lon, fullAddress, events[]]
      const locationData = result.find(
        (loc: [number, ...unknown[]]) => loc[0] === fixture.location.id,
      );
      expect(locationData).toBeDefined();

      // Events are at tuple index 6; event tuple index 0 is the event id.
      const events = locationData![6] as [number, ...unknown[]][];
      const eventIds = events.map((event) => event[0]);

      expect(eventIds.sort()).toEqual(
        fixture.included.map((event) => event.id).sort(),
      );
      for (const excluded of fixture.excluded) {
        expect(eventIds).not.toContain(excluded.id);
      }
    });

    it("should include only in-window events in locationWorkout", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const fixture = await createDateWindowFixture();

      const client = createTestClient();
      const result = await client.map.location.locationWorkout({
        locationId: fixture.location.id,
      });

      expect(result.location).not.toBeNull();
      const eventIds = result.location!.events.map((event) => event.id);

      expect(eventIds.sort()).toEqual(
        fixture.included.map((event) => event.id).sort(),
      );
      for (const excluded of fixture.excluded) {
        expect(eventIds).not.toContain(excluded.id);
      }
    });

    it("should return endDate on locationWorkout events so the panel can show it", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const today = await getDbCurrentDate();
      const endDate = shiftDays(today, 30);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");
      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");
      const location = await createTestLocation(region.id);
      if (!location) throw new Error("Failed to create test location");

      const dated = await createDatedEvent({
        aoId: ao.id,
        locationId: location.id,
        label: "Dated Event",
        dayOfWeek: "monday",
        startDate: shiftDays(today, -30),
        endDate,
      });
      const openEnded = await createDatedEvent({
        aoId: ao.id,
        locationId: location.id,
        label: "Open Ended Event",
        dayOfWeek: "tuesday",
        startDate: shiftDays(today, -30),
        endDate: null,
      });

      const client = createTestClient();
      const result = await client.map.location.locationWorkout({
        locationId: location.id,
      });

      const events = result.location?.events ?? [];
      expect(events.find((e) => e.id === dated.id)?.endDate).toBe(endDate);
      // Open-ended events must report null, not the sibling's date.
      expect(events.find((e) => e.id === openEnded.id)?.endDate).toBeNull();
    });

    it.each([
      ["monthly", 1, "Monthly · 1st Saturday"],
      ["weekly", 2, "Every 2 weeks"],
      ["weekly", 1, null],
      ["weekly", 0, null],
      [null, -1, null],
      [null, 1, null],
    ] as const)(
      "maps %s at interval %s to the correct schedule",
      async (recurrencePattern, recurrenceInterval, cadence) => {
        const session = await createAdminSession();
        await mockAuthWithSession(session);

        const today = await getDbCurrentDate();
        const region = await createTestRegion();
        if (!region) throw new Error("Failed to create test region");
        const ao = await createTestAO(region.id);
        if (!ao) throw new Error("Failed to create test AO");
        const location = await createTestLocation(region.id);
        if (!location) throw new Error("Failed to create test location");

        const series = await createDatedEvent({
          aoId: ao.id,
          locationId: location.id,
          label: "Saturday Ruck",
          dayOfWeek: "saturday",
          startDate: shiftDays(today, -30),
          recurrencePattern,
          recurrenceInterval,
          indexWithinInterval: 1,
        });
        const away = await createTestLocation(region.id);
        if (!away) throw new Error("Missing away venue");
        if (cadence)
          await db.insert(schema.eventInstances).values({
            seriesId: series.id,
            orgId: ao.id,
            locationId: away.id,
            name: series.name,
            startDate: shiftDays(today, 30),
            startTime: "0630",
            description: "At the trail",
            highlight: false,
            isActive: true,
            isPrivate: false,
          });
        for (const offset of [-1, 0, 1, 2, 14, 16, 18, 19, 35]) {
          await db.insert(schema.eventInstances).values({
            seriesId: series.id,
            orgId: ao.id,
            locationId: location.id,
            name: series.name,
            startDate: shiftDays(today, offset),
            startTime:
              cadence && offset === 16
                ? "0715"
                : cadence && offset === 18
                  ? null
                  : "0530",
            endTime:
              cadence && (offset === 18 || offset === 19) ? "0645" : null,
            highlight: false,
            isActive: offset !== 0,
            isPrivate: offset === 1,
            seriesException:
              cadence && ![2, 16, 18, 19].includes(offset) ? "closed" : null,
          });
        }
        const client = createTestClient();
        if (recurrenceInterval === 2)
          expect(
            (await client.event.byId({ id: series.id })).event,
          ).toMatchObject({
            recurrencePattern: "weekly",
            recurrenceInterval: 2,
          });
        const markers = await client.map.location.eventsAndLocations();
        const marker = markers.find(([id]) => id === location.id);
        const result = await client.map.location.locationWorkout({
          locationId: location.id,
        });
        const pins = (await client.map.location.upcomingInstances()).filter(
          (i) => i.locationId === location.id,
        );
        if (!cadence) {
          expect(marker?.[6].map(([id]) => id)).toEqual([series.id]);
          expect(result.location?.events).toMatchObject([
            { id: series.id, recurrencePattern, recurrenceInterval },
          ]);
          expect(pins).toEqual([]);
          return;
        }
        expect(marker).toBeUndefined();
        expect(result.location).toMatchObject({
          events: [],
          datedSeries: [{ id: series.id, aoId: ao.id }],
          datedChanges: [
            {
              startDate: shiftDays(today, 14),
              seriesException: "closed",
              movedTo: null,
            },
            {
              startDate: shiftDays(today, 16),
              seriesException: "different-time",
              startTime: "0715",
            },
            {
              startDate: shiftDays(today, 18),
              seriesException: "different-time",
              startTime: "0530",
              endTime: "0645",
            },
            {
              startDate: shiftDays(today, 19),
              seriesException: "different-time",
              startTime: "0530",
              endTime: "0645",
            },
            {
              startDate: shiftDays(today, 30),
              locationId: away.id,
              startTime: "0630",
              description: "At the trail",
              movedTo: "Another location",
            },
          ],
          parentId: ao.id,
          regionId: region.id,
        });
        expect(pins).toMatchObject([
          { seriesId: series.id, startDate: shiftDays(today, 2), cadence },
        ]);
      },
    );

    it("previews the soonest monthly workout first for one AO", async () => {
      const today = await getDbCurrentDate();
      const region = await createTestRegion();
      if (!region) throw new Error("Missing region");
      const ao = await createTestAO(region.id);
      const location = await createTestLocation(region.id);
      if (!ao || !location) throw new Error("Missing AO or location");
      for (const offset of [20, 2]) {
        const series = await createDatedEvent({
          aoId: ao.id,
          locationId: location.id,
          label: "Monthly Ruck",
          dayOfWeek: "saturday",
          startDate: today,
          recurrencePattern: "monthly",
          recurrenceInterval: 1,
          indexWithinInterval: 1,
        });
        await db.insert(schema.eventInstances).values({
          seriesId: series.id,
          orgId: ao.id,
          locationId: location.id,
          name: series.name,
          startDate: shiftDays(today, offset),
          startTime: "0530",
          highlight: false,
          isActive: true,
          isPrivate: false,
        });
      }
      const pins = await createTestClient().map.location.upcomingInstances();
      expect(
        pins
          .filter((i) => i.locationId === location.id)
          .map((i) => i.startDate),
      ).toEqual([shiftDays(today, 2), shiftDays(today, 20)]);
    });

    it("keeps the monthly series in the event directory but only weekly slots on a shared pin", async () => {
      await mockAuthWithSession(await createAdminSession());
      const { location, included } = await createDateWindowFixture();
      const weekly = included[0];
      if (!weekly) throw new Error("Missing weekly fixture");
      const today = await getDbCurrentDate();
      const monthly = await createDatedEvent({
        aoId: weekly.orgId,
        locationId: location.id,
        label: "Monthly Ruck",
        dayOfWeek: weekly.dayOfWeek,
        startDate: today,
        recurrencePattern: "monthly",
      });
      const client = createTestClient();
      const directory = await client.map.event.all({
        aoIds: [weekly.orgId],
        sorting: [
          { id: "dayOfWeek", desc: false },
          { id: "startDate", desc: false },
        ],
      });
      const sameDay = directory.events.filter(
        (e) => e.dayOfWeek === weekly.dayOfWeek,
      );
      expect(sameDay.map((e) => e.id)).toEqual([monthly.id, weekly.id]);
      const otherRegion = await createTestRegion();
      if (!otherRegion) throw new Error("Missing region");
      const otherAo = await createTestAO(otherRegion.id);
      if (!otherAo) throw new Error("Missing AO");
      await db
        .update(schema.events)
        .set({ recurrencePattern: "monthly", orgId: otherAo.id })
        .where(eq(schema.events.id, weekly.id));
      await db
        .update(schema.events)
        .set({ recurrencePattern: "weekly", orgId: weekly.orgId })
        .where(eq(schema.events.id, monthly.id));
      const detail = await client.map.location.locationWorkout({
        locationId: location.id,
      });
      expect(detail.location?.datedSeries).toEqual([]);
      expect(detail.location?.parentId).toBe(weekly.orgId);
      expect(detail.location?.events.map((e) => e.id).sort()).toEqual(
        included.map((e) => (e.id === weekly.id ? monthly.id : e.id)).sort(),
      );
    });

    it("should drop a location whose only event has already ended", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const today = await getDbCurrentDate();

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");
      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");
      const location = await createTestLocation(region.id);
      if (!location) throw new Error("Failed to create test location");

      await createDatedEvent({
        aoId: ao.id,
        locationId: location.id,
        label: "Only Ended Event",
        dayOfWeek: "monday",
        startDate: shiftDays(today, -30),
        endDate: shiftDays(today, -1),
      });

      const client = createTestClient();
      const result = await client.map.location.eventsAndLocations();

      // The INNER JOIN on the date window must leave no orphaned pin behind.
      expect(
        result.find((loc: [number, ...unknown[]]) => loc[0] === location.id),
      ).toBeUndefined();

      const workout = await client.map.location.locationWorkout({
        locationId: location.id,
      });
      expect(workout.location).toBeNull();
      // A stale link is a routine case, not a missing-coordinates fault: the
      // message is rendered verbatim to the user, so it must not leak the
      // internal lat/lng diagnostic.
      expect(workout.message).toBe("This workout is no longer scheduled.");
      expect(workout.message).not.toContain("Lat/lng");
    });

    it("should drop a location whose only event starts past the six-day window", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const today = await getDbCurrentDate();

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");
      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");
      const location = await createTestLocation(region.id);
      if (!location) throw new Error("Failed to create test location");

      await createDatedEvent({
        aoId: ao.id,
        locationId: location.id,
        label: "Only Upcoming Event",
        dayOfWeek: "monday",
        startDate: shiftDays(today, 7),
      });

      const client = createTestClient();
      const result = await client.map.location.eventsAndLocations();

      expect(
        result.find((loc: [number, ...unknown[]]) => loc[0] === location.id),
      ).toBeUndefined();

      const workout = await client.map.location.locationWorkout({
        locationId: location.id,
      });
      expect(workout.location).toBeNull();
      expect(workout.message).toBe("This workout is no longer scheduled.");
      expect(workout.message).not.toContain("Lat/lng");
    });

    it("should hide markers and workout details when the region is inactive", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const today = await getDbCurrentDate();

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");
      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");
      const location = await createTestLocation(region.id);
      if (!location) throw new Error("Failed to create test location");

      await createDatedEvent({
        aoId: ao.id,
        locationId: location.id,
        label: "Event In Retired Region",
        dayOfWeek: "monday",
        startDate: shiftDays(today, -1),
      });

      await db
        .update(schema.orgs)
        .set({ isActive: false })
        .where(eq(schema.orgs.id, region.id));

      const client = createTestClient();
      const result = await client.map.location.eventsAndLocations();

      expect(
        result.find((loc: [number, ...unknown[]]) => loc[0] === location.id),
      ).toBeUndefined();

      const workout = await client.map.location.locationWorkout({
        locationId: location.id,
      });
      expect(workout.location).toBeNull();
      expect(workout.message).toBe("This workout is no longer scheduled.");
    });

    it("should hide markers and workout details when the area is inactive", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const today = await getDbCurrentDate();

      const area = await createTestArea();
      if (!area) throw new Error("Failed to create test area");
      const region = await createTestRegion({ parentId: area.id });
      if (!region) throw new Error("Failed to create test region");
      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");
      const location = await createTestLocation(region.id);
      if (!location) throw new Error("Failed to create test location");

      await createDatedEvent({
        aoId: ao.id,
        locationId: location.id,
        label: "Event In Retired Area",
        dayOfWeek: "monday",
        startDate: shiftDays(today, -1),
      });

      // Only the area is retired; its region and AO stay active.
      await db
        .update(schema.orgs)
        .set({ isActive: false })
        .where(eq(schema.orgs.id, area.id));

      const client = createTestClient();
      const result = await client.map.location.eventsAndLocations();

      expect(
        result.find((loc: [number, ...unknown[]]) => loc[0] === location.id),
      ).toBeUndefined();

      const workout = await client.map.location.locationWorkout({
        locationId: location.id,
      });
      expect(workout.location).toBeNull();
      expect(workout.message).toBe("This workout is no longer scheduled.");
    });

    it("should hide markers and workout details when an ancestor five levels up is inactive", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const today = await getDbCurrentDate();

      // Same depth-6 shape as the upcomingInstances case above.
      const nationOrg = await getOrCreateF3NationOrg();
      const topLevel = await createTestOrgLevel(nationOrg.id);
      if (!topLevel) throw new Error("Failed to create test org level");
      const levelFour = await createTestOrgLevel(topLevel.id);
      if (!levelFour) throw new Error("Failed to create test org level");
      const levelThree = await createTestOrgLevel(levelFour.id);
      if (!levelThree) throw new Error("Failed to create test org level");
      const area = await createTestOrgLevel(levelThree.id);
      if (!area) throw new Error("Failed to create test org level");
      const region = await createTestRegion({ parentId: area.id });
      if (!region) throw new Error("Failed to create test region");
      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");
      const location = await createTestLocation(region.id);
      if (!location) throw new Error("Failed to create test location");

      await createDatedEvent({
        aoId: ao.id,
        locationId: location.id,
        label: "Event Five Levels Below Retired Org",
        dayOfWeek: "monday",
        startDate: shiftDays(today, -1),
      });

      // Only the topmost synthetic level is retired; everything below it,
      // including the real nation org, stays active.
      await db
        .update(schema.orgs)
        .set({ isActive: false })
        .where(eq(schema.orgs.id, topLevel.id));

      const client = createTestClient();
      const result = await client.map.location.eventsAndLocations();

      expect(
        result.find((loc: [number, ...unknown[]]) => loc[0] === location.id),
      ).toBeUndefined();

      const workout = await client.map.location.locationWorkout({
        locationId: location.id,
      });
      expect(workout.location).toBeNull();
      expect(workout.message).toBe("This workout is no longer scheduled.");
    });
  });

  /**
   * upcomingInstances draws pins for one-off instances and away-from-home
   * occurrences. locationWorkout has to provide each instance's own orgs,
   * including at locations that also have a current series.
   */
  describe("locationWorkout with upcoming instances", () => {
    const createInstanceOnlyFixture = async (
      overrides: Partial<typeof schema.eventInstances.$inferInsert> = {},
    ) => {
      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");
      const ao = await createTestAO(region.id, {
        logoUrl: "https://example.com/ao.png",
      });
      if (!ao) throw new Error("Failed to create test AO");
      const location = await createTestLocation(region.id);
      if (!location) throw new Error("Failed to create test location");

      const [instance] = await db
        .insert(schema.eventInstances)
        .values({
          name: `Instance-Only Workout ${uniqueId()}`,
          orgId: ao.id,
          seriesId: null,
          locationId: location.id,
          startDate: await getDbTomorrow(),
          startTime: "0600",
          endTime: "0700",
          highlight: false,
          isActive: true,
          isPrivate: false,
          ...overrides,
        })
        .returning();
      if (!instance) throw new Error("Failed to create event instance");
      createdEventInstanceIds.push(instance.id);

      return { region, ao, location, instance };
    };

    it("ranks a moved fifth Saturday across active venues and excludes retired owners", async () => {
      const { location, region, ao, instance } =
        await createInstanceOnlyFixture();
      const retired = await createTestRegion();
      if (!retired) throw new Error("Missing retired region");
      const unmapped = await createTestLocation(region.id);
      if (!unmapped) throw new Error("Missing venue");
      await db
        .update(schema.locations)
        .set({ latitude: null })
        .where(eq(schema.locations.id, unmapped.id));
      const hidden = await createTestLocation(retired.id);
      const away = await createTestLocation(region.id);
      const inactive = await createTestLocation(region.id);
      if (!away || !hidden || !inactive) throw new Error("Missing venues");
      const today = await getDbCurrentDate();
      const series = await createDatedEvent({
        aoId: ao.id,
        locationId: location.id,
        label: "Travel",
        dayOfWeek: "saturday",
        startDate: today,
        recurrencePattern: "monthly",
        indexWithinInterval: 5,
      });
      await db
        .update(schema.orgs)
        .set({ isActive: false })
        .where(eq(schema.orgs.id, retired.id));
      await db
        .update(schema.locations)
        .set({ isActive: false })
        .where(eq(schema.locations.id, inactive.id));
      await db
        .update(schema.eventInstances)
        .set({ seriesId: series.id, locationId: hidden.id })
        .where(eq(schema.eventInstances.id, instance.id));
      await db.insert(schema.eventInstances).values({
        seriesId: series.id,
        orgId: retired.id,
        locationId: location.id,
        startDate: today,
        name: series.name,
        isActive: true,
        isPrivate: false,
        highlight: false,
      });
      for (const [venue, offset] of [
        [inactive, 2],
        [unmapped, 2],
        [away, 3],
        [location, 17],
        [location, 40],
      ] as const) {
        await db.insert(schema.eventInstances).values({
          seriesId: series.id,
          orgId: ao.id,
          locationId: venue.id,
          seriesException: offset === 17 ? "closed" : null,
          startDate: shiftDays(today, offset),
          name: series.name,
          isActive: true,
          isPrivate: false,
          highlight: false,
        });
      }
      const client = createTestClient();
      const dates = async () =>
        (await client.map.location.upcomingInstances()).filter(
          (i) => i.seriesId === series.id,
        );
      clearMapDataCache();
      expect(await dates()).toMatchObject([
        {
          locationId: away.id,
          cadence: "5th Saturday",
          regionName: region.name,
        },
      ]);
      const detail = async (locationId: number) =>
        (await client.map.location.locationWorkout({ locationId })).location;
      expect(await detail(away.id)).toMatchObject({
        parentId: ao.id,
        regionId: region.id,
        events: [],
        datedSeries: [],
        datedChanges: [
          { locationId: away.id },
          { startDate: shiftDays(today, 17), seriesException: "closed" },
        ],
      });
      expect((await client.event.byId({ id: series.id })).event).toMatchObject({
        recurrencePattern: "monthly",
      });
      expect(await detail(location.id)).toBeNull();
      expect(await detail(hidden.id)).toBeNull();
      await db
        .update(schema.events)
        .set({ locationId: null })
        .where(eq(schema.events.id, series.id));
      await db
        .update(schema.eventInstances)
        .set({ seriesException: null })
        .where(
          and(
            eq(schema.eventInstances.seriesId, series.id),
            eq(schema.eventInstances.startDate, shiftDays(today, 17)),
          ),
        );
      await db.insert(schema.eventInstances).values({
        seriesId: series.id,
        orgId: ao.id,
        locationId: away.id,
        name: series.name,
        startDate: shiftDays(today, 10),
        startTime: series.startTime,
        endTime: series.endTime,
        isActive: true,
        isPrivate: false,
        highlight: false,
      });
      expect((await detail(away.id))?.datedChanges).toMatchObject([
        { locationId: location.id, movedTo: "Another location" },
      ]);
      await db
        .update(schema.events)
        .set({ locationId: location.id })
        .where(eq(schema.events.id, series.id));
      await db
        .update(schema.locations)
        .set({ isActive: false })
        .where(eq(schema.locations.id, location.id));
      await db
        .update(schema.events)
        .set({ description: "Home only" })
        .where(eq(schema.events.id, series.id));
      clearMapDataCache();
      expect(await dates()).toMatchObject([
        { locationId: away.id, seriesDescription: null },
      ]);
      await db
        .update(schema.events)
        .set({ recurrenceInterval: 2 })
        .where(eq(schema.events.id, series.id));
      clearMapDataCache();
      expect(await dates()).toMatchObject([
        { cadence: "5th Saturday · every 2 months that have one" },
      ]);
      await db
        .update(schema.events)
        .set({ orgId: retired.id })
        .where(eq(schema.events.id, series.id));
      clearMapDataCache();
      expect(await dates()).toEqual([]);
      expect(await detail(away.id)).toBeNull();
    });

    it("keeps a monthly-only pin past 30 days and shows the first closure before a later workout", async () => {
      const { location, ao, region, instance } =
        await createInstanceOnlyFixture();
      const today = await getDbCurrentDate();
      const series = await createDatedEvent({
        aoId: ao.id,
        locationId: location.id,
        label: "Monthly",
        dayOfWeek: "friday",
        startDate: shiftDays(today, 35),
        recurrencePattern: "monthly",
        indexWithinInterval: 0,
      });
      await db
        .update(schema.events)
        .set({ description: "Permanent instructions" })
        .where(eq(schema.events.id, series.id));
      await db
        .update(schema.eventInstances)
        .set({
          seriesId: series.id,
          locationId: null,
          description: "Permanent instructions",
          startDate: shiftDays(today, 35),
          seriesException: "closed",
        })
        .where(eq(schema.eventInstances.id, instance.id));
      await db.insert(schema.eventInstances).values({
        seriesId: series.id,
        orgId: ao.id,
        locationId: location.id,
        startDate: shiftDays(today, 63),
        name: series.name,
        isActive: true,
        isPrivate: false,
        highlight: false,
      });
      const retired = await createTestRegion();
      if (!retired) throw new Error("Missing type owner");
      await db
        .update(schema.orgs)
        .set({ isActive: false })
        .where(eq(schema.orgs.id, retired.id));
      const types = await db
        .insert(schema.eventTypes)
        .values([
          {
            name: uniqueId(),
            eventCategory: "first_f",
            isActive: true,
            specificOrgId: retired.id,
          },
          { name: uniqueId(), eventCategory: "first_f", isActive: false },
          { name: uniqueId(), eventCategory: "first_f", isActive: true },
        ])
        .returning();
      await db.insert(schema.eventInstancesXEventTypes).values(
        types.map((type) => ({
          eventTypeId: type.id,
          eventInstanceId: instance.id,
        })),
      );
      const client = createTestClient();
      expect(
        (await client.map.location.upcomingInstances()).filter(
          (i) => i.seriesId === series.id,
        ),
      ).toMatchObject([
        {
          eventTypes: types
            .filter((t) => t.isActive && !t.specificOrgId)
            .map(({ id, name }) => ({ id, name })),
          id: instance.id,
          seriesDescription: "Permanent instructions",
          description: null,
          locationId: location.id,
          lat: location.latitude,
          lon: location.longitude,
          seriesException: "closed",
          cadence: "Monthly · last Friday",
          startDate: shiftDays(today, 35),
        },
      ]);
      await db
        .insert(schema.eventsXEventTypes)
        .values(
          types.map((type) => ({ eventId: series.id, eventTypeId: type.id })),
        );
      const detail = await client.map.location.locationWorkout({
        locationId: location.id,
      });
      expect(detail.location?.datedSeries?.[0]?.eventTypes).toEqual(
        types
          .filter((t) => t.isActive && !t.specificOrgId)
          .map(({ id, name }) => ({ id, name })),
      );
      await db
        .delete(schema.eventsXEventTypes)
        .where(eq(schema.eventsXEventTypes.eventId, series.id));
      await db
        .delete(schema.eventInstancesXEventTypes)
        .where(
          eq(schema.eventInstancesXEventTypes.eventInstanceId, instance.id),
        );
      for (const type of types)
        await db
          .delete(schema.eventTypes)
          .where(eq(schema.eventTypes.id, type.id));
      expect(
        (await client.map.location.locationWorkout({ locationId: location.id }))
          .location,
      ).toMatchObject({
        events: [],
        datedSeries: [
          {
            id: series.id,
            aoId: ao.id,
            description: "Permanent instructions",
            name: series.name,
            eventTypes: [],
          },
        ],
        instanceOrgs: [{ instanceId: instance.id }],
        parentId: ao.id,
        regionId: region.id,
      });
    });

    it("should return the location with the instance's AO and region", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const { region, ao, location, instance } =
        await createInstanceOnlyFixture();

      const client = createTestClient();
      const pins = await client.map.location.upcomingInstances();
      expect(pins.some((pin) => pin.id === instance.id)).toBe(true);

      const workout = await client.map.location.locationWorkout({
        locationId: location.id,
      });

      expect(workout.message).toBeUndefined();
      expect(workout.location).toEqual(
        expect.objectContaining({
          id: location.id,
          events: [],
          parentId: ao.id,
          parentName: ao.name,
          parentLogo: "https://example.com/ao.png",
          regionId: region.id,
          regionName: region.name,
        }),
      );
    });

    it("should return each instance's own AO and region when the instances come from different orgs", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const { region, ao, location, instance } =
        await createInstanceOnlyFixture();

      const otherRegion = await createTestRegion();
      if (!otherRegion) throw new Error("Failed to create other region");
      const otherAo = await createTestAO(otherRegion.id, {
        logoUrl: "https://example.com/other-ao.png",
      });
      if (!otherAo) throw new Error("Failed to create other AO");
      const [laterInstance] = await db
        .insert(schema.eventInstances)
        .values({
          name: `Other-Org Instance ${uniqueId()}`,
          orgId: otherAo.id,
          seriesId: null,
          locationId: location.id,
          startDate: shiftDays(await getDbTomorrow(), 1),
          startTime: "0600",
          endTime: "0700",
          highlight: false,
          isActive: true,
          isPrivate: false,
        })
        .returning();
      if (!laterInstance) throw new Error("Failed to create later instance");
      createdEventInstanceIds.push(laterInstance.id);

      const client = createTestClient();
      const workout = await client.map.location.locationWorkout({
        locationId: location.id,
      });

      // The location-level fields default to the soonest instance's orgs…
      expect(workout.location).toEqual(
        expect.objectContaining({ parentId: ao.id, regionId: region.id }),
      );
      // …while each instance carries its own, soonest first.
      expect(workout.location?.instanceOrgs).toEqual([
        expect.objectContaining({
          instanceId: instance.id,
          parentId: ao.id,
          parentLogo: "https://example.com/ao.png",
          regionId: region.id,
          regionName: region.name,
        }),
        expect.objectContaining({
          instanceId: laterInstance.id,
          parentId: otherAo.id,
          parentName: otherAo.name,
          parentLogo: "https://example.com/other-ao.png",
          regionId: otherRegion.id,
          regionName: otherRegion.name,
        }),
      ]);
    });

    it("should open an away-from-home series occurrence at a location with no series of its own", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");
      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");
      const homeLocation = await createTestLocation(region.id);
      const awayLocation = await createTestLocation(region.id);
      if (!homeLocation || !awayLocation)
        throw new Error("Failed to create test locations");

      const series = await createDatedEvent({
        aoId: ao.id,
        locationId: homeLocation.id,
        label: "Home Series",
        dayOfWeek: "monday",
        startDate: "2026-01-01",
      });

      const [awayInstance] = await db
        .insert(schema.eventInstances)
        .values({
          name: `Away Occurrence ${uniqueId()}`,
          orgId: ao.id,
          seriesId: series.id,
          locationId: awayLocation.id,
          startDate: await getDbTomorrow(),
          startTime: "0600",
          endTime: "0700",
          highlight: false,
          isActive: true,
          isPrivate: false,
          seriesException: null,
        })
        .returning();
      if (!awayInstance) throw new Error("Failed to create away instance");
      createdEventInstanceIds.push(awayInstance.id);

      const client = createTestClient();
      const pins = await client.map.location.upcomingInstances();
      expect(pins.some((pin) => pin.id === awayInstance.id)).toBe(true);

      const workout = await client.map.location.locationWorkout({
        locationId: awayLocation.id,
      });

      expect(workout.message).toBeUndefined();
      expect(workout.location).toEqual(
        expect.objectContaining({
          id: awayLocation.id,
          events: [],
          parentId: ao.id,
          regionId: region.id,
        }),
      );
      expect(workout.location?.instanceOrgs).toEqual([
        expect.objectContaining({
          instanceId: awayInstance.id,
          parentId: ao.id,
        }),
      ]);
    });

    it("should open a one-off pin at a location whose only series is under a retired AO", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");
      const retiredAo = await createTestAO(region.id);
      if (!retiredAo) throw new Error("Failed to create retired AO");
      const { ao, location, instance } = await createInstanceOnlyFixture();

      await createDatedEvent({
        aoId: retiredAo.id,
        locationId: location.id,
        label: "Retired AO Series",
        dayOfWeek: "monday",
        startDate: "2026-01-01",
      });
      await db
        .update(schema.orgs)
        .set({ isActive: false })
        .where(eq(schema.orgs.id, retiredAo.id));

      const client = createTestClient();
      const locations = await client.map.location.eventsAndLocations();
      expect(
        locations.find((loc: [number, ...unknown[]]) => loc[0] === location.id),
      ).toBeUndefined();
      const pins = await client.map.location.upcomingInstances();
      expect(pins.some((pin) => pin.id === instance.id)).toBe(true);

      const workout = await client.map.location.locationWorkout({
        locationId: location.id,
      });

      expect(workout.message).toBeUndefined();
      expect(workout.location).toEqual(
        expect.objectContaining({
          id: location.id,
          events: [],
          parentId: ao.id,
        }),
      );
      expect(workout.location?.instanceOrgs).toEqual([
        expect.objectContaining({ instanceId: instance.id, parentId: ao.id }),
      ]);
    });

    it("should return each one-off's orgs while keeping a series location's own AO and region", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion({
        logoUrl: "https://example.com/series-region.png",
      });
      if (!region) throw new Error("Failed to create test region");
      const seriesAo = await createTestAO(region.id, {
        logoUrl: "https://example.com/series-ao.png",
      });
      if (!seriesAo) throw new Error("Failed to create series AO");
      const location = await createTestLocation(region.id);
      if (!location) throw new Error("Failed to create test location");
      const series = await createDatedEvent({
        aoId: seriesAo.id,
        locationId: location.id,
        label: "Home Series",
        dayOfWeek: "monday",
        startDate: "2026-01-01",
      });

      const otherRegion = await createTestRegion({
        logoUrl: "https://example.com/one-off-region.png",
      });
      if (!otherRegion) throw new Error("Failed to create other region");
      const otherAo = await createTestAO(otherRegion.id, {
        logoUrl: "https://example.com/one-off-ao.png",
      });
      if (!otherAo) throw new Error("Failed to create other AO");
      const [oneOff] = await db
        .insert(schema.eventInstances)
        .values({
          name: `Other-Org One-Off ${uniqueId()}`,
          orgId: otherAo.id,
          seriesId: null,
          locationId: location.id,
          startDate: await getDbTomorrow(),
          startTime: "0600",
          endTime: "0700",
          highlight: false,
          isActive: true,
          isPrivate: false,
        })
        .returning();
      if (!oneOff) throw new Error("Failed to create one-off instance");
      createdEventInstanceIds.push(oneOff.id);

      const [laterOneOff] = await db
        .insert(schema.eventInstances)
        .values({
          name: `Home-Org One-Off ${uniqueId()}`,
          orgId: seriesAo.id,
          seriesId: null,
          locationId: location.id,
          startDate: shiftDays(await getDbTomorrow(), 1),
          startTime: "0600",
          endTime: "0700",
          highlight: false,
          isActive: true,
          isPrivate: false,
        })
        .returning();
      if (!laterOneOff) throw new Error("Failed to create later one-off");
      createdEventInstanceIds.push(laterOneOff.id);

      const client = createTestClient();
      const workout = await client.map.location.locationWorkout({
        locationId: location.id,
      });

      expect(workout.location?.instanceOrgs).toEqual([
        expect.objectContaining({
          instanceId: oneOff.id,
          parentId: otherAo.id,
          parentName: otherAo.name,
          parentLogo: "https://example.com/one-off-ao.png",
          regionId: otherRegion.id,
          regionName: otherRegion.name,
          regionLogo: "https://example.com/one-off-region.png",
        }),
        expect.objectContaining({
          instanceId: laterOneOff.id,
          parentId: seriesAo.id,
          parentName: seriesAo.name,
          parentLogo: "https://example.com/series-ao.png",
          regionId: region.id,
          regionName: region.name,
          regionLogo: "https://example.com/series-region.png",
        }),
      ]);
      expect(workout.location?.events).toEqual([
        expect.objectContaining({ id: series.id }),
      ]);
      expect(workout.location).toEqual(
        expect.objectContaining({
          parentId: seriesAo.id,
          parentName: seriesAo.name,
          parentLogo: "https://example.com/series-ao.png",
          regionId: region.id,
          regionName: region.name,
          regionLogo: "https://example.com/series-region.png",
        }),
      );
    });

    it.each([
      {
        label: "exclude an ordinary occurrence at its series' location",
        seriesException: null,
        visible: false,
      },
      {
        label: "include a same-location series exception's own AO and region",
        seriesException: "different-time" as const,
        visible: true,
      },
    ])("should $label", async ({ seriesException, visible }) => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const { region, ao, location, instance } =
        await createInstanceOnlyFixture({ seriesException });
      const seriesRegion = await createTestRegion();
      if (!seriesRegion) throw new Error("Failed to create series region");
      const seriesAo = await createTestAO(seriesRegion.id);
      if (!seriesAo) throw new Error("Failed to create series AO");
      const series = await createDatedEvent({
        aoId: seriesAo.id,
        locationId: location.id,
        label: "Same-Location Series",
        dayOfWeek: "monday",
        startDate: "2026-01-01",
      });
      await db
        .update(schema.eventInstances)
        .set({ seriesId: series.id })
        .where(eq(schema.eventInstances.id, instance.id));

      const client = createTestClient();
      const workout = await client.map.location.locationWorkout({
        locationId: location.id,
      });

      expect(workout.location?.instanceOrgs).toEqual(
        visible
          ? [
              expect.objectContaining({
                instanceId: instance.id,
                parentId: ao.id,
                parentName: ao.name,
                regionId: region.id,
                regionName: region.name,
              }),
            ]
          : [],
      );
      // Distinct orgs expose any accidental use of instance metadata as the
      // recurring workout's defaults, even when the exception is visible.
      expect(workout.location).toEqual(
        expect.objectContaining({
          id: location.id,
          parentId: seriesAo.id,
          parentName: seriesAo.name,
          regionId: seriesRegion.id,
          regionName: seriesRegion.name,
          events: [
            expect.objectContaining({ id: series.id, aoId: seriesAo.id }),
          ],
        }),
      );
    });

    it.each([
      { label: "private", flags: { isActive: true, isPrivate: true } },
      { label: "deactivated", flags: { isActive: false, isPrivate: false } },
    ])(
      "should exclude $label instances from a series location's organization context",
      async ({ flags }) => {
        const session = await createAdminSession();
        await mockAuthWithSession(session);

        const { location, instance } = await createInstanceOnlyFixture(flags);
        const region = await createTestRegion();
        if (!region) throw new Error("Failed to create test region");
        const seriesAo = await createTestAO(region.id);
        if (!seriesAo) throw new Error("Failed to create series AO");
        const series = await createDatedEvent({
          aoId: seriesAo.id,
          locationId: location.id,
          label: "Visible Home Series",
          dayOfWeek: "monday",
          startDate: "2026-01-01",
        });

        const client = createTestClient();
        const pins = await client.map.location.upcomingInstances();
        expect(pins.some((pin) => pin.id === instance.id)).toBe(false);

        const workout = await client.map.location.locationWorkout({
          locationId: location.id,
        });
        expect(workout.location?.instanceOrgs).toEqual([]);
        expect(workout.location?.events).toEqual([
          expect.objectContaining({ id: series.id }),
        ]);
        expect(workout.location).toEqual(
          expect.objectContaining({
            parentId: seriesAo.id,
            regionId: region.id,
          }),
        );
      },
    );

    it("should order same-day instances by start time with no start time last", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");
      const location = await createTestLocation(region.id);
      if (!location) throw new Error("Failed to create test location");
      const tomorrow = await getDbTomorrow();

      // Inserted 0700, null, 0600 so neither insert order nor id order
      // matches the expected result.
      const instanceIdsByTime: Record<string, number> = {};
      for (const startTime of ["0700", null, "0600"]) {
        const ao = await createTestAO(region.id);
        if (!ao) throw new Error("Failed to create test AO");
        const [instance] = await db
          .insert(schema.eventInstances)
          .values({
            name: `Same-Day Instance ${uniqueId()}`,
            orgId: ao.id,
            seriesId: null,
            locationId: location.id,
            startDate: tomorrow,
            startTime,
            endTime: null,
            highlight: false,
            isActive: true,
            isPrivate: false,
          })
          .returning();
        if (!instance) throw new Error("Failed to create instance");
        createdEventInstanceIds.push(instance.id);
        instanceIdsByTime[startTime ?? "null"] = instance.id;
      }

      const client = createTestClient();
      const workout = await client.map.location.locationWorkout({
        locationId: location.id,
      });

      const instanceOrgs = workout.location?.instanceOrgs ?? [];
      expect(instanceOrgs.map((orgs) => orgs.instanceId)).toEqual([
        instanceIdsByTime["0600"],
        instanceIdsByTime["0700"],
        instanceIdsByTime.null,
      ]);
      expect(workout.location?.parentId).toBe(instanceOrgs[0]?.parentId);
    });

    it("should still report no longer scheduled when the only instance is private", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const { location, instance } = await createInstanceOnlyFixture({
        isPrivate: true,
      });

      const client = createTestClient();
      const pins = await client.map.location.upcomingInstances();
      expect(pins.some((pin) => pin.id === instance.id)).toBe(false);

      const workout = await client.map.location.locationWorkout({
        locationId: location.id,
      });
      expect(workout.location).toBeNull();
      expect(workout.message).toBe("This workout is no longer scheduled.");
    });

    it("should still report no longer scheduled when the only instance is past the 30-day window", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const today = await getDbCurrentDate();
      const { location } = await createInstanceOnlyFixture({
        startDate: shiftDays(today, 31),
      });

      const client = createTestClient();
      const workout = await client.map.location.locationWorkout({
        locationId: location.id,
      });
      expect(workout.location).toBeNull();
      expect(workout.message).toBe("This workout is no longer scheduled.");
    });

    it("says a missing location is no longer scheduled", async () => {
      await mockAuthWithSession(null);
      const workout = await createTestClient().map.location.locationWorkout({
        locationId: 2_000_000_000,
      });
      expect(workout.location).toBeNull();
      expect(workout.message).toBe("This workout is no longer scheduled.");
    });

    it("says coordinates are missing when the location has no lat or lon", async () => {
      await mockAuthWithSession(await createAdminSession());
      const region = await createTestRegion();
      if (!region) throw new Error("Failed to create test region");
      const [location] = await db
        .insert(schema.locations)
        .values({
          name: `Unlocated ${uniqueId()}`,
          orgId: region.id,
          isActive: true,
          latitude: null,
          longitude: null,
        })
        .returning();
      if (!location) throw new Error("Failed to create test location");
      createdLocationIds.push(location.id);
      const ao = await createTestAO(region.id);
      if (!ao) throw new Error("Failed to create test AO");
      const today = await getDbCurrentDate();
      await createDatedEvent({
        aoId: ao.id,
        locationId: location.id,
        label: "Unlocated",
        dayOfWeek: "monday",
        startDate: shiftDays(today, -7),
      });

      const workout = await createTestClient().map.location.locationWorkout({
        locationId: location.id,
      });
      expect(workout.location).toBeNull();
      expect(workout.message).toBe(
        `Lat/lng not found for location id: ${location.id}`,
      );
    });
  });
});
