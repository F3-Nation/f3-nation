import { ORPCError } from "@orpc/server";

import { asc, eq, inArray, schema } from "@acme/db";
import { isTruthy } from "@acme/shared/common/functions";

import type { Context } from "../shared";
import type { SeriesSnapshot } from "./cascade-service";
import { logDebug } from "../logger";
import {
  loadSeriesSnapshot,
  syncFutureInstancesAfterSeriesEdit,
} from "./cascade-service";

/**
 * Moves the locations for an org to a new parent org
 *
 * Example 1
 * AO 1 moves from region 1 to region 2,
 * We need to make a copy of the locations for AO 1's Event 1 and Event 2 to the new region
 * We need to move the Events to the new location
 * We need to move each series' current and future dates to its copied location (past dates, and dates with their own location as a series exception, keep theirs)
 * We need to delete the old locations if no events exist on it
 *
 * Example 2
 * Region 1 moves from Area 1 to Area 2
 * We don't need to move any locations because they would point to the region id, which didn't change
 */
export const moveAOLocsToNewRegion = async (
  ctx: Context,
  input: {
    oldRegionId: number;
    newRegionId: number;
    aoId: number;
  },
) => {
  const newLocationIds: number[] = [];
  logDebug("api.move_ao_locs.start", { input });
  const { aoId, oldRegionId, newRegionId } = input;

  const aoEventIds = (
    await ctx.db
      .select({ id: schema.events.id })
      .from(schema.events)
      .where(eq(schema.events.orgId, aoId))
      .orderBy(asc(schema.events.id))
  ).map(({ id }) => id);

  logDebug("api.move_ao_locs.ao_events", { aoEventsCount: aoEventIds.length });

  // Read each series under a row lock and work from these rows, so a
  // concurrent location edit can't land between the read and the move. The
  // snapshots also let each series' current and future dates follow it to
  // its copied location afterwards. Without that the dates keep pointing at
  // the old location, which is deactivated once no series uses it.
  const aoEvents: SeriesSnapshot[] = (
    await Promise.all(
      aoEventIds.map((id) => loadSeriesSnapshot(ctx.db, id, { lock: true })),
    )
  ).filter(isTruthy);

  const aoEventsLocationIds = aoEvents
    .map((e) => e.locationId)
    .filter(isTruthy);

  const aoEventsLocations = aoEventsLocationIds.length
    ? await ctx.db
        .select()
        .from(schema.locations)
        .where(inArray(schema.locations.id, aoEventsLocationIds))
    : [];

  logDebug("api.move_ao_locs.ao_event_locations", {
    aoEventsLocationsCount: aoEventsLocations.length,
  });

  for (const aoEventLocation of aoEventsLocations) {
    if (aoEventLocation.orgId !== oldRegionId) {
      throw new ORPCError("BAD_REQUEST", {
        message: "Locations to move are not in the old region",
      });
    }

    // 1a. duplicate the location in the new org
    const [newLocation] = await ctx.db
      .insert(schema.locations)
      .values({
        ...aoEventLocation,
        orgId: newRegionId,
        id: undefined,
      })
      .returning();

    if (!newLocation) {
      throw new ORPCError("INTERNAL_SERVER_ERROR", {
        message: "Failed to create new location",
      });
    }
    newLocationIds.push(newLocation.id);
    logDebug("api.move_ao_locs.created_location", {
      newLocationId: newLocation.id,
    });
    // 1b. move only the events that were on THIS location to its copy. Using
    // every one of the AO's events re-pointed them all on each iteration, so an
    // AO with events at two locations ended with every event piled onto the
    // last copied location and the earlier copies orphaned-but-active. (#14)
    const eventIdsOnThisLocation = aoEvents
      .filter((e) => e.locationId === aoEventLocation.id)
      .map((e) => e.id);
    const updatedEvents = await ctx.db
      .update(schema.events)
      .set({ locationId: newLocation.id })
      .where(inArray(schema.events.id, eventIdsOnThisLocation))
      .returning();

    logDebug("api.move_ao_locs.moved_events", {
      movedEventsCount: updatedEvents.length,
    });

    const remainingLocationEvents = await ctx.db
      .select()
      .from(schema.events)
      .where(eq(schema.events.locationId, aoEventLocation.id));

    logDebug("api.move_ao_locs.remaining_events", {
      remainingLocationEventsCount: remainingLocationEvents.length,
    });

    if (!remainingLocationEvents.length) {
      // 1c. Delete the old location if it has no other events
      await ctx.db
        .update(schema.locations)
        .set({ isActive: false })
        .where(eq(schema.locations.id, aoEventLocation.id));

      logDebug("api.move_ao_locs.deleted_location", {
        oldLocationId: aoEventLocation.id,
      });
    }
  }

  for (const snapshot of aoEvents) {
    await syncFutureInstancesAfterSeriesEdit(ctx.db, snapshot);
  }

  return { newLocationIds };
};
