import { ORPCError } from "@orpc/server";

import { and, eq, gt, gte, inArray, isNotNull, schema } from "@acme/db";

import type { Context } from "../shared";

const assertActive = (venues: { isActive: boolean }[]) => {
  if (venues.every(({ isActive }) => isActive)) return;
  throw new ORPCError("CONFLICT", {
    message: "This location is no longer active. Choose another location.",
    // Lets clients tell this from other conflicts.
    data: { reason: "location_inactive" },
  });
};

const today = () => new Date().toISOString().slice(0, 10);

/** Today or later, so the workout shows on the public calendar. */
export const isUpcoming = (startDate: string) => startDate >= today();

/**
 * Refuses to put a workout or series on a venue that is switched off. Call it
 * in the writing transaction, before that locks any series or workout. The
 * venue stays locked until the transaction ends, so an AO region move
 * (moveAOLocsToNewRegion) either sees the new row and keeps the venue active,
 * or finishes first and this write is refused.
 *
 * FOR SHARE, because a KEY SHARE lock does not conflict with the move's NO KEY
 * UPDATE. Writers at the same venue don't block each other.
 *
 * A move already counts a row that stays at its venue. Skip the guard for one
 * and check, once it is locked, that it is still there.
 *
 * @throws ORPCError CONFLICT when the venue is switched off.
 */
export async function guardVenueWrite(
  db: Pick<Context["db"], "select">,
  {
    locationId,
    hostOrgId,
  }: {
    locationId: number | null | undefined;
    /**
     * The workout's org, unless the caller already locked it. The move locks
     * its AO before its venues; taking the foreign key's lock first keeps that
     * order and avoids a deadlock.
     */
    hostOrgId?: number;
  },
): Promise<void> {
  if (locationId == null) return;
  if (hostOrgId != null) {
    await db
      .select({ id: schema.orgs.id })
      .from(schema.orgs)
      .where(eq(schema.orgs.id, hostOrgId))
      .for("key share");
  }

  const venues = await db
    .select({ isActive: schema.locations.isActive })
    .from(schema.locations)
    .where(eq(schema.locations.id, locationId))
    .for("share");
  // A missing venue is reported by the caller's own check or the foreign key.
  assertActive(venues);
}

/**
 * The same guard for a series edit that restores or adds dates, which can each
 * have their own venue. Call it after the edit's last write. It never waits for
 * a venue: a move holding one may be waiting for the workouts locked here.
 *
 * @param after Checks only upcoming workouts later than this date.
 * @throws ORPCError CONFLICT when a venue is switched off, BAD_REQUEST when one
 *   is being changed right now.
 */
export async function guardSeriesVenues(
  db: Pick<Context["db"], "select" | "selectDistinct">,
  seriesId: number,
  after?: string,
): Promise<void> {
  const instance = schema.eventInstances;
  const used = await db
    .selectDistinct({ id: instance.locationId })
    .from(instance)
    .where(
      and(
        eq(instance.seriesId, seriesId),
        eq(instance.isActive, true),
        gte(instance.startDate, today()),
        after ? gt(instance.startDate, after) : undefined,
        isNotNull(instance.locationId),
      ),
    );
  const ids = used.flatMap(({ id }) => id ?? []);
  if (!ids.length) return;
  const venues = await db
    .select({ isActive: schema.locations.isActive })
    .from(schema.locations)
    .where(inArray(schema.locations.id, ids))
    .for("share", { skipLocked: true });
  assertActive(venues);
  if (venues.length !== ids.length) {
    throw new ORPCError("BAD_REQUEST", {
      message: "A workout location is being updated. Retry the series edit.",
    });
  }
}
