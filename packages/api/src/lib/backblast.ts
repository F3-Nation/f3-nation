import { ORPCError } from "@orpc/server";

import { and, eq, inArray, schema, sql } from "@acme/db";
import type { AttendanceType } from "@acme/shared/app/enums";

import { checkHasRoleOnOrg } from "../check-has-role-on-org";
import { logIfOrgTreeExceedsMaxDepth } from "../org-tree";
import {
  checkWorkoutDate,
  lockSchedules,
  originalSlot,
} from "./workout-placement";
import { logError } from "../logger";
import { requireEditorOnRescope } from "../require-editor-on-rescope";
import type { Context } from "../shared";
import { getPgError, isForeignKeyViolationError } from "./user";
import { guardVenueWrite, isUpcoming } from "./venue-guard";
import { captureWeather } from "./weather/capture";
import { airTemperatureF, gloomMiseryIndex } from "./weather/gmi";

/**
 * `meta` keys the API sets itself on a backblast save: the one-time weather
 * reading and the Gloom Misery Index worked out from it. Values a caller sends
 * under these names are dropped.
 */
const META_WEATHER = "weather";
const META_GLOOM_MISERY_INDEX = "gloom_misery_index";

/** A stored reading counts as final, so it is never looked up again. */
const FINAL_WEATHER_STATUSES = ["captured", "unavailable"];

interface SaveBackblastInput {
  eventInstanceId?: number;
  orgId?: number;
  expectedOrgId?: number;
  startDate: string;
  name: string;
  locationId?: number | null;
  eventTypeId?: number;
  backblast: string;
  backblastRich: Record<string, unknown>[];
  backblastTs: number | null;
  paxCount: number | null;
  fngCount: number | null;
  meta: Record<string, unknown>;
  formMetaKeys?: string[];
  qUserId: number;
  coQUserIds: number[];
  paxUserIds: number[];
}

type Meta = Record<string, unknown>;

const isRecord = (value: unknown): value is Meta =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasFinalWeather = (meta: unknown): boolean => {
  const weather = isRecord(meta) ? meta[META_WEATHER] : undefined;
  return (
    isRecord(weather) &&
    FINAL_WEATHER_STATUSES.includes(weather.status as string)
  );
};

/**
 * The orgs whose locations and event types an event under `orgId` may use.
 * An AO's event may use its own, its region's and the region's other AOs';
 * a region's own event may use its own and its AOs'. Any other org uses only
 * its own.
 */
export async function regionScopeOrgIds(
  db: Context["db"],
  orgId: number,
): Promise<number[]> {
  const [org] = await db
    .select({ parentId: schema.orgs.parentId, orgType: schema.orgs.orgType })
    .from(schema.orgs)
    .where(eq(schema.orgs.id, orgId));
  let regionId: number | null = null;
  if (org?.orgType === "ao") regionId = org.parentId;
  else if (org?.orgType === "region") regionId = orgId;
  if (regionId == null) return [orgId];
  const aos = await db
    .select({ id: schema.orgs.id })
    .from(schema.orgs)
    .where(
      and(eq(schema.orgs.parentId, regionId), eq(schema.orgs.orgType, "ao")),
    );
  return [...new Set([orgId, regionId, ...aos.map(({ id }) => id)])];
}

async function assertLocationUsable(
  db: Context["db"],
  locationId: number,
  scope: number[],
): Promise<{ latitude: number | null; longitude: number | null }> {
  const [location] = await db
    .select({
      orgId: schema.locations.orgId,
      isActive: schema.locations.isActive,
      latitude: schema.locations.latitude,
      longitude: schema.locations.longitude,
    })
    .from(schema.locations)
    .where(eq(schema.locations.id, locationId));
  if (!location) {
    throw new ORPCError("NOT_FOUND", { message: "Location not found" });
  }
  if (!location.isActive) {
    throw new ORPCError("BAD_REQUEST", { message: "Location is not active" });
  }
  if (!scope.includes(location.orgId)) {
    throw new ORPCError("BAD_REQUEST", {
      message: "Location must belong to the event's region",
    });
  }
  return location;
}

export async function assertEventTypeUsable(
  db: Context["db"],
  eventTypeId: number,
  scope: number[],
): Promise<void> {
  const [eventType] = await db
    .select({
      isActive: schema.eventTypes.isActive,
      specificOrgId: schema.eventTypes.specificOrgId,
    })
    .from(schema.eventTypes)
    .where(eq(schema.eventTypes.id, eventTypeId));
  if (!eventType) {
    throw new ORPCError("NOT_FOUND", { message: "Event type not found" });
  }
  if (!eventType.isActive) {
    throw new ORPCError("BAD_REQUEST", { message: "Event type is not active" });
  }
  if (
    eventType.specificOrgId != null &&
    !scope.includes(eventType.specificOrgId)
  ) {
    throw new ORPCError("BAD_REQUEST", {
      message: "Event type must be nation-wide or belong to the event's region",
    });
  }
}

/**
 * One attendance type per attendee, by precedence: the Q, then the Co-Qs,
 * then everyone else. Someone listed twice keeps the higher type.
 */
function backblastAttendance(
  input: Pick<SaveBackblastInput, "qUserId" | "coQUserIds" | "paxUserIds">,
): Map<number, AttendanceType> {
  const types = new Map<number, AttendanceType>();
  const add = (userId: number, type: AttendanceType) => {
    if (!types.has(userId)) types.set(userId, type);
  };
  add(input.qUserId, "q");
  input.coQUserIds.forEach((id) => add(id, "co_q"));
  input.paxUserIds.forEach((id) => add(id, "pax"));
  return types;
}

async function assertActiveUsers(
  db: Context["db"],
  userIds: number[],
): Promise<void> {
  const active = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(
      and(inArray(schema.users.id, userIds), eq(schema.users.status, "active")),
    );
  const activeIds = new Set(active.map(({ id }) => id));
  const refused = userIds.filter((id) => !activeIds.has(id));
  if (refused.length > 0) {
    throw new ORPCError("BAD_REQUEST", {
      message: `Every attendee must be an active user; refused user ids: ${refused.join(", ")}`,
    });
  }
}

/**
 * Saves a backblast in one transaction: the event instance's fields, its
 * event type, and its actual attendance, replaced as a whole. With no
 * `eventInstanceId` it first creates the event instance, the Q's planned
 * attendance and the event type link. The stored weather reading is kept and
 * the Gloom Misery Index is worked out from it and `paxCount`.
 */
export async function saveBackblast(
  ctx: Context,
  input: SaveBackblastInput,
): Promise<{ eventInstanceId: number; meta: Meta }> {
  let existing: {
    orgId: number;
    locationId: number | null;
    seriesId: number | null;
    startDate: string;
  } | null = null;
  let linkedEventTypeIds: number[] = [];
  if (input.eventInstanceId != null) {
    const [row] = await ctx.db
      .select({
        orgId: schema.eventInstances.orgId,
        locationId: schema.eventInstances.locationId,
        seriesId: schema.eventInstances.seriesId,
        startDate: schema.eventInstances.startDate,
        isActive: schema.eventInstances.isActive,
      })
      .from(schema.eventInstances)
      .where(eq(schema.eventInstances.id, input.eventInstanceId));
    if (!row?.isActive) {
      throw new ORPCError("NOT_FOUND", {
        message: "Event instance not found",
      });
    }
    existing = row;
    linkedEventTypeIds = (
      await ctx.db
        .select({ id: schema.eventInstancesXEventTypes.eventTypeId })
        .from(schema.eventInstancesXEventTypes)
        .where(
          eq(
            schema.eventInstancesXEventTypes.eventInstanceId,
            input.eventInstanceId,
          ),
        )
    ).map(({ id }) => id);
  } else if (input.eventTypeId == null) {
    throw new ORPCError("BAD_REQUEST", {
      message: "An event type is required to create an event instance",
    });
  }

  const orgId = input.orgId ?? existing?.orgId;
  if (orgId == null) {
    throw new ORPCError("BAD_REQUEST", {
      message: "An org is required to create an event instance",
    });
  }

  await requireEditorOnRescope({
    ctx,
    currentOrgId: existing?.orgId,
    targetOrgId: orgId,
    entity: "event instance",
  });

  if (
    existing &&
    input.expectedOrgId != null &&
    existing.orgId !== input.expectedOrgId
  ) {
    throw new ORPCError("CONFLICT", {
      message:
        "The workout moved to another org. Reload it before submitting the backblast.",
    });
  }

  // An event already under an org that has since been closed can still get
  // its backblast; only a new placement must be active.
  if (existing?.orgId !== orgId) {
    const [org] = await ctx.db
      .select({ isActive: schema.orgs.isActive })
      .from(schema.orgs)
      .where(eq(schema.orgs.id, orgId));
    if (!org?.isActive) {
      throw new ORPCError("BAD_REQUEST", {
        message: "The event's org must be active",
      });
    }
  }

  // Only references the save adds are checked, so a location or event type
  // closed after the event was scheduled doesn't block its backblast. A save
  // that moves the event to another org checks every reference the event will
  // have, including the ones it keeps.
  const moving = existing?.orgId !== orgId;
  const formKeys = existing ? input.formMetaKeys : undefined;
  const updateLocation = !formKeys && "locationId" in input;
  const locationAfter = updateLocation
    ? input.locationId
    : existing?.locationId;
  const locationToCheck =
    locationAfter != null && (moving || existing?.locationId !== locationAfter)
      ? locationAfter
      : null;
  const eventTypesToCheck =
    input.eventTypeId != null
      ? moving || !linkedEventTypeIds.includes(input.eventTypeId)
        ? [input.eventTypeId]
        : []
      : moving
        ? linkedEventTypeIds
        : [];
  if (locationToCheck != null || eventTypesToCheck.length > 0) {
    const scope = await regionScopeOrgIds(ctx.db, orgId);
    if (locationToCheck != null) {
      await assertLocationUsable(ctx.db, locationToCheck, scope);
    }
    for (const eventTypeId of eventTypesToCheck) {
      await assertEventTypeUsable(ctx.db, eventTypeId, scope);
    }
  }

  const attendance = backblastAttendance(input);
  await assertActiveUsers(ctx.db, [...attendance.keys()]);

  const fields = {
    orgId,
    startDate: input.startDate,
    name: input.name,
    backblast: input.backblast,
    backblastRich: input.backblastRich,
    backblastTs: input.backblastTs,
    paxCount: input.paxCount,
    fngCount: input.fngCount,
    isActive: true,
    ...(updateLocation ? { locationId: input.locationId ?? null } : {}),
  };

  try {
    return await ctx.db.transaction(async (tx) => {
      let storedMeta: unknown = null;
      let seriesSlotDate: string | null | undefined;
      // A region move ignores past workouts, so one that becomes upcoming needs
      // the guard even when it keeps its location.
      const becomesUpcoming =
        !formKeys &&
        existing?.startDate !== input.startDate &&
        isUpcoming(input.startDate);
      await guardVenueWrite(tx, {
        locationId: locationToCheck ?? (becomesUpcoming ? locationAfter : null),
        hostOrgId: input.orgId,
      });
      if (
        !formKeys &&
        existing?.seriesId != null &&
        existing.startDate !== input.startDate
      ) {
        await lockSchedules(tx, [existing.seriesId]);
      }
      let lockedEventTypeIds: number[] = [];
      if (input.eventInstanceId != null) {
        // Locked so a weather capture can't land between this read and the
        // write that keeps it.
        const [locked] = await tx
          .select({
            meta: schema.eventInstances.meta,
            seriesId: schema.eventInstances.seriesId,
            startDate: schema.eventInstances.startDate,
            slot: schema.eventInstances.seriesSlotDate,
            isActive: schema.eventInstances.isActive,
            orgId: schema.eventInstances.orgId,
            locationId: schema.eventInstances.locationId,
          })
          .from(schema.eventInstances)
          .where(eq(schema.eventInstances.id, input.eventInstanceId))
          .for("update");
        // Re-checked under the lock, so a delete that landed after the first
        // check isn't undone by this save's `isActive: true`.
        if (!locked?.isActive) {
          throw new ORPCError("NOT_FOUND", {
            message: "Event instance not found",
          });
        }
        // The checks above authorized against the org, and validated the
        // location and event types, read before the lock. An event changed
        // since then must be saved again against what it is now.
        lockedEventTypeIds = (
          await tx
            .select({ id: schema.eventInstancesXEventTypes.eventTypeId })
            .from(schema.eventInstancesXEventTypes)
            .where(
              eq(
                schema.eventInstancesXEventTypes.eventInstanceId,
                input.eventInstanceId,
              ),
            )
        ).map(({ id }) => id);
        const sameTypes =
          lockedEventTypeIds.length === linkedEventTypeIds.length &&
          lockedEventTypeIds.every((id) => linkedEventTypeIds.includes(id));
        if (
          locked.orgId !== existing?.orgId ||
          locked.locationId !== existing.locationId ||
          locked.seriesId !== existing.seriesId ||
          locked.startDate !== existing.startDate ||
          !sameTypes
        ) {
          throw new ORPCError("CONFLICT", {
            message:
              "The event was changed while the backblast was being saved; try again",
          });
        }
        if (
          !formKeys &&
          locked.seriesId != null &&
          locked.startDate !== input.startDate
        ) {
          void logIfOrgTreeExceedsMaxDepth(ctx.db);
          await checkWorkoutDate(tx, ctx.session, locked.seriesId, {
            id: input.eventInstanceId,
            startDate: input.startDate,
          });
          seriesSlotDate = originalSlot(locked, input.startDate);
        }
        storedMeta = locked.meta;
      }

      // A form can carry a stale copy of other metadata. Only its own fields
      // may replace or clear values from the row locked for this save.
      const meta: Meta = formKeys
        ? { ...(isRecord(storedMeta) ? storedMeta : {}) }
        : { ...input.meta };
      for (const key of formKeys ?? []) {
        if (Object.hasOwn(input.meta, key)) {
          meta[key] = input.meta[key];
        } else {
          delete meta[key];
        }
      }
      delete meta[META_WEATHER];
      delete meta[META_GLOOM_MISERY_INDEX];
      const weather = isRecord(storedMeta)
        ? storedMeta[META_WEATHER]
        : undefined;
      if (weather !== undefined && weather !== null) {
        meta[META_WEATHER] = weather;
      }
      const gmi = gloomMiseryIndex(
        airTemperatureF(weather),
        input.paxCount ?? 0,
      );
      if (gmi != null) meta[META_GLOOM_MISERY_INDEX] = gmi;

      let eventInstanceId: number;
      if (input.eventInstanceId != null) {
        eventInstanceId = input.eventInstanceId;
        await tx
          .update(schema.eventInstances)
          .set({
            ...fields,
            startDate: formKeys ? undefined : input.startDate,
            meta,
            seriesSlotDate,
          })
          .where(eq(schema.eventInstances.id, eventInstanceId));
      } else {
        const [created] = await tx
          .insert(schema.eventInstances)
          .values({ ...fields, highlight: false, isPrivate: false, meta })
          .returning({ id: schema.eventInstances.id });
        if (!created) {
          throw new ORPCError("INTERNAL_SERVER_ERROR", {
            message: "Failed to create the event instance",
          });
        }
        eventInstanceId = created.id;
        await tx.insert(schema.attendance).values({
          eventInstanceId,
          userId: input.qUserId,
          attendanceType: "q",
          isPlanned: true,
        });
      }

      // An event can have several types (a series gives each instance all of
      // its own). Sending one it already has keeps them all, unless the event
      // moves to another org, where only the sent type was checked as usable.
      if (
        input.eventTypeId != null &&
        (moving || !lockedEventTypeIds.includes(input.eventTypeId))
      ) {
        await tx
          .delete(schema.eventInstancesXEventTypes)
          .where(
            eq(
              schema.eventInstancesXEventTypes.eventInstanceId,
              eventInstanceId,
            ),
          );
        await tx.insert(schema.eventInstancesXEventTypes).values({
          eventInstanceId,
          eventTypeId: input.eventTypeId,
        });
      }

      await tx
        .delete(schema.attendance)
        .where(
          and(
            eq(schema.attendance.eventInstanceId, eventInstanceId),
            eq(schema.attendance.isPlanned, false),
          ),
        );
      await tx.insert(schema.attendance).values(
        [...attendance].map(([userId, attendanceType]) => ({
          eventInstanceId,
          userId,
          attendanceType,
          isPlanned: false,
        })),
      );

      return { eventInstanceId, meta };
    });
  } catch (error) {
    if (error instanceof ORPCError) throw error;
    if (isForeignKeyViolationError(error)) {
      throw new ORPCError("CONFLICT", {
        message:
          "A record the backblast refers to was removed while it was being saved",
      });
    }
    // The logger's err serializer redacts Drizzle's bound parameters and
    // Postgres detail values, so the error itself is safe to log.
    const pgError = getPgError(error);
    logError(
      "api.event_instance.save_backblast_failed",
      {
        eventInstanceId: input.eventInstanceId ?? null,
        orgId,
        pgCode: pgError?.code ?? null,
        constraint: pgError?.constraint_name ?? null,
      },
      error,
    );
    throw new ORPCError("INTERNAL_SERVER_ERROR", {
      message: "Failed to save the backblast",
    });
  }
}

/**
 * The event's weather reading: the one already stored, else a one-time
 * capture at its location (or `locationId`) and start time, stored before it
 * is returned. Null when there is nothing to store yet; a later call tries
 * again.
 */
export async function captureEventWeather(
  ctx: Context,
  input: { id: number; locationId?: number },
): Promise<Meta | null> {
  const [event] = await ctx.db
    .select({
      orgId: schema.eventInstances.orgId,
      isActive: schema.eventInstances.isActive,
      locationId: schema.eventInstances.locationId,
      startDate: schema.eventInstances.startDate,
      startTime: schema.eventInstances.startTime,
      meta: schema.eventInstances.meta,
    })
    .from(schema.eventInstances)
    .where(eq(schema.eventInstances.id, input.id));
  if (!event?.isActive) {
    throw new ORPCError("NOT_FOUND", { message: "Event instance not found" });
  }
  const auth = await checkHasRoleOnOrg({
    orgId: event.orgId,
    session: ctx.session,
    db: ctx.db,
    roleName: "editor",
  });
  if (!auth.success) {
    throw new ORPCError("UNAUTHORIZED", {
      message: "You are not authorized to update this event instance",
    });
  }

  if (hasFinalWeather(event.meta)) {
    return (event.meta as Meta)[META_WEATHER] as Meta;
  }

  const locationId = input.locationId ?? event.locationId;
  let location: { latitude: number | null; longitude: number | null } | null =
    null;
  if (locationId != null) {
    if (locationId !== event.locationId) {
      location = await assertLocationUsable(
        ctx.db,
        locationId,
        await regionScopeOrgIds(ctx.db, event.orgId),
      );
    } else {
      [location = null] = await ctx.db
        .select({
          latitude: schema.locations.latitude,
          longitude: schema.locations.longitude,
        })
        .from(schema.locations)
        .where(eq(schema.locations.id, locationId));
    }
  }

  if (
    !event.startTime ||
    location?.latitude == null ||
    location.longitude == null
  ) {
    return null;
  }

  const weather = await captureWeather({
    latitude: location.latitude,
    longitude: location.longitude,
    startDate: event.startDate,
    startTime: event.startTime,
    logContext: { eventInstanceId: input.id, locationId: locationId! },
  });
  if (weather == null) return null;

  // The lookup took up to seconds; an event deleted, moved, or given another
  // time or location meanwhile is no longer the one it describes.
  const unchanged = and(
    eq(schema.eventInstances.id, input.id),
    eq(schema.eventInstances.isActive, true),
    eq(schema.eventInstances.orgId, event.orgId),
    eq(schema.eventInstances.startDate, event.startDate),
    eq(schema.eventInstances.startTime, event.startTime),
    sql`${schema.eventInstances.locationId} is not distinct from ${event.locationId}`,
  );

  // Stored only while no final reading is there, so a capture that finished
  // first is never replaced.
  const [stored] = await ctx.db
    .update(schema.eventInstances)
    .set({
      // A `meta` that isn't an object (SQL or JSON null) starts as an empty
      // object, so the reading isn't appended to an array.
      meta: sql`(case when jsonb_typeof(${schema.eventInstances.meta}) = 'object' then ${schema.eventInstances.meta} else '{}'::jsonb end) || jsonb_build_object(${META_WEATHER}::text, ${JSON.stringify(weather)}::jsonb)`,
    })
    .where(
      and(
        unchanged,
        sql`coalesce(${schema.eventInstances.meta} -> ${META_WEATHER} ->> 'status', '') not in ('captured', 'unavailable')`,
      ),
    )
    .returning({ meta: schema.eventInstances.meta });
  if (stored) return weather;

  const [current] = await ctx.db
    .select({ meta: schema.eventInstances.meta })
    .from(schema.eventInstances)
    .where(unchanged);
  return hasFinalWeather(current?.meta)
    ? ((current!.meta as Meta)[META_WEATHER] as Meta)
    : null;
}
