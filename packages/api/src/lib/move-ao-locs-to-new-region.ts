import { ORPCError } from "@orpc/server";

import { eq, inArray, schema } from "@acme/db";
import { isTruthy } from "@acme/shared/common/functions";

import { logDebug } from "../logger";
import type { Context } from "../shared";

/**
 * Moves the locations for an org to a new parent org
 *
 * Example 1
 * AO 1 moves from region 1 to region 2,
 * We need to make a copy of the locations for AO 1's Event 1 and Event 2 to the new region
 * We need to move the Events to the new location
 * We need to delete the old locations if no events exist on it
 * We need to point AO 1's default location at its copy (copying it too if no event uses it)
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
  // Old location id -> its copy in the new region.
  const copiedLocationIds = new Map<number, number>();
  logDebug("api.move_ao_locs.start", { input });
  const { aoId, oldRegionId, newRegionId } = input;

  const aoEvents = await ctx.db
    .select()
    .from(schema.events)
    .where(eq(schema.events.orgId, aoId));

  logDebug("api.move_ao_locs.ao_events", { aoEventsCount: aoEvents.length });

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
    copiedLocationIds.set(aoEventLocation.id, newLocation.id);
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

  await moveAODefaultLocation(ctx, {
    aoId,
    oldRegionId,
    newRegionId,
    copiedLocationIds,
    newLocationIds,
  });

  return { newLocationIds, copiedLocationIds };
};

/**
 * Points the AO's default location at its copy in the new region, the way
 * handleMoveAOToNewLocation / handleMoveAOToDifferentLocation keep it in sync
 * with the events. Without this the default keeps pointing at the old
 * region's location, which the loop above deactivates once no event uses it,
 * and the Slackbot and Admin forms pre-fill that switched-off location. (#1920)
 *
 * A default no event uses wasn't copied above; copy it here so the AO keeps its
 * address on the Map. Its original stays active: another AO may use it as its
 * own default. A default that isn't in the old region (e.g. a location owned by
 * the AO itself) is left alone.
 */
const moveAODefaultLocation = async (
  ctx: Context,
  input: {
    aoId: number;
    oldRegionId: number;
    newRegionId: number;
    copiedLocationIds: Map<number, number>;
    newLocationIds: number[];
  },
) => {
  const { aoId, oldRegionId, newRegionId, copiedLocationIds, newLocationIds } =
    input;

  const [ao] = await ctx.db
    .select({ defaultLocationId: schema.orgs.defaultLocationId })
    .from(schema.orgs)
    .where(eq(schema.orgs.id, aoId));
  const oldDefaultLocationId = ao?.defaultLocationId;
  if (oldDefaultLocationId == null) return;

  let newDefaultLocationId = copiedLocationIds.get(oldDefaultLocationId);

  if (newDefaultLocationId === undefined) {
    const [defaultLocation] = await ctx.db
      .select()
      .from(schema.locations)
      .where(eq(schema.locations.id, oldDefaultLocationId));

    if (defaultLocation?.orgId !== oldRegionId) {
      logDebug("api.move_ao_locs.default_location_skipped", {
        aoId,
        defaultLocationId: oldDefaultLocationId,
      });
      return;
    }

    const [newLocation] = await ctx.db
      .insert(schema.locations)
      .values({ ...defaultLocation, orgId: newRegionId, id: undefined })
      .returning();

    if (!newLocation) {
      throw new ORPCError("INTERNAL_SERVER_ERROR", {
        message: "Failed to create new location",
      });
    }
    newLocationIds.push(newLocation.id);
    copiedLocationIds.set(oldDefaultLocationId, newLocation.id);
    newDefaultLocationId = newLocation.id;
  }

  await ctx.db
    .update(schema.orgs)
    .set({ defaultLocationId: newDefaultLocationId })
    .where(eq(schema.orgs.id, aoId));

  logDebug("api.move_ao_locs.default_location_moved", {
    aoId,
    oldDefaultLocationId,
    newDefaultLocationId,
  });
};
