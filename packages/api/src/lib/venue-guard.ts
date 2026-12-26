import { ORPCError } from "@orpc/server";

import { eq, schema } from "@acme/db";

import type { Context } from "../shared";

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
 * A row that already sits on a venue switched off earlier can still be edited.
 *
 * @throws ORPCError CONFLICT when the venue is switched off.
 */
export async function guardVenueWrite(
  db: Pick<Context["db"], "select">,
  {
    locationId,
    hostOrgId,
    row,
  }: {
    locationId: number | null | undefined;
    /**
     * The workout's org, unless the caller already locked it. The move locks
     * its AO before its venues; taking the foreign key's lock first keeps that
     * order and avoids a deadlock.
     */
    hostOrgId?: number;
    /** The row being updated; omit it for a new one. */
    row?: {
      table: typeof schema.events | typeof schema.eventInstances;
      id: number;
    };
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

  const selectVenue = () =>
    db
      .select({ isActive: schema.locations.isActive })
      .from(schema.locations)
      .where(eq(schema.locations.id, locationId));
  const [before] = await selectVenue();
  const [locked] = await selectVenue().for("share");
  // A missing venue is reported by the caller's own check or the foreign key.
  if (!locked || locked.isActive) return;

  if (row && !before?.isActive) {
    // Read after the lock: a move that just committed may have re-pointed it.
    const [current] = await db
      .select({ locationId: row.table.locationId })
      .from(row.table)
      .where(eq(row.table.id, row.id));
    if (current?.locationId === locationId) return;
  }
  throw new ORPCError("CONFLICT", {
    message: "This location is no longer active. Choose another location.",
  });
}
