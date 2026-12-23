import { ORPCError } from "@orpc/server";

import { and, eq, inArray, schema } from "@acme/db";

import { isOrgInDelegationScope } from "../acting-user";
import { checkHasRoleOnOrg } from "../check-has-role-on-org";
import type { Context } from "../shared";

async function getEventInstanceOrgId(
  db: Context["db"],
  eventInstanceId: number,
): Promise<number | null> {
  const [eventInstance] = await db
    .select({ orgId: schema.eventInstances.orgId })
    .from(schema.eventInstances)
    .where(eq(schema.eventInstances.id, eventInstanceId));

  return eventInstance?.orgId ?? null;
}

async function requireEventInstanceOrgId(
  db: Context["db"],
  eventInstanceId: number,
): Promise<number> {
  const orgId = await getEventInstanceOrgId(db, eventInstanceId);

  if (orgId == null) {
    throw new ORPCError("NOT_FOUND", {
      message: "Event instance not found",
    });
  }

  return orgId;
}

export async function assertEditorOnEventOrg({
  ctx,
  eventInstanceId,
  message = "You are not authorized to perform this action",
}: {
  ctx: Context;
  eventInstanceId: number;
  message?: string;
}): Promise<{ orgId: number }> {
  const orgId = await requireEventInstanceOrgId(ctx.db, eventInstanceId);

  const { success } = await checkHasRoleOnOrg({
    session: ctx.session,
    orgId,
    db: ctx.db,
    roleName: "editor",
  });

  if (!success) {
    throw new ORPCError("UNAUTHORIZED", { message });
  }

  return { orgId };
}

export async function assertSelfOrEditorOnEventOrg({
  ctx,
  eventInstanceId,
  targetUserId,
  message = "You are not authorized to perform this action",
}: {
  ctx: Context;
  eventInstanceId: number;
  targetUserId: number;
  message?: string;
}): Promise<{ orgId: number }> {
  const orgId = await requireEventInstanceOrgId(ctx.db, eventInstanceId);

  if (Number(ctx.session?.id) === targetUserId) {
    // An API key is not a person, so it never acts as "self". A delegated
    // call is the acting user, but only on an event inside its scope.
    if (!ctx.session?.apiKey) return { orgId };
    if (ctx.session.delegation && (await isOrgInDelegationScope(ctx, orgId))) {
      return { orgId };
    }
  }

  const { success } = await checkHasRoleOnOrg({
    session: ctx.session,
    orgId,
    db: ctx.db,
    roleName: "editor",
  });

  if (!success) {
    throw new ORPCError("UNAUTHORIZED", { message });
  }

  return { orgId };
}

// Lock the caller's existing leadership before writing: a new Co-Q cannot
// authorize itself. Only editors may replace a different Q, so return the
// leader's row id for the target check when authority comes from attendance.
export async function assertCanAssignCoQ(
  db: Pick<Context["db"], "select" | "execute">,
  session: Context["session"],
  {
    eventInstanceId,
    isPlanned,
    userId,
  }: { eventInstanceId: number; isPlanned: boolean; userId: number },
) {
  const [event] = await db
    .select({
      orgId: schema.eventInstances.orgId,
      isActive: schema.eventInstances.isActive,
    })
    .from(schema.eventInstances)
    .where(eq(schema.eventInstances.id, eventInstanceId))
    .for("no key update");
  if (!event)
    throw new ORPCError("NOT_FOUND", { message: "Event instance not found" });
  const { orgId } = event;
  const { success } = await checkHasRoleOnOrg({
    session,
    orgId,
    db,
    roleName: "editor",
  });
  let leaderAttendanceId: number | undefined;

  if (
    !success &&
    session &&
    (!session.apiKey || (await isOrgInDelegationScope({ session, db }, orgId)))
  ) {
    const [leader] = await db
      .select({ id: schema.attendance.id })
      .from(schema.attendance)
      .where(
        and(
          eq(schema.attendance.eventInstanceId, eventInstanceId),
          eq(schema.attendance.isPlanned, isPlanned),
          eq(schema.attendance.userId, Number(session.id)),
          inArray(schema.attendance.attendanceType, ["q", "co_q"]),
        ),
      )
      .for("no key update");
    leaderAttendanceId = leader?.id;
  }
  if (!success && leaderAttendanceId === undefined)
    throw new ORPCError("UNAUTHORIZED", {
      message: "You are not authorized to assign a Co-Q",
    });

  // Do not reveal event activity to callers without assignment rights.
  if (!event.isActive) {
    throw new ORPCError("NOT_FOUND", { message: "Event instance not found" });
  }

  const [target] = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(and(eq(schema.users.id, userId), eq(schema.users.status, "active")))
    .for("share");
  if (!target)
    throw new ORPCError("NOT_FOUND", {
      message: "The Co-Q is missing or inactive",
    });
  return leaderAttendanceId;
}
