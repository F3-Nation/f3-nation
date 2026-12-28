import { ORPCError } from "@orpc/server";

import { and, asc, eq, inArray, schema, sql } from "@acme/db";

import {
  checkHasRoleOnAllOrgs,
  checkHasRoleOnOrg,
} from "../check-has-role-on-org";
import type { Context } from "../shared";
import { assertEventTypeUsable, regionScopeOrgIds } from "./backblast";

/**
 * How long each lock wait may take. A longer one fails the call, so a busy
 * event doesn't keep the AO and the event type locked.
 */
const REASSIGN_LOCK_TIMEOUT = "5s";

async function assertCanEditAll(
  ctx: Context,
  db: Context["db"],
  orgIds: number[],
): Promise<void> {
  const canEditAll = await checkHasRoleOnAllOrgs({
    orgIds,
    session: ctx.session,
    db,
    roleName: "editor",
  });
  if (!canEditAll) {
    throw new ORPCError("UNAUTHORIZED", {
      message:
        "You are not authorized to move every one of these event instances to this AO",
    });
  }
}

/**
 * Moves every listed event instance to the AO and makes `eventTypeId` its only
 * event type, in one transaction. One refused event refuses the whole list.
 */
export async function reassignEventInstances(
  ctx: Context,
  input: { eventInstanceIds: number[]; aoId: number; eventTypeId: number },
): Promise<{ reassignedCount: number }> {
  const ids = [...new Set(input.eventInstanceIds)];

  return ctx.db.transaction(async (tx) => {
    const db = tx as unknown as Context["db"];
    await tx.execute(
      sql.raw(`SET LOCAL lock_timeout = '${REASSIGN_LOCK_TIMEOUT}'`),
    );

    // Deactivating an AO locks it before its events. Taking the locks in the
    // same order keeps the two from deadlocking. Holding them keeps the AO
    // active, the event type usable and the events in their current orgs until
    // the write commits.
    const [ao] = await tx
      .select({ orgType: schema.orgs.orgType, isActive: schema.orgs.isActive })
      .from(schema.orgs)
      .where(eq(schema.orgs.id, input.aoId))
      .for("share");
    if (!ao) throw new ORPCError("NOT_FOUND", { message: "AO not found" });
    const target = await checkHasRoleOnOrg({
      orgId: input.aoId,
      session: ctx.session,
      db: tx,
      roleName: "editor",
    });
    if (!target.success) {
      throw new ORPCError("UNAUTHORIZED", {
        message: "You are not authorized to move event instances to this AO",
      });
    }
    if (ao.orgType !== "ao") {
      throw new ORPCError("BAD_REQUEST", {
        message: "Event instances can only be reassigned to an AO",
      });
    }
    if (!ao.isActive) {
      throw new ORPCError("BAD_REQUEST", { message: "The AO is not active" });
    }

    const assertTypeUsable = async () =>
      assertEventTypeUsable(
        db,
        input.eventTypeId,
        await regionScopeOrgIds(db, input.aoId),
      );
    // Checked before locking, so a type from another region is refused without
    // blocking that region's edits to it, and again once it can't change.
    await assertTypeUsable();
    const [eventType] = await tx
      .select({ ownerId: schema.eventTypes.specificOrgId })
      .from(schema.eventTypes)
      .where(eq(schema.eventTypes.id, input.eventTypeId))
      .for("share");
    // An AO that changes regions takes its event types along. Locking an AO
    // that owns the type keeps the type in the region while the source orgs
    // are checked and the events are written. A region that owns it needs no
    // lock, since the locked AO can't leave it, and locking it would deadlock
    // with an AO move, which updates the region's AO count after locking events.
    if (eventType?.ownerId != null) {
      await tx
        .select({ id: schema.orgs.id })
        .from(schema.orgs)
        .where(
          and(
            eq(schema.orgs.id, eventType.ownerId),
            eq(schema.orgs.orgType, "ao"),
          ),
        )
        .for("share");
    }
    await assertTypeUsable();

    const listed = tx
      .select({ orgId: schema.eventInstances.orgId })
      .from(schema.eventInstances)
      .where(inArray(schema.eventInstances.id, ids))
      .orderBy(asc(schema.eventInstances.id))
      .$dynamic();
    // Checked before locking, so a caller who can't edit these events never
    // blocks writes to them, and again after, in case one moved meanwhile.
    await assertCanEditAll(
      ctx,
      db,
      (await listed).map(({ orgId }) => orgId),
    );
    const instances = await listed.for("no key update");
    if (instances.length !== ids.length) {
      throw new ORPCError("NOT_FOUND", {
        message: `${ids.length - instances.length} of the event instances were not found`,
      });
    }
    // The AO is checked again with them, in one query: regions can move between
    // two queries, so separate checks could pass for a caller who never had
    // access to both at once.
    await assertCanEditAll(ctx, db, [
      input.aoId,
      ...instances.map(({ orgId }) => orgId),
    ]);

    await tx
      .update(schema.eventInstances)
      .set({ orgId: input.aoId })
      .where(inArray(schema.eventInstances.id, ids));
    await tx
      .delete(schema.eventInstancesXEventTypes)
      .where(inArray(schema.eventInstancesXEventTypes.eventInstanceId, ids));
    await tx.insert(schema.eventInstancesXEventTypes).values(
      ids.map((eventInstanceId) => ({
        eventInstanceId,
        eventTypeId: input.eventTypeId,
      })),
    );

    return { reassignedCount: ids.length };
  });
}
