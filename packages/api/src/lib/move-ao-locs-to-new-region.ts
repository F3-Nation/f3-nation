import { ORPCError } from "@orpc/server";

import { and, asc, eq, inArray, schema, sql } from "@acme/db";
import { isTruthy } from "@acme/shared/common/functions";

import { checkHasRoleOnOrg } from "../check-has-role-on-org";
import { logDebug, logWarn } from "../logger";
import type { Context } from "../shared";

/**
 * Moves the locations for an org to a new parent org
 *
 * Example 1
 * AO 1 moves from region 1 to region 2,
 * We need to make a copy of the locations for AO 1's Event 1 and Event 2 to the new region
 * We need to move the Events, and their upcoming workouts, to the new location
 * Each series' current and future dates move once with that copy: today counts, past dates stay, and a date with its own location (including a series exception) keeps it
 * We need to delete the old locations if no events exist on it
 * We need to point AO 1's default location at its copy (copying it too if none of AO 1's events use it)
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
    alsoLockLocationIds?: number[];
    /**
     * False when the caller writes a different default location, or clears
     * it, after the move. The move then leaves the old default alone instead
     * of copying it. Defaults to true: an omitted or echoed default follows
     * the AO.
     */
    keepDefaultLocation?: boolean;
    /**
     * Set by a caller that already authorized the move. A missing session is
     * refused without this; it does not replace a session's role check.
     */
    internal?: boolean;
  },
) => {
  const newLocationIds: number[] = [];
  // Old location id -> its copy in the new region.
  const copiedLocationIds = new Map<number, number>();
  logDebug("api.move_ao_locs.start", { input });
  const {
    aoId,
    oldRegionId,
    newRegionId,
    alsoLockLocationIds = [],
    keepDefaultLocation = true,
    internal = false,
  } = input;

  const aoEvents = await ctx.db
    .select()
    .from(schema.events)
    .where(eq(schema.events.orgId, aoId));

  logDebug("api.move_ao_locs.ao_events", { aoEventsCount: aoEvents.length });

  const aoEventsLocationIds = aoEvents
    .map((e) => e.locationId)
    .filter(isTruthy);

  const [aoForLock] = await ctx.db
    .select({ defaultLocationId: schema.orgs.defaultLocationId })
    .from(schema.orgs)
    .where(eq(schema.orgs.id, aoId));
  // Lock every location this move might switch off, lowest id first, before
  // checking what still uses it. NO KEY UPDATE on the venue avoids the KEY
  // SHARE deadlock: FOR UPDATE would wait on a workout's foreign-key check
  // while that workout waits on a row this move updates. A workout or series
  // written onto the venue while the move runs can leave the venue inactive.
  // Its upcoming workouts then drop off the public calendar, which filters
  // out inactive venues (publicInstanceFilter in router/event-instance.ts).
  // Reactivating the venue recovers them. The full fix is a guard on the
  // writers that put a workout or series onto a venue.
  const locationIdsToLock = [
    ...new Set([
      ...aoEventsLocationIds,
      ...alsoLockLocationIds,
      ...(aoForLock?.defaultLocationId != null
        ? [aoForLock.defaultLocationId]
        : []),
    ]),
  ].sort((a, b) => a - b);
  for (const locationId of locationIdsToLock) {
    await ctx.db
      .select({ id: schema.locations.id })
      .from(schema.locations)
      .where(eq(schema.locations.id, locationId))
      .for("no key update");
  }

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
    // Re-point upcoming workouts in the same step as the series. Leaving them
    // on the old venue makes isLocationReferenced count the moving AO's own
    // future dates, so the venue stays active and the next workouts stay there.
    const updatedEvents = await moveSeriesToCopiedLocation({
      ctx,
      aoId,
      eventIds: eventIdsOnThisLocation,
      fromLocationId: aoEventLocation.id,
      toLocationId: newLocation.id,
    });

    logDebug("api.move_ao_locs.moved_events", {
      movedEventsCount: updatedEvents.length,
    });

    const stillReferenced = await isLocationReferenced(
      ctx,
      aoEventLocation.id,
      aoId,
    );

    logDebug("api.move_ao_locs.remaining_references", {
      oldLocationId: aoEventLocation.id,
      stillReferenced,
    });

    if (!stillReferenced) {
      // Switch the old location off when no event, upcoming workout, or other
      // org default still uses it.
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
    keepDefaultLocation,
    internal,
  });

  return { newLocationIds, copiedLocationIds };
};

/**
 * Whether anything besides the moving AO still uses a location: an event, an
 * upcoming workout (including a one-off or a single date moved onto this
 * venue), or another org's default location. The moving AO's own default is
 * excluded because the move re-points it at the copy. Past workouts do not
 * count: switching the venue off must not hide a workout that is still ahead.
 */
const isLocationReferenced = async (
  ctx: Context,
  locationId: number,
  movingAoId: number,
) => {
  // This scan only sees committed rows. NO KEY UPDATE on the venue avoids
  // the KEY SHARE deadlock. A workout or series written onto the venue while
  // the move runs can leave the venue inactive. Its upcoming workouts then
  // drop off the public calendar, which filters out inactive venues
  // (publicInstanceFilter in router/event-instance.ts). Reactivating the
  // venue recovers them. The full fix is a guard on the writers that put a
  // workout or series onto a venue.
  const [event] = await ctx.db
    .select({ id: schema.events.id })
    .from(schema.events)
    .where(eq(schema.events.locationId, locationId))
    .limit(1);
  if (event) return true;

  const [upcomingInstance] = await ctx.db
    .select({ id: schema.eventInstances.id })
    .from(schema.eventInstances)
    .where(
      and(
        eq(schema.eventInstances.locationId, locationId),
        eq(schema.eventInstances.isActive, true),
        sql`${schema.eventInstances.startDate} >= CURRENT_DATE`,
      ),
    )
    .limit(1);
  if (upcomingInstance) return true;

  // At most the moving AO plus one other org decides the answer.
  const orgsUsingAsDefault = await ctx.db
    .select({ id: schema.orgs.id })
    .from(schema.orgs)
    .where(eq(schema.orgs.defaultLocationId, locationId))
    .limit(2);
  return orgsUsingAsDefault.some(({ id }) => id !== movingAoId);
};

/**
 * True when this caller may switch off a location owned by `orgId`.
 * A caller with no session is refused unless `internal` is set, which marks
 * a handler that already authorized the move. An HTTP caller must be an
 * editor of the location's region; editor on the AO alone is not enough,
 * because the venue belongs to the region.
 */
const callerMayEditLocation = async ({
  ctx,
  orgId,
  internal = false,
}: {
  ctx: Context;
  orgId: number;
  internal?: boolean;
}) => {
  if (!ctx.session) return internal;
  const result = await checkHasRoleOnOrg({
    orgId,
    session: ctx.session,
    db: ctx.db,
    roleName: "editor",
  });
  return result.success;
};

/**
 * Rejects adopting a location that does not exist (NOT_FOUND) or is already
 * switched off (BAD_REQUEST). The default column has no foreign key, so this
 * is the only existence check. Holds the location row lock until the
 * surrounding transaction ends, which is the same lock the move takes before
 * it switches a location off. NO KEY UPDATE matches that
 * lock and leaves a workout's foreign-key check free to proceed.
 */
export const assertDefaultLocationIsActive = async ({
  ctx,
  locationId,
}: {
  ctx: Context;
  locationId: number;
}) => {
  const [location] = await ctx.db
    .select({ isActive: schema.locations.isActive })
    .from(schema.locations)
    .where(eq(schema.locations.id, locationId))
    .for("no key update");
  if (!location) {
    throw new ORPCError("NOT_FOUND", {
      message: "Default location not found",
    });
  }
  if (!location.isActive) {
    throw new ORPCError("BAD_REQUEST", {
      message: "Cannot use an inactive location as a default location",
    });
  }
};

/**
 * Points the AO's default location at its copy in the new region, the way
 * handleMoveAOToNewLocation / handleMoveAOToDifferentLocation keep it in sync
 * with the events. Without this the default keeps pointing at the old
 * region's location, which the loop above deactivates once nothing else uses
 * it, and the Slackbot and Admin forms pre-fill that switched-off location.
 *
 * A default none of the AO's events use wasn't copied above; copy it here so those forms
 * keep pre-filling the AO's place. The original stays active when an event,
 * an upcoming workout, or another org's default still uses it, and when the
 * caller cannot edit the location's region. Copying into the destination does
 * not change the source venue; switching it off does. A default that isn't in
 * the old region (for example a location owned by the AO itself), or is
 * already inactive, is left alone. A missing row is logged and left alone,
 * because the default column has no foreign key. When the caller replaces or
 * clears the default (keepDefaultLocation false), the old default is left
 * alone too, and the caller's own value is written after the move.
 */
const moveAODefaultLocation = async (
  ctx: Context,
  input: {
    aoId: number;
    oldRegionId: number;
    newRegionId: number;
    copiedLocationIds: Map<number, number>;
    newLocationIds: number[];
    keepDefaultLocation: boolean;
    internal: boolean;
  },
) => {
  const {
    aoId,
    oldRegionId,
    newRegionId,
    copiedLocationIds,
    newLocationIds,
    keepDefaultLocation,
    internal,
  } = input;
  if (!keepDefaultLocation) return;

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
      .where(eq(schema.locations.id, oldDefaultLocationId))
      .for("no key update");

    if (!defaultLocation) {
      logWarn("api.move_ao_locs.default_location_missing", {
        aoId,
        defaultLocationId: oldDefaultLocationId,
      });
      return;
    }
    if (defaultLocation.orgId !== oldRegionId || !defaultLocation.isActive) {
      logDebug("api.move_ao_locs.default_location_skipped", {
        aoId,
        defaultLocationId: oldDefaultLocationId,
        isActive: defaultLocation.isActive,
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

    const mayEditLocation = await callerMayEditLocation({
      ctx,
      orgId: defaultLocation.orgId,
      internal,
    });
    if (
      mayEditLocation &&
      !(await isLocationReferenced(ctx, oldDefaultLocationId, aoId))
    ) {
      await ctx.db
        .update(schema.locations)
        .set({ isActive: false })
        .where(eq(schema.locations.id, oldDefaultLocationId));
      logDebug("api.move_ao_locs.deleted_location", {
        oldLocationId: oldDefaultLocationId,
      });
    } else if (!mayEditLocation) {
      logDebug("api.move_ao_locs.default_location_kept_active", {
        aoId,
        defaultLocationId: oldDefaultLocationId,
      });
    }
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

/**
 * Points the moving AO's series at a venue's copy, and moves the AO's
 * upcoming workouts of those series that are still at the old venue. This is
 * the only date move: a second sync would pull a drifted date back and would
 * rewrite another AO's workout on the same series. Today counts. Past dates
 * stay. A workout at another venue keeps it, with or without a series
 * exception: the copy is the same place, not a new choice. Locks the series
 * in id order with NO KEY UPDATE, then the upcoming dates, then writes them.
 * A workout write's foreign-key KEY SHARE check on the series does not wait
 * for NO KEY UPDATE. The workout update rechecks series, AO, venue and date
 * on each row it waits for, so a workout relinked, transferred or moved while
 * the move runs is judged on its committed values. Call inside the move's
 * transaction.
 */
const moveSeriesToCopiedLocation = async ({
  ctx,
  aoId,
  eventIds,
  fromLocationId,
  toLocationId,
}: {
  ctx: Context;
  aoId: number;
  eventIds: number[];
  fromLocationId: number;
  toLocationId: number;
}) => {
  if (eventIds.length === 0) return [];
  await ctx.db
    .select({ id: schema.events.id })
    .from(schema.events)
    .where(inArray(schema.events.id, eventIds))
    .orderBy(asc(schema.events.id))
    .for("no key update");
  // Recheck AO and venue. A series that moved to another AO, or onto another
  // venue, before this lock commits keeps that change. Matching by id alone
  // would point it at this copy.
  const updatedEvents = await ctx.db
    .update(schema.events)
    .set({ locationId: toLocationId })
    .where(
      and(
        inArray(schema.events.id, eventIds),
        eq(schema.events.orgId, aoId),
        eq(schema.events.locationId, fromLocationId),
      ),
    )
    .returning();
  // CURRENT_DATE matches isLocationReferenced, so every upcoming workout
  // that would keep the old venue referenced moves with its series. Lock
  // those dates in id order before the write. Venues were locked first, then
  // the series above.
  const upcomingOfMovingAo = and(
    inArray(schema.eventInstances.seriesId, eventIds),
    eq(schema.eventInstances.orgId, aoId),
    eq(schema.eventInstances.locationId, fromLocationId),
    sql`${schema.eventInstances.startDate} >= CURRENT_DATE`,
  );
  await ctx.db
    .select({ id: schema.eventInstances.id })
    .from(schema.eventInstances)
    .where(upcomingOfMovingAo)
    .orderBy(asc(schema.eventInstances.id))
    .for("no key update");
  await ctx.db
    .update(schema.eventInstances)
    .set({ locationId: toLocationId })
    .where(upcomingOfMovingAo);
  return updatedEvents;
};
