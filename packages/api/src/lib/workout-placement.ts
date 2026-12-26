import { ORPCError } from "@orpc/server";
import { and, asc, eq, gte, inArray, isNull, ne, or, schema } from "@acme/db";
import type { AppDb } from "@acme/db/client";
import { checkHasRoleOnOrg } from "../check-has-role-on-org";
import { orgAndAncestorsAreActive } from "../org-activity";
import type { Context } from "../shared";

type Tx = Parameters<Parameters<AppDb["transaction"]>[0]>[0];

// Lock schedules in ID order before the workout, matching generation.
export async function lockSchedules(tx: Tx, seriesIds: number[]) {
  await tx
    .select({ id: schema.events.id })
    .from(schema.events)
    .where(inArray(schema.events.id, seriesIds))
    .orderBy(asc(schema.events.id))
    .for("no key update");
}

export function originalSlot(
  current: { slot: string | null; startDate: string },
  date: string,
) {
  const original = current.slot ?? current.startDate;
  return date === original ? null : original;
}

export async function canRestoreWorkout(
  tx: Tx,
  target: number,
  hostId: number,
  date: string,
) {
  const [eligible] = await tx
    .select({ id: schema.events.id })
    .from(schema.events)
    .innerJoin(schema.orgs, eq(schema.orgs.id, hostId))
    .where(
      and(
        eq(schema.events.id, target),
        eq(schema.events.isActive, true),
        orgAndAncestorsAreActive(schema.events.orgId),
        orgAndAncestorsAreActive(schema.orgs.id),
        or(isNull(schema.events.endDate), gte(schema.events.endDate, date)),
      ),
    );
  return !!eligible;
}

export async function checkWorkoutDate(
  tx: Tx,
  session: Context["session"],
  target: number,
  input: { id?: number; startDate: string },
) {
  const instance = schema.eventInstances;
  const [occupied] = await tx
    .select({
      id: instance.id,
      orgId: instance.orgId,
      active: instance.isActive,
      slot: instance.seriesSlotDate,
      hiddenBySeries: instance.deactivatedBySeriesEnd,
    })
    .from(instance)
    .where(
      and(
        eq(instance.seriesId, target),
        input.id ? ne(instance.id, input.id) : undefined,
        or(
          eq(instance.startDate, input.startDate),
          eq(instance.seriesSlotDate, input.startDate),
        ),
      ),
    )
    .limit(1);
  if (occupied) {
    if (occupied.slot === input.startDate)
      throw new ORPCError("CONFLICT", {
        message:
          "A moved workout reserves this date. Edit that workout or choose another date.",
      });
    if (occupied.active)
      throw new ORPCError("CONFLICT", {
        message:
          "This series already has a workout for that date. Choose another date.",
      });

    // The reserved workout may belong to a different AO from the one being edited.
    if (
      !occupied.hiddenBySeries &&
      (await canRestoreWorkout(tx, target, occupied.orgId, input.startDate)) &&
      (
        await checkHasRoleOnOrg({
          db: tx,
          session,
          orgId: occupied.orgId,
          roleName: "editor",
        })
      ).success
    ) {
      throw new ORPCError("CONFLICT", {
        message:
          "An inactive workout already exists for this date. Reactivate it or choose another date.",
        data: { inactiveWorkoutId: occupied.id },
      });
    }
    throw new ORPCError("CONFLICT", {
      message:
        "An inactive workout reserves this date. Check the series and host AO or choose another date.",
    });
  }
}
