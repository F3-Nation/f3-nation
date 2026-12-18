/**
 * Tests for createAO / updateAO parent-type validation, and for the AO's
 * default location following an AO region move
 *
 * These tests require:
 * - TEST_DATABASE_URL environment variable to be set
 * - Test database to be seeded with test data
 */

import { randomUUID } from "node:crypto";

import { and, eq, inArray, schema, sql } from "@acme/db";
import { db } from "@acme/db/client";
import { TEST_SECTOR_ORG_ID } from "@acme/shared/app/constants";
import { afterAll, describe, expect, it } from "vitest";

import { createTestClient, mockAuthWithSession } from "../__tests__/test-utils";
import type { Context } from "../shared";
import { cleanup, createEditorSession, uniqueId } from "../testing";
import { createAO, updateAO } from "./ao-handlers";
import { handleMoveAOToDifferentRegion } from "./update-request-handlers";

const ctx: Context = { session: null, db };

describe("createAO / updateAO parent-type validation", () => {
  const createdOrgIds: number[] = [];

  afterAll(async () => {
    for (const orgId of createdOrgIds.reverse()) {
      try {
        await cleanup.org(orgId);
      } catch {
        // Ignore errors during cleanup
      }
    }
  });

  it("createAO rejects a regionId that isn't actually a region", async () => {
    await expect(
      createAO(ctx, {
        regionId: TEST_SECTOR_ORG_ID,
        aoName: `Bad Region AO ${uniqueId()}`,
      }),
    ).rejects.toThrow(/AO.*Sector/);
  });

  it("createAO succeeds with a valid region parent", async () => {
    const [region] = await db
      .insert(schema.orgs)
      .values({
        name: `Ao Handler Region ${uniqueId()}`,
        orgType: "region",
        parentId: TEST_SECTOR_ORG_ID,
        isActive: true,
      })
      .returning();
    if (!region) throw new Error("Failed to create test region");
    createdOrgIds.push(region.id);

    const aoId = await createAO(ctx, {
      regionId: region.id,
      aoName: `Good Region AO ${uniqueId()}`,
    });
    createdOrgIds.push(aoId);

    const [ao] = await db
      .select()
      .from(schema.orgs)
      .where(eq(schema.orgs.id, aoId));
    expect(ao?.parentId).toBe(region.id);
  });

  it("updateAO rejects moving to a parent that isn't a region", async () => {
    const [region] = await db
      .insert(schema.orgs)
      .values({
        name: `Ao Handler Update Region ${uniqueId()}`,
        orgType: "region",
        parentId: TEST_SECTOR_ORG_ID,
        isActive: true,
      })
      .returning();
    if (!region) throw new Error("Failed to create test region");
    createdOrgIds.push(region.id);

    const aoId = await createAO(ctx, {
      regionId: region.id,
      aoName: `Move Reject AO ${uniqueId()}`,
    });
    createdOrgIds.push(aoId);

    await expect(
      updateAO(ctx, { id: aoId, parentId: TEST_SECTOR_ORG_ID }),
    ).rejects.toThrow(/AO.*Sector/);
  });

  it("returns the locked source and committed destination regions for an AO move", async () => {
    const [source, destination] = await db
      .insert(schema.orgs)
      .values([
        {
          name: `AO Move Source ${uniqueId()}`,
          orgType: "region",
          parentId: TEST_SECTOR_ORG_ID,
          isActive: true,
        },
        {
          name: `AO Move Destination ${uniqueId()}`,
          orgType: "region",
          parentId: TEST_SECTOR_ORG_ID,
          isActive: true,
        },
      ])
      .returning();
    if (!source || !destination) throw new Error("Failed to create regions");
    createdOrgIds.push(source.id, destination.id);

    const aoId = await createAO(ctx, {
      regionId: source.id,
      aoName: `Moving AO ${uniqueId()}`,
    });
    createdOrgIds.push(aoId);

    const updated = await updateAO(ctx, {
      id: aoId,
      parentId: destination.id,
    });

    expect(updated.oldRegionId).toBe(source.id);
    expect(updated.newRegionId).toBe(destination.id);
  });
});

describe("AO region move keeps the AO's default location", () => {
  const regionIds: number[] = [];
  const aoIds: number[] = [];

  afterAll(async () => {
    if (aoIds.length > 0) {
      await db
        .delete(schema.eventInstances)
        .where(inArray(schema.eventInstances.orgId, aoIds));
      await db
        .update(schema.orgs)
        .set({ defaultLocationId: null })
        .where(inArray(schema.orgs.id, aoIds));
      await db.delete(schema.events).where(inArray(schema.events.orgId, aoIds));
    }
    if (regionIds.length > 0) {
      await db
        .delete(schema.locations)
        .where(inArray(schema.locations.orgId, regionIds));
    }
    const cleanupErrors: unknown[] = [];
    for (const orgId of [...aoIds.reverse(), ...regionIds.reverse()]) {
      try {
        await cleanup.org(orgId);
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        cleanupErrors,
        "Failed to clean up fixture organizations",
      );
    }
  });

  const createRegions = async () => {
    const [source, destination] = await db
      .insert(schema.orgs)
      .values([
        {
          name: `Default Move Source ${uniqueId()}`,
          orgType: "region",
          parentId: TEST_SECTOR_ORG_ID,
          isActive: true,
        },
        {
          name: `Default Move Destination ${uniqueId()}`,
          orgType: "region",
          parentId: TEST_SECTOR_ORG_ID,
          isActive: true,
        },
      ])
      .returning();
    if (!source || !destination) throw new Error("Failed to create regions");
    regionIds.push(source.id, destination.id);
    return { source, destination };
  };

  const createAoIn = async (regionId: number) => {
    const [ao] = await db
      .insert(schema.orgs)
      .values({
        name: `Default Move AO ${uniqueId()}`,
        orgType: "ao",
        parentId: regionId,
        isActive: true,
      })
      .returning();
    if (!ao) throw new Error("Failed to create AO");
    aoIds.push(ao.id);
    return ao;
  };

  const createLocationIn = async (regionId: number) => {
    const [location] = await db
      .insert(schema.locations)
      .values({
        name: `Default Move Location ${uniqueId()}`,
        orgId: regionId,
        isActive: true,
        latitude: 35.2,
        longitude: -80.8,
        addressStreet: "1 Main St",
      })
      .returning();
    if (!location) throw new Error("Failed to create location");
    return location;
  };

  const createSeries = async (aoId: number, locationId: number) => {
    const [series] = await db
      .insert(schema.events)
      .values({
        name: `Default Move Series ${uniqueId()}`,
        orgId: aoId,
        locationId,
        dayOfWeek: "monday",
        startTime: "0530",
        endTime: "0615",
        recurrencePattern: "weekly",
        recurrenceInterval: 1,
        startDate: "2026-01-05",
        isActive: true,
        highlight: false,
        isPrivate: false,
      })
      .returning();
    if (!series) throw new Error("Failed to create series");
    return series;
  };

  const setDefaultLocation = (orgId: number, locationId: number | null) =>
    db
      .update(schema.orgs)
      .set({ defaultLocationId: locationId })
      .where(eq(schema.orgs.id, orgId));

  const defaultLocationOf = async (orgId: number) => {
    const [org] = await db
      .select({ defaultLocationId: schema.orgs.defaultLocationId })
      .from(schema.orgs)
      .where(eq(schema.orgs.id, orgId));
    return org?.defaultLocationId ?? null;
  };

  const isoDateDaysFromNow = (days: number) => {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };

  const createInstanceAt = async ({
    aoId,
    locationId,
    startDate,
    seriesId = null,
  }: {
    aoId: number;
    locationId: number;
    startDate: string;
    seriesId?: number | null;
  }) => {
    const [instance] = await db
      .insert(schema.eventInstances)
      .values({
        name: `Default Move Instance ${uniqueId()}`,
        orgId: aoId,
        locationId,
        seriesId,
        startDate,
        isActive: true,
        highlight: false,
        isPrivate: false,
      })
      .returning();
    if (!instance) throw new Error("Failed to create event instance");
    return instance;
  };

  const locationById = async (locationId: number) => {
    const [location] = await db
      .select()
      .from(schema.locations)
      .where(eq(schema.locations.id, locationId));
    if (!location) throw new Error(`Location ${locationId} not found`);
    return location;
  };

  const seriesLocationOf = async (seriesId: number) => {
    const [series] = await db
      .select({ locationId: schema.events.locationId })
      .from(schema.events)
      .where(eq(schema.events.id, seriesId));
    if (series?.locationId == null) {
      throw new Error(`Series ${seriesId} has no location`);
    }
    return series.locationId;
  };

  const backendPid = async (tx: Pick<typeof db, "execute">) => {
    const [row] = await tx.execute<{ pid: number }>(
      sql`SELECT pg_backend_pid() AS pid`,
    );
    if (!row) throw new Error("pg_backend_pid returned no row");
    return row.pid;
  };

  /** Waits until some other session is blocked by a lock `blockerPid` holds. */
  const waitForLockWait = async (blockerPid: number) => {
    await waitForLockWaiters(blockerPid, 1);
  };

  /**
   * Same wait, for a lock on `events` rather than `event_instances`. The
   * shared waiter query matches event_instances only.
   */
  const waitForSeriesLock = async (blockerPid: number) => {
    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline) {
      const rows = await db.execute(sql`
        SELECT activity.pid
        FROM pg_stat_activity AS activity
        WHERE activity.wait_event_type = 'Lock'
          AND activity.query ILIKE '%"events"%'
          AND activity.query NOT ILIKE '%event_instances%'
          AND ${blockerPid}::int = ANY(pg_blocking_pids(activity.pid))
      `);
      if (rows.length >= 1) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const waiting = await db.execute<{ query: string | null }>(sql`
      SELECT left(activity.query, 240) AS query
      FROM pg_stat_activity AS activity
      WHERE activity.wait_event_type = 'Lock'
        AND ${blockerPid}::int = ANY(pg_blocking_pids(activity.pid))
    `);
    const queries = waiting.map((row) => row.query).join(" | ");
    throw new Error(
      `Expected a session to wait on an events lock held by ${blockerPid}. Waiting: ${queries}`,
    );
  };

  /**
   * Waits until `count` sessions are blocked by `blockerPid`, including a
   * session queued behind one of those direct waiters.
   */
  const waitForLockWaiters = async (blockerPid: number, count: number) => {
    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline) {
      const rows = await db.execute(sql`
        SELECT DISTINCT activity.pid, left(activity.query, 180) AS query
        FROM pg_stat_activity AS activity
        WHERE activity.wait_event_type = 'Lock'
          AND activity.query ILIKE '%event_instances%'
          AND (
            ${blockerPid}::int = ANY(pg_blocking_pids(activity.pid))
            OR EXISTS (
              SELECT 1
              FROM pg_stat_activity AS direct
              WHERE ${blockerPid}::int = ANY(pg_blocking_pids(direct.pid))
                AND direct.pid = ANY(pg_blocking_pids(activity.pid))
            )
          )
      `);
      if (rows.length >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(
      `Expected ${count} sessions to wait on a lock held by ${blockerPid}`,
    );
  };

  const isDeadlock = (error: unknown) => {
    const seen = new Set<unknown>();
    let current: unknown = error;
    while (current && typeof current === "object" && !seen.has(current)) {
      seen.add(current);
      if ("code" in current && current.code === "40P01") return true;
      if (
        current instanceof Error &&
        current.message.includes("deadlock detected")
      ) {
        return true;
      }
      current = "cause" in current ? current.cause : undefined;
    }
    return false;
  };

  const settledDeadlock = (result: PromiseSettledResult<unknown>) =>
    result.status === "rejected" && isDeadlock(result.reason);

  const instanceLocationOf = async (instanceId: number) => {
    const [row] = await db
      .select({ locationId: schema.eventInstances.locationId })
      .from(schema.eventInstances)
      .where(eq(schema.eventInstances.id, instanceId));
    return row?.locationId;
  };

  it("handleMoveAOToDifferentRegion points the default at the series' copied location", async () => {
    const { source, destination } = await createRegions();
    const ao = await createAoIn(source.id);
    const location = await createLocationIn(source.id);
    const series = await createSeries(ao.id, location.id);
    await setDefaultLocation(ao.id, location.id);

    await handleMoveAOToDifferentRegion(ctx, {
      id: randomUUID(),
      requestType: "move_ao_to_different_region",
      submittedBy: "test@example.com",
      originalRegionId: source.id,
      originalAoId: ao.id,
      newRegionId: destination.id,
    });

    const seriesLocationId = await seriesLocationOf(series.id);
    expect(seriesLocationId).not.toBe(location.id);
    expect(await defaultLocationOf(ao.id)).toBe(seriesLocationId);
    expect(await locationById(seriesLocationId)).toMatchObject({
      orgId: destination.id,
      isActive: true,
    });
    expect((await locationById(location.id)).isActive).toBe(false);
  });

  it("updateAO copies a default location no series uses into the new region", async () => {
    const { source, destination } = await createRegions();
    const ao = await createAoIn(source.id);
    const seriesLocation = await createLocationIn(source.id);
    const defaultOnly = await createLocationIn(source.id);
    await createSeries(ao.id, seriesLocation.id);
    await setDefaultLocation(ao.id, defaultOnly.id);

    const updated = await updateAO(ctx, {
      id: ao.id,
      parentId: destination.id,
      internal: true,
    });

    const newDefaultId = await defaultLocationOf(ao.id);
    if (newDefaultId == null) throw new Error("AO lost its default location");
    expect(newDefaultId).not.toBe(defaultOnly.id);
    expect(updated.defaultLocationId).toBe(newDefaultId);
    expect(updated.newLocationIds).toContain(newDefaultId);
    expect(await locationById(newDefaultId)).toMatchObject({
      orgId: destination.id,
      isActive: true,
      name: defaultOnly.name,
      addressStreet: defaultOnly.addressStreet,
      latitude: defaultOnly.latitude,
      longitude: defaultOnly.longitude,
    });
    // Nothing else uses the original, so it's switched off like the series'
    // old location rather than left behind as an active duplicate.
    expect((await locationById(defaultOnly.id)).isActive).toBe(false);
  });

  it("updateAO leaves an AO without a default location alone", async () => {
    const { source, destination } = await createRegions();
    const ao = await createAoIn(source.id);
    const location = await createLocationIn(source.id);
    const series = await createSeries(ao.id, location.id);

    const updated = await updateAO(ctx, {
      id: ao.id,
      parentId: destination.id,
    });

    expect(await defaultLocationOf(ao.id)).toBeNull();
    // Only the series' location was copied.
    expect(updated.newLocationIds).toEqual([await seriesLocationOf(series.id)]);
    const destinationLocations = await db
      .select({ id: schema.locations.id })
      .from(schema.locations)
      .where(eq(schema.locations.orgId, destination.id));
    expect(destinationLocations).toHaveLength(1);
  });

  it("updateAO copies a default shared with an AO that stays, and leaves that AO's default alone", async () => {
    const { source, destination } = await createRegions();
    const movingAo = await createAoIn(source.id);
    const stayingAo = await createAoIn(source.id);
    const seriesLocation = await createLocationIn(source.id);
    const shared = await createLocationIn(source.id);
    await createSeries(movingAo.id, seriesLocation.id);
    await setDefaultLocation(movingAo.id, shared.id);
    await setDefaultLocation(stayingAo.id, shared.id);

    await updateAO(ctx, {
      id: movingAo.id,
      parentId: destination.id,
      internal: true,
    });

    const movedDefaultId = await defaultLocationOf(movingAo.id);
    if (movedDefaultId == null) throw new Error("AO lost its default location");
    expect(movedDefaultId).not.toBe(shared.id);
    expect((await locationById(movedDefaultId)).orgId).toBe(destination.id);
    expect(await defaultLocationOf(stayingAo.id)).toBe(shared.id);
    expect(await locationById(shared.id)).toMatchObject({
      orgId: source.id,
      isActive: true,
    });
  });

  it("updateAO swaps an echoed old default for its copy instead of writing it back", async () => {
    const { source, destination } = await createRegions();
    const ao = await createAoIn(source.id);
    const location = await createLocationIn(source.id);
    const series = await createSeries(ao.id, location.id);
    await setDefaultLocation(ao.id, location.id);

    await updateAO(ctx, {
      id: ao.id,
      parentId: destination.id,
      defaultLocationId: location.id,
    });

    expect(await defaultLocationOf(ao.id)).toBe(
      await seriesLocationOf(series.id),
    );
  });

  it("updateAO leaves a default location from another region alone and still moves the AO", async () => {
    const { source, destination } = await createRegions();
    const { source: otherRegion } = await createRegions();
    const ao = await createAoIn(source.id);
    const seriesLocation = await createLocationIn(source.id);
    const elsewhere = await createLocationIn(otherRegion.id);
    const series = await createSeries(ao.id, seriesLocation.id);
    await setDefaultLocation(ao.id, elsewhere.id);

    const updated = await updateAO(ctx, {
      id: ao.id,
      parentId: destination.id,
    });

    expect(updated.parentId).toBe(destination.id);
    expect(await defaultLocationOf(ao.id)).toBe(elsewhere.id);
    expect(await locationById(elsewhere.id)).toMatchObject({
      orgId: otherRegion.id,
      isActive: true,
    });
    // Only the series' location was copied; the default wasn't.
    expect(updated.newLocationIds).toEqual([await seriesLocationOf(series.id)]);
  });

  it("updateAO keeps a series location active while an AO that stays uses it as its default", async () => {
    const { source, destination } = await createRegions();
    const movingAo = await createAoIn(source.id);
    const stayingAo = await createAoIn(source.id);
    const shared = await createLocationIn(source.id);
    const series = await createSeries(movingAo.id, shared.id);
    await setDefaultLocation(stayingAo.id, shared.id);

    await updateAO(ctx, { id: movingAo.id, parentId: destination.id });

    const seriesLocationId = await seriesLocationOf(series.id);
    expect(seriesLocationId).not.toBe(shared.id);
    expect((await locationById(seriesLocationId)).orgId).toBe(destination.id);
    expect(await defaultLocationOf(stayingAo.id)).toBe(shared.id);
    expect(await locationById(shared.id)).toMatchObject({
      orgId: source.id,
      isActive: true,
    });
  });

  it("updateAO leaves an inactive default location alone instead of copying it", async () => {
    const { source, destination } = await createRegions();
    const ao = await createAoIn(source.id);
    const seriesLocation = await createLocationIn(source.id);
    const inactiveDefault = await createLocationIn(source.id);
    await db
      .update(schema.locations)
      .set({ isActive: false })
      .where(eq(schema.locations.id, inactiveDefault.id));
    const series = await createSeries(ao.id, seriesLocation.id);
    await setDefaultLocation(ao.id, inactiveDefault.id);

    const updated = await updateAO(ctx, {
      id: ao.id,
      parentId: destination.id,
    });

    expect(await defaultLocationOf(ao.id)).toBe(inactiveDefault.id);
    expect(updated.newLocationIds).toEqual([await seriesLocationOf(series.id)]);
  });

  it("moving an AO away and back leaves one active copy of each location", async () => {
    const { source, destination } = await createRegions();
    const ao = await createAoIn(source.id);
    const seriesLocation = await createLocationIn(source.id);
    const defaultOnly = await createLocationIn(source.id);
    const series = await createSeries(ao.id, seriesLocation.id);
    await setDefaultLocation(ao.id, defaultOnly.id);

    await updateAO(ctx, {
      id: ao.id,
      parentId: destination.id,
      internal: true,
    });
    await updateAO(ctx, { id: ao.id, parentId: source.id, internal: true });

    const activeLocationsIn = async (regionId: number) =>
      (
        await db
          .select({ id: schema.locations.id })
          .from(schema.locations)
          .where(
            and(
              eq(schema.locations.orgId, regionId),
              eq(schema.locations.isActive, true),
            ),
          )
      ).map(({ id }) => id);

    // Each move copies; the copies left behind are switched off, not piled up.
    expect(await activeLocationsIn(destination.id)).toEqual([]);
    const activeInSource = await activeLocationsIn(source.id);
    expect(activeInSource).toHaveLength(2);
    expect(activeInSource).toEqual(
      expect.arrayContaining([
        await seriesLocationOf(series.id),
        await defaultLocationOf(ao.id),
      ]),
    );
    expect(activeInSource).not.toContain(seriesLocation.id);
    expect(activeInSource).not.toContain(defaultOnly.id);
  });

  it("updateAO copies a default that a staying AO's series uses, and keeps the original active", async () => {
    const { source, destination } = await createRegions();
    const movingAo = await createAoIn(source.id);
    const stayingAo = await createAoIn(source.id);
    const seriesLocation = await createLocationIn(source.id);
    const shared = await createLocationIn(source.id);
    await createSeries(movingAo.id, seriesLocation.id);
    const stayingSeries = await createSeries(stayingAo.id, shared.id);
    await setDefaultLocation(movingAo.id, shared.id);

    await updateAO(ctx, {
      id: movingAo.id,
      parentId: destination.id,
      internal: true,
    });

    const movedDefaultId = await defaultLocationOf(movingAo.id);
    if (movedDefaultId == null) throw new Error("AO lost its default location");
    expect(movedDefaultId).not.toBe(shared.id);
    expect(await locationById(movedDefaultId)).toMatchObject({
      orgId: destination.id,
      isActive: true,
    });
    expect(await seriesLocationOf(stayingSeries.id)).toBe(shared.id);
    expect(await locationById(shared.id)).toMatchObject({
      orgId: source.id,
      isActive: true,
    });
  });

  it("updateAO swaps an echoed default that no series uses for its copy", async () => {
    const { source, destination } = await createRegions();
    const ao = await createAoIn(source.id);
    const seriesLocation = await createLocationIn(source.id);
    const defaultOnly = await createLocationIn(source.id);
    await createSeries(ao.id, seriesLocation.id);
    await setDefaultLocation(ao.id, defaultOnly.id);

    await updateAO(ctx, {
      id: ao.id,
      parentId: destination.id,
      defaultLocationId: defaultOnly.id,
      internal: true,
    });

    const newDefaultId = await defaultLocationOf(ao.id);
    if (newDefaultId == null) throw new Error("AO lost its default location");
    expect(newDefaultId).not.toBe(defaultOnly.id);
    expect(await locationById(newDefaultId)).toMatchObject({
      orgId: destination.id,
      isActive: true,
    });
    expect((await locationById(defaultOnly.id)).isActive).toBe(false);
  });

  it("updateAO keeps a default the caller already points at in the destination", async () => {
    const { source, destination } = await createRegions();
    const ao = await createAoIn(source.id);
    const seriesLocation = await createLocationIn(source.id);
    await createSeries(ao.id, seriesLocation.id);
    await setDefaultLocation(ao.id, seriesLocation.id);
    const destinationLocation = await createLocationIn(destination.id);

    await updateAO(ctx, {
      id: ao.id,
      parentId: destination.id,
      defaultLocationId: destinationLocation.id,
    });

    expect(await defaultLocationOf(ao.id)).toBe(destinationLocation.id);
    expect(await locationById(destinationLocation.id)).toMatchObject({
      orgId: destination.id,
      isActive: true,
    });
  });

  it("updateAO moves the AO's own upcoming workouts onto the copied location and switches the old venue off", async () => {
    const { source, destination } = await createRegions();
    const movingAo = await createAoIn(source.id);
    const location = await createLocationIn(source.id);
    const series = await createSeries(movingAo.id, location.id);
    const otherSeries = await createSeries(movingAo.id, location.id);
    await setDefaultLocation(movingAo.id, location.id);
    const instance = await createInstanceAt({
      aoId: movingAo.id,
      locationId: location.id,
      seriesId: series.id,
      startDate: isoDateDaysFromNow(1),
    });
    const otherInstance = await createInstanceAt({
      aoId: movingAo.id,
      locationId: location.id,
      seriesId: otherSeries.id,
      startDate: isoDateDaysFromNow(2),
    });

    await updateAO(ctx, { id: movingAo.id, parentId: destination.id });

    const seriesLocationId = await seriesLocationOf(series.id);
    expect(seriesLocationId).not.toBe(location.id);
    expect(await seriesLocationOf(otherSeries.id)).toBe(seriesLocationId);
    expect(await defaultLocationOf(movingAo.id)).toBe(seriesLocationId);
    expect((await locationById(seriesLocationId)).orgId).toBe(destination.id);
    const [moved] = await db
      .select({ locationId: schema.eventInstances.locationId })
      .from(schema.eventInstances)
      .where(eq(schema.eventInstances.id, instance.id));
    expect(moved?.locationId).toBe(seriesLocationId);
    const [otherMoved] = await db
      .select({ locationId: schema.eventInstances.locationId })
      .from(schema.eventInstances)
      .where(eq(schema.eventInstances.id, otherInstance.id));
    expect(otherMoved?.locationId).toBe(seriesLocationId);
    expect((await locationById(location.id)).isActive).toBe(false);
  });

  it("updateAO keeps a default location active while an upcoming workout uses it", async () => {
    const { source, destination } = await createRegions();
    const movingAo = await createAoIn(source.id);
    const stayingAo = await createAoIn(source.id);
    const seriesLocation = await createLocationIn(source.id);
    const defaultOnly = await createLocationIn(source.id);
    await createSeries(movingAo.id, seriesLocation.id);
    await setDefaultLocation(movingAo.id, defaultOnly.id);
    const instance = await createInstanceAt({
      aoId: stayingAo.id,
      locationId: defaultOnly.id,
      startDate: isoDateDaysFromNow(1),
    });

    await updateAO(ctx, {
      id: movingAo.id,
      parentId: destination.id,
      internal: true,
    });

    const newDefaultId = await defaultLocationOf(movingAo.id);
    if (newDefaultId == null) throw new Error("AO lost its default location");
    expect(newDefaultId).not.toBe(defaultOnly.id);
    expect(await locationById(newDefaultId)).toMatchObject({
      orgId: destination.id,
      isActive: true,
    });
    expect(await locationById(defaultOnly.id)).toMatchObject({
      orgId: source.id,
      isActive: true,
    });
    const [kept] = await db
      .select({ locationId: schema.eventInstances.locationId })
      .from(schema.eventInstances)
      .where(eq(schema.eventInstances.id, instance.id));
    expect(kept?.locationId).toBe(defaultOnly.id);
  });

  it("updateAO still switches off a default that only a past workout uses", async () => {
    const { source, destination } = await createRegions();
    const movingAo = await createAoIn(source.id);
    const stayingAo = await createAoIn(source.id);
    const seriesLocation = await createLocationIn(source.id);
    const defaultOnly = await createLocationIn(source.id);
    await createSeries(movingAo.id, seriesLocation.id);
    await setDefaultLocation(movingAo.id, defaultOnly.id);
    await createInstanceAt({
      aoId: stayingAo.id,
      locationId: defaultOnly.id,
      startDate: isoDateDaysFromNow(-30),
    });

    await updateAO(ctx, {
      id: movingAo.id,
      parentId: destination.id,
      internal: true,
    });

    expect((await locationById(defaultOnly.id)).isActive).toBe(false);
  });

  it("updateAO leaves an unreferenced default active when the caller is not internal", async () => {
    const { source, destination } = await createRegions();
    const ao = await createAoIn(source.id);
    const seriesLocation = await createLocationIn(source.id);
    const defaultOnly = await createLocationIn(source.id);
    await createSeries(ao.id, seriesLocation.id);
    await setDefaultLocation(ao.id, defaultOnly.id);

    await updateAO(ctx, { id: ao.id, parentId: destination.id });

    const newDefaultId = await defaultLocationOf(ao.id);
    if (newDefaultId == null) throw new Error("AO lost its default location");
    expect(newDefaultId).not.toBe(defaultOnly.id);
    expect((await locationById(newDefaultId)).orgId).toBe(destination.id);
    expect((await locationById(defaultOnly.id)).isActive).toBe(true);
  });

  it("updateAO keeps a move when the caller echoes an inactive default the series uses", async () => {
    const { source, destination } = await createRegions();
    const ao = await createAoIn(source.id);
    const location = await createLocationIn(source.id);
    await db
      .update(schema.locations)
      .set({ isActive: false })
      .where(eq(schema.locations.id, location.id));
    const series = await createSeries(ao.id, location.id);
    await setDefaultLocation(ao.id, location.id);

    const updated = await updateAO(ctx, {
      id: ao.id,
      parentId: destination.id,
      defaultLocationId: location.id,
      internal: true,
    });

    const seriesLocationId = await seriesLocationOf(series.id);
    expect(seriesLocationId).not.toBe(location.id);
    expect(updated.parentId).toBe(destination.id);
    expect(await defaultLocationOf(ao.id)).toBe(seriesLocationId);
    expect(await locationById(seriesLocationId)).toMatchObject({
      orgId: destination.id,
      isActive: false,
    });
  });

  it("updateAO leaves a staying AO's workout in place when it shares the moving series", async () => {
    const { source, destination } = await createRegions();
    const movingAo = await createAoIn(source.id);
    const stayingAo = await createAoIn(source.id);
    const location = await createLocationIn(source.id);
    const series = await createSeries(movingAo.id, location.id);
    await setDefaultLocation(movingAo.id, location.id);
    const movingInstance = await createInstanceAt({
      aoId: movingAo.id,
      locationId: location.id,
      seriesId: series.id,
      startDate: isoDateDaysFromNow(1),
    });
    const stayingInstance = await createInstanceAt({
      aoId: stayingAo.id,
      locationId: location.id,
      seriesId: series.id,
      startDate: isoDateDaysFromNow(1),
    });

    await updateAO(ctx, {
      id: movingAo.id,
      parentId: destination.id,
      internal: true,
    });

    const seriesLocationId = await seriesLocationOf(series.id);
    const locationsOf = async (instanceId: number) => {
      const [row] = await db
        .select({ locationId: schema.eventInstances.locationId })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.id, instanceId));
      return row?.locationId;
    };
    expect(await locationsOf(movingInstance.id)).toBe(seriesLocationId);
    expect(await locationsOf(stayingInstance.id)).toBe(location.id);
    expect((await locationById(location.id)).isActive).toBe(true);
  });

  it("updateAO moves while a workout edit holds a key share on the venue", async () => {
    const { source, destination } = await createRegions();
    const ao = await createAoIn(source.id);
    const location = await createLocationIn(source.id);
    await createSeries(ao.id, location.id);

    let releaseKeyShare!: () => void;
    const keyShareReleased = new Promise<void>((resolve) => {
      releaseKeyShare = resolve;
    });
    let markKeyShareHeld!: () => void;
    const keyShareHeld = new Promise<void>((resolve) => {
      markKeyShareHeld = resolve;
    });
    const keyShare = db.transaction(async (tx) => {
      await tx.execute(sql`
        SELECT ${schema.locations.id}
        FROM ${schema.locations}
        WHERE ${schema.locations.id} = ${location.id}
        FOR KEY SHARE
      `);
      markKeyShareHeld();
      await keyShareReleased;
    });

    await keyShareHeld;
    const move = updateAO(ctx, {
      id: ao.id,
      parentId: destination.id,
      internal: true,
    });
    let outcome: "moved" | "blocked";
    try {
      outcome = await Promise.race([
        move.then(() => "moved" as const),
        new Promise<"blocked">((resolve) => {
          setTimeout(() => resolve("blocked"), 750);
        }),
      ]);
    } finally {
      releaseKeyShare();
      await keyShare;
    }
    await move;
    expect(outcome).toBe("moved");
  });

  it("updateAO lets two moves from the same region commit together", async () => {
    const { source, destination } = await createRegions();
    const firstAo = await createAoIn(source.id);
    const secondAo = await createAoIn(source.id);
    const firstLocation = await createLocationIn(source.id);
    const secondLocation = await createLocationIn(source.id);
    const firstSeries = await createSeries(firstAo.id, firstLocation.id);
    const secondSeries = await createSeries(secondAo.id, secondLocation.id);
    const firstInstance = await createInstanceAt({
      aoId: firstAo.id,
      locationId: firstLocation.id,
      seriesId: firstSeries.id,
      startDate: isoDateDaysFromNow(1),
    });
    const secondInstance = await createInstanceAt({
      aoId: secondAo.id,
      locationId: secondLocation.id,
      seriesId: secondSeries.id,
      startDate: isoDateDaysFromNow(1),
    });

    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let markLocked!: () => void;
    const locked = new Promise<void>((resolve) => {
      markLocked = resolve;
    });
    let blockerPid = 0;
    const holder = db.transaction(async (tx) => {
      await tx
        .select({ id: schema.eventInstances.id })
        .from(schema.eventInstances)
        .where(
          inArray(schema.eventInstances.id, [
            firstInstance.id,
            secondInstance.id,
          ]),
        )
        .for("update");
      blockerPid = await backendPid(tx);
      markLocked();
      await released;
    });

    await locked;
    const firstMove = updateAO(ctx, {
      id: firstAo.id,
      parentId: destination.id,
      internal: true,
    });
    const secondMove = updateAO(ctx, {
      id: secondAo.id,
      parentId: destination.id,
      internal: true,
    });
    let waitError: unknown;
    try {
      await waitForLockWaiters(blockerPid, 2);
    } catch (error) {
      waitError = error;
    } finally {
      release();
    }
    const results = await Promise.allSettled([firstMove, secondMove, holder]);
    expect(waitError).toBeUndefined();
    expect(results.some(settledDeadlock)).toBe(false);
    for (const result of results) {
      expect(result.status).toBe("fulfilled");
    }
  }, 20_000);

  it("updateAO commits while a workout edit updates one of its upcoming workouts", async () => {
    const { source, destination } = await createRegions();
    const ao = await createAoIn(source.id);
    const location = await createLocationIn(source.id);
    const series = await createSeries(ao.id, location.id);
    const instance = await createInstanceAt({
      aoId: ao.id,
      locationId: location.id,
      seriesId: series.id,
      startDate: isoDateDaysFromNow(1),
    });
    await mockAuthWithSession(
      createEditorSession({
        orgId: ao.id,
        orgName: ao.name,
      }),
    );

    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let markLocked!: () => void;
    const locked = new Promise<void>((resolve) => {
      markLocked = resolve;
    });
    let blockerPid = 0;
    const holder = db.transaction(async (tx) => {
      await tx
        .select({ id: schema.eventInstances.id })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.id, instance.id))
        .for("update");
      blockerPid = await backendPid(tx);
      markLocked();
      await released;
    });

    await locked;
    const move = updateAO(ctx, {
      id: ao.id,
      parentId: destination.id,
      internal: true,
    });
    // The move has to be queued on the workout first. Otherwise the edit
    // can commit and drop its row lock before the move asks for a lock
    // that conflicts with it.
    let edit: Promise<unknown> = Promise.resolve();
    let waitError: unknown;
    try {
      await waitForLockWaiters(blockerPid, 1);
      edit = createTestClient().eventInstance.crupdate({
        id: instance.id,
        orgId: ao.id,
        name: instance.name,
        startDate: instance.startDate,
        isActive: true,
      });
      await waitForLockWaiters(blockerPid, 2);
    } catch (error) {
      waitError = error;
    } finally {
      release();
    }
    const results = await Promise.allSettled([move, edit, holder]);
    expect(waitError).toBeUndefined();
    expect(results.some(settledDeadlock)).toBe(false);
    for (const result of results) {
      expect(result.status).toBe("fulfilled");
    }
  }, 20_000);

  it("updateAO leaves a workout on its venue when it transfers during the move", async () => {
    const { source, destination } = await createRegions();
    const movingAo = await createAoIn(source.id);
    const stayingAo = await createAoIn(source.id);
    const location = await createLocationIn(source.id);
    const series = await createSeries(movingAo.id, location.id);
    const instance = await createInstanceAt({
      aoId: movingAo.id,
      locationId: location.id,
      seriesId: series.id,
      startDate: isoDateDaysFromNow(1),
    });

    let transfer!: () => void;
    const transferred = new Promise<void>((resolve) => {
      transfer = resolve;
    });
    let markLocked!: () => void;
    const locked = new Promise<void>((resolve) => {
      markLocked = resolve;
    });
    let blockerPid = 0;
    const holder = db.transaction(async (tx) => {
      await tx
        .select({ id: schema.eventInstances.id })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.id, instance.id))
        .for("update");
      blockerPid = await backendPid(tx);
      markLocked();
      await transferred;
      await tx
        .update(schema.eventInstances)
        .set({ orgId: stayingAo.id })
        .where(eq(schema.eventInstances.id, instance.id));
    });

    await locked;
    const move = updateAO(ctx, {
      id: movingAo.id,
      parentId: destination.id,
      internal: true,
    });
    try {
      await waitForLockWait(blockerPid);
    } finally {
      transfer();
      await Promise.all([holder, move]);
    }

    expect(await instanceLocationOf(instance.id)).toBe(location.id);
    expect((await locationById(location.id)).isActive).toBe(true);
    expect(await seriesLocationOf(series.id)).not.toBe(location.id);
  }, 20_000);

  it("updateAO leaves a series on its venue when it moves to another AO before the lock", async () => {
    const { source, destination } = await createRegions();
    const movingAo = await createAoIn(source.id);
    const otherAo = await createAoIn(source.id);
    const location = await createLocationIn(source.id);
    const series = await createSeries(movingAo.id, location.id);

    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let markLocked!: () => void;
    const locked = new Promise<void>((resolve) => {
      markLocked = resolve;
    });
    let blockerPid = 0;
    const holder = db.transaction(async (tx) => {
      await tx
        .select({ id: schema.events.id })
        .from(schema.events)
        .where(eq(schema.events.id, series.id))
        .for("update");
      blockerPid = await backendPid(tx);
      markLocked();
      await released;
      await tx
        .update(schema.events)
        .set({ orgId: otherAo.id })
        .where(eq(schema.events.id, series.id));
    });

    await locked;
    const move = updateAO(ctx, {
      id: movingAo.id,
      parentId: destination.id,
      internal: true,
    });
    try {
      await waitForSeriesLock(blockerPid);
    } finally {
      release();
      await Promise.all([holder, move]);
    }

    const [after] = await db
      .select({
        orgId: schema.events.orgId,
        locationId: schema.events.locationId,
      })
      .from(schema.events)
      .where(eq(schema.events.id, series.id));
    expect(after?.orgId).toBe(otherAo.id);
    expect(after?.locationId).toBe(location.id);
    expect((await locationById(location.id)).isActive).toBe(true);
  }, 20_000);

  it("updateAO rejects a new default location that does not exist", async () => {
    const { source } = await createRegions();
    const ao = await createAoIn(source.id);

    await expect(
      updateAO(ctx, { id: ao.id, defaultLocationId: 2_000_000_000 + ao.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await defaultLocationOf(ao.id)).toBeNull();
  });

  const copiesOf = (locationName: string, regionId: number) =>
    db
      .select({ id: schema.locations.id })
      .from(schema.locations)
      .where(
        and(
          eq(schema.locations.orgId, regionId),
          eq(schema.locations.name, locationName),
        ),
      );

  it("updateAO leaves the old default alone when the caller picks a different one", async () => {
    const { source, destination } = await createRegions();
    const ao = await createAoIn(source.id);
    const seriesLocation = await createLocationIn(source.id);
    const defaultOnly = await createLocationIn(source.id);
    await createSeries(ao.id, seriesLocation.id);
    await setDefaultLocation(ao.id, defaultOnly.id);
    const destinationLocation = await createLocationIn(destination.id);

    await updateAO(ctx, {
      id: ao.id,
      parentId: destination.id,
      defaultLocationId: destinationLocation.id,
      internal: true,
    });

    expect(await defaultLocationOf(ao.id)).toBe(destinationLocation.id);
    expect((await locationById(defaultOnly.id)).isActive).toBe(true);
    expect(await copiesOf(defaultOnly.name, destination.id)).toHaveLength(0);
  });

  it("updateAO leaves the old default alone when the caller clears it", async () => {
    const { source, destination } = await createRegions();
    const ao = await createAoIn(source.id);
    const seriesLocation = await createLocationIn(source.id);
    const defaultOnly = await createLocationIn(source.id);
    await createSeries(ao.id, seriesLocation.id);
    await setDefaultLocation(ao.id, defaultOnly.id);

    await updateAO(ctx, {
      id: ao.id,
      parentId: destination.id,
      defaultLocationId: null,
      internal: true,
    });

    expect(await defaultLocationOf(ao.id)).toBeNull();
    expect((await locationById(defaultOnly.id)).isActive).toBe(true);
    expect(await copiesOf(defaultOnly.name, destination.id)).toHaveLength(0);
  });

  it("updateAO leaves a series workout at another venue where it is", async () => {
    const { source, destination } = await createRegions();
    const ao = await createAoIn(source.id);
    const location = await createLocationIn(source.id);
    const otherVenue = await createLocationIn(source.id);
    const series = await createSeries(ao.id, location.id);
    const atSeriesVenue = await createInstanceAt({
      aoId: ao.id,
      locationId: location.id,
      seriesId: series.id,
      startDate: isoDateDaysFromNow(1),
    });
    const atOtherVenue = await createInstanceAt({
      aoId: ao.id,
      locationId: otherVenue.id,
      seriesId: series.id,
      startDate: isoDateDaysFromNow(8),
    });

    await updateAO(ctx, {
      id: ao.id,
      parentId: destination.id,
      internal: true,
    });

    const seriesLocationId = await seriesLocationOf(series.id);
    expect(seriesLocationId).not.toBe(location.id);
    expect(await instanceLocationOf(atSeriesVenue.id)).toBe(seriesLocationId);
    expect(await instanceLocationOf(atOtherVenue.id)).toBe(otherVenue.id);
  });

  it("updateAO moves while a workout edit holds a key share on the series", async () => {
    const { source, destination } = await createRegions();
    const ao = await createAoIn(source.id);
    const location = await createLocationIn(source.id);
    const series = await createSeries(ao.id, location.id);

    let releaseKeyShare!: () => void;
    const keyShareReleased = new Promise<void>((resolve) => {
      releaseKeyShare = resolve;
    });
    let markKeyShareHeld!: () => void;
    const keyShareHeld = new Promise<void>((resolve) => {
      markKeyShareHeld = resolve;
    });
    const keyShare = db.transaction(async (tx) => {
      await tx.execute(sql`
        SELECT ${schema.events.id}
        FROM ${schema.events}
        WHERE ${schema.events.id} = ${series.id}
        FOR KEY SHARE
      `);
      markKeyShareHeld();
      await keyShareReleased;
    });

    await keyShareHeld;
    const move = updateAO(ctx, {
      id: ao.id,
      parentId: destination.id,
      internal: true,
    });
    let outcome: "moved" | "blocked";
    try {
      outcome = await Promise.race([
        move.then(() => "moved" as const),
        new Promise<"blocked">((resolve) => {
          setTimeout(() => resolve("blocked"), 750);
        }),
      ]);
    } finally {
      releaseKeyShare();
      await keyShare;
    }
    await move;
    expect(outcome).toBe("moved");
  });

  it("updateAO moves a workout relinked to another moving series during the move", async () => {
    const { source, destination } = await createRegions();
    const ao = await createAoIn(source.id);
    const location = await createLocationIn(source.id);
    const firstSeries = await createSeries(ao.id, location.id);
    const secondSeries = await createSeries(ao.id, location.id);
    const instance = await createInstanceAt({
      aoId: ao.id,
      locationId: location.id,
      seriesId: firstSeries.id,
      startDate: isoDateDaysFromNow(1),
    });

    let relink!: () => void;
    const relinked = new Promise<void>((resolve) => {
      relink = resolve;
    });
    let markLocked!: () => void;
    const locked = new Promise<void>((resolve) => {
      markLocked = resolve;
    });
    let blockerPid = 0;
    const holder = db.transaction(async (tx) => {
      await tx
        .select({ id: schema.eventInstances.id })
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.id, instance.id))
        .for("update");
      blockerPid = await backendPid(tx);
      markLocked();
      await relinked;
      // The foreign-key check takes KEY SHARE on the second series, which
      // the move has already locked.
      await tx
        .update(schema.eventInstances)
        .set({ seriesId: secondSeries.id })
        .where(eq(schema.eventInstances.id, instance.id));
    });

    await locked;
    const move = updateAO(ctx, {
      id: ao.id,
      parentId: destination.id,
      internal: true,
    });
    let waitError: unknown;
    try {
      await waitForLockWait(blockerPid);
    } catch (error) {
      waitError = error;
    } finally {
      relink();
    }
    const results = await Promise.allSettled([holder, move]);
    expect(waitError).toBeUndefined();
    expect(results.some(settledDeadlock)).toBe(false);
    for (const result of results) {
      expect(result.status).toBe("fulfilled");
    }
    const copyId = await seriesLocationOf(secondSeries.id);
    expect(copyId).not.toBe(location.id);
    expect(await seriesLocationOf(firstSeries.id)).toBe(copyId);
    expect(await instanceLocationOf(instance.id)).toBe(copyId);
  }, 20_000);

  it("updateAO leaves a missing default location alone on a region move", async () => {
    const { source, destination } = await createRegions();
    const ao = await createAoIn(source.id);
    const location = await createLocationIn(source.id);
    await createSeries(ao.id, location.id);
    await setDefaultLocation(ao.id, 2_000_000_000 + ao.id);

    const updated = await updateAO(ctx, {
      id: ao.id,
      parentId: destination.id,
      internal: true,
    });

    expect(updated.parentId).toBe(destination.id);
    expect(await defaultLocationOf(ao.id)).toBe(2_000_000_000 + ao.id);
  });

  it("updateAO rejects adopting an inactive location as a new default", async () => {
    const { source } = await createRegions();
    const ao = await createAoIn(source.id);
    const inactive = await createLocationIn(source.id);
    await db
      .update(schema.locations)
      .set({ isActive: false })
      .where(eq(schema.locations.id, inactive.id));

    const adopt = updateAO(ctx, { id: ao.id, defaultLocationId: inactive.id });
    await expect(adopt).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(adopt).rejects.toThrow(/inactive location/);
    expect(await defaultLocationOf(ao.id)).toBeNull();
  });
});
