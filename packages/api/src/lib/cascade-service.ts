/**
 * Cascade Service
 *
 * Reusable functions for cascading operations between series (events) and event instances.
 * This handles creating instances when series are created, updating them when series are edited,
 * and soft-deleting them when series or orgs are deleted.
 */

import { isDeepStrictEqual } from "node:util";

import { ORPCError } from "@orpc/server";
import type { AnyColumn, SQL } from "@acme/db";
import {
  and,
  asc,
  eq,
  gt,
  gte,
  lte,
  inArray,
  isNotNull,
  or,
  schema,
  sql,
} from "@acme/db";
import type { AppDb } from "@acme/db/client";
import type { DayOfWeek, EventCadence } from "@acme/shared/app/enums";
import { seriesScheduleDates } from "@acme/shared/app/series-schedule";

import { orgAndAncestorsAreActive } from "../org-activity";
import { logIfOrgTreeExceedsMaxDepth } from "../org-tree";
import type { Context } from "../shared";
import { checkHasRolesOnOrgs } from "../check-has-role-on-org";
import { guardSeriesVenues } from "./venue-guard";

export type { SeriesSchedule } from "@acme/shared/app/series-schedule";
export { seriesScheduleDates };

// Type for a series (event with recurrence pattern)
export interface SeriesData {
  id: number;
  orgId: number;
  locationId: number | null;
  name: string;
  description: string | null;
  startDate: string;
  endDate: string | null;
  startTime: string | null;
  endTime: string | null;
  dayOfWeek: DayOfWeek | null;
  recurrencePattern: EventCadence | null;
  recurrenceInterval: number | null;
  indexWithinInterval: number | null;
  isActive: boolean;
  isPrivate: boolean;
  highlight: boolean;
  meta: Record<string, unknown> | null;
  eventTypeIds?: number[];
  eventTagIds?: number[];
}

// Fields that define a series' dates. syncExistingSeries regenerates future
// instances when any of them other than endDate changes.
const STRUCTURAL_FIELDS = [
  "dayOfWeek",
  "recurrencePattern",
  "recurrenceInterval",
  "indexWithinInterval",
  "startDate",
  "endDate",
] as const;

/**
 * Check if changes between existing and updated series are structural
 * (including a change to the inclusive cutoff).
 */
export function isStructuralChange(
  existing: Partial<SeriesData>,
  updated: Partial<SeriesData>,
): boolean {
  for (const field of STRUCTURAL_FIELDS) {
    if (
      existing[field] !== undefined &&
      updated[field] !== undefined &&
      existing[field] !== updated[field]
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Get today's date in YYYY-MM-DD format (UTC)
 */
function getCurrentDate(): string {
  return new Date().toISOString().split("T")[0]!;
}

/**
 * Soft delete all series (events with recurrence patterns) belonging to an org
 */
export async function softDeleteSeriesForOrg(
  db: AppDb,
  orgId: number,
): Promise<number> {
  const result = await db
    .update(schema.events)
    .set({ isActive: false })
    .where(
      and(
        eq(schema.events.orgId, orgId),
        eq(schema.events.isActive, true),
        or(
          isNotNull(schema.events.recurrencePattern),
          isNotNull(schema.events.dayOfWeek),
        ),
      ),
    )
    .returning({ id: schema.events.id });

  return result.length;
}

/**
 * Soft delete future event instances for an org (starting from today or specified date)
 */
export async function softDeleteFutureInstancesForOrg(
  db: AppDb,
  orgId: number,
  startDate?: string,
): Promise<number> {
  const fromDate = startDate ?? getCurrentDate();

  const result = await db
    .update(schema.eventInstances)
    .set({
      isActive: false,
      deactivatedBySeriesEnd: sql`${schema.eventInstances.seriesId} IS NOT NULL`,
    })
    .where(
      and(
        eq(schema.eventInstances.orgId, orgId),
        eq(schema.eventInstances.isActive, true),
        gte(schema.eventInstances.startDate, fromDate),
      ),
    )
    .returning({ id: schema.eventInstances.id });

  return result.length;
}

/**
 * Soft delete future event instances for a series (starting from today or specified date)
 */
export async function softDeleteFutureInstancesForSeries(
  db: AppDb,
  series: Pick<SeriesData, "id" | "orgId">,
  session: Context["session"],
  startDate?: string,
): Promise<number> {
  const instance = schema.eventInstances;
  return changeSeriesStatus(
    db,
    series,
    session,
    and(
      eq(instance.seriesId, series.id),
      eq(instance.isActive, true),
      gte(instance.startDate, startDate ?? getCurrentDate()),
    )!,
    false,
  );
}

/**
 * Reactivate existing future event instances for a series (including today).
 * This only changes status; it does not generate instances or alter exceptions.
 */
export async function reactivateFutureInstancesForSeries(
  db: AppDb,
  series: SeriesData,
  session: Context["session"],
): Promise<number> {
  const instance = schema.eventInstances;
  return changeSeriesStatus(
    db,
    series,
    session,
    and(
      eq(instance.seriesId, series.id),
      eq(instance.isActive, false),
      gte(instance.startDate, getCurrentDate()),
      series.endDate ? lte(instance.startDate, series.endDate) : undefined,
    )!,
    true,
  );
}

/**
 * Hard delete future event instances for a series (used when recreating)
 */
export async function deleteFutureInstancesForSeries(
  db: AppDb,
  seriesId: number,
  startDate?: string,
): Promise<number> {
  const fromDate = startDate ?? getCurrentDate();

  const result = await db
    .delete(schema.eventInstances)
    .where(
      and(
        eq(schema.eventInstances.seriesId, seriesId),
        gte(schema.eventInstances.startDate, fromDate),
      ),
    )
    .returning({ id: schema.eventInstances.id });

  return result.length;
}

/**
 * Create event instances for a series based on its recurrence pattern.
 * Algorithm ported from Python reference implementation.
 *
 * @param db Database connection
 * @param series The series (event) to create instances for
 * @param yearsAhead How many years of instances to create (default 4)
 * @param fromDate Optional start date (defaults to today)
 * @returns Number of instances created
 */
export async function createEventInstancesForSeries(
  db: AppDb,
  series: SeriesData,
  yearsAhead = 4,
  fromDate?: string,
): Promise<number> {
  return db.transaction((tx) =>
    createEventInstancesForSeriesInTransaction(
      tx as unknown as AppDb,
      series,
      yearsAhead,
      fromDate,
    ),
  );
}

async function createEventInstancesForSeriesInTransaction(
  db: AppDb,
  series: SeriesData,
  yearsAhead: number,
  fromDate?: string,
): Promise<number> {
  return insertSeriesDates(
    db,
    series,
    seriesScheduleDates(series, yearsAhead, fromDate),
  );
}

async function insertSeriesDates(
  db: AppDb,
  series: SeriesData,
  dates: string[],
): Promise<number> {
  const instanceRecords: (typeof schema.eventInstances.$inferInsert)[] =
    dates.map((date) => ({
      name: series.name,
      description: series.description,
      orgId: series.orgId,
      locationId: series.locationId,
      startDate: date,
      endDate: date,
      startTime: series.startTime,
      endTime: series.endTime,
      isActive: series.isActive,
      deactivatedBySeriesEnd: !series.isActive,
      seriesId: series.id,
      isPrivate: series.isPrivate,
      meta: series.meta,
      highlight: series.highlight,
    }));

  if (instanceRecords.length === 0) {
    return 0;
  }

  // Batch insert all instances
  const created = await db
    .insert(schema.eventInstances)
    .values(instanceRecords)
    .returning({ id: schema.eventInstances.id });

  // Handle event type join table
  if (series.eventTypeIds?.length && created.length > 0) {
    await db.insert(schema.eventInstancesXEventTypes).values(
      created.flatMap((instance) =>
        series.eventTypeIds!.map((eventTypeId) => ({
          eventInstanceId: instance.id,
          eventTypeId,
        })),
      ),
    );
  }

  // Handle event tag join table
  if (series.eventTagIds?.length && created.length > 0) {
    await db.insert(schema.eventTagsXEventInstances).values(
      created.flatMap((instance) =>
        series.eventTagIds!.map((eventTagId) => ({
          eventInstanceId: instance.id,
          eventTagId,
        })),
      ),
    );
  }

  return created.length;
}

/**
 * Fields an admin can change on one date of a series. On a date marked with a
 * series exception, a series edit keeps the date's own value for these (see
 * updateFutureInstancesInTransaction). The rest (privacy, org, highlight,
 * meta) always follow the series: a series made private must hide every date.
 */
const OVERRIDABLE_INSTANCE_FIELDS = [
  "locationId",
  "startTime",
  "endTime",
  "description",
  "name",
] as const;
type OverridableInstanceField = (typeof OVERRIDABLE_INSTANCE_FIELDS)[number];

const isOverridableField = (field: string): field is OverridableInstanceField =>
  (OVERRIDABLE_INSTANCE_FIELDS as readonly string[]).includes(field);

/** The series fields a non-structural edit can carry to its future dates. */
export type InstanceSyncField =
  | "locationId"
  | "startTime"
  | "endTime"
  | "isPrivate"
  | "meta"
  | "description"
  | "highlight"
  | "name"
  | "orgId"
  | "eventTypeIds"
  | "eventTagIds";

/**
 * Update future event instances with non-structural changes from series
 */
export async function updateFutureInstances(
  db: AppDb,
  series: SeriesData,
  startDate?: string,
  options?: {
    /**
     * The series' values before this edit. When given, a date with a series
     * exception keeps its own value for any overridable field that differs
     * from these.
     */
    previous?: Pick<SeriesData, OverridableInstanceField>;
    /**
     * Write only these fields (see changedInstanceFields). Given a list, a
     * closed date keeps its event types and tags. Omitted, every field is
     * written and every date gets the series' types and tags.
     */
    fields?: InstanceSyncField[];
  },
): Promise<number> {
  return db.transaction((tx) =>
    updateFutureInstancesInTransaction(
      tx as unknown as AppDb,
      series,
      startDate,
      options,
    ),
  );
}

async function updateFutureInstancesInTransaction(
  db: AppDb,
  series: SeriesData,
  startDate?: string,
  options?: Parameters<typeof updateFutureInstances>[3],
): Promise<number> {
  const fromDate = startDate ?? getCurrentDate();

  // Lock these dates before rewriting them, in id order. A move that is
  // changing seriesId holds the row until it commits; this read then drops a
  // date that no longer matches, so the update and the association rewrite
  // both skip it. NO KEY UPDATE stops the row from leaving. It does not
  // conflict with the KEY SHARE a date edit takes on the series, so a sync
  // that already holds the series that way cannot deadlock that edit.
  const futureInstances = await db
    .select({
      id: schema.eventInstances.id,
      seriesException: schema.eventInstances.seriesException,
    })
    .from(schema.eventInstances)
    .where(
      and(
        eq(schema.eventInstances.seriesId, series.id),
        gte(schema.eventInstances.startDate, fromDate),
      ),
    )
    .orderBy(asc(schema.eventInstances.id))
    .for("no key update");

  if (futureInstances.length === 0) {
    return 0;
  }

  const instanceIds = futureInstances.map((i) => i.id);
  const associationInstanceIds = options?.fields
    ? futureInstances
        .filter(({ seriesException }) => seriesException !== "closed")
        .map(({ id }) => id)
    : instanceIds;

  // With a field list, only the fields that changed on the series are
  // written, so a date keeps its own value for everything else.
  const fields = options?.fields;
  const shouldUpdate = (field: NonNullable<typeof fields>[number]) =>
    fields === undefined || fields.includes(field);

  // Update the instances
  const instanceUpdate = {
    ...(shouldUpdate("locationId") ? { locationId: series.locationId } : {}),
    ...(shouldUpdate("startTime") ? { startTime: series.startTime } : {}),
    ...(shouldUpdate("endTime") ? { endTime: series.endTime } : {}),
    ...(shouldUpdate("isPrivate") ? { isPrivate: series.isPrivate } : {}),
    ...(shouldUpdate("meta") ? { meta: series.meta } : {}),
    ...(shouldUpdate("description") ? { description: series.description } : {}),
    ...(shouldUpdate("highlight") ? { highlight: series.highlight } : {}),
    ...(shouldUpdate("name") ? { name: series.name } : {}),
    ...(shouldUpdate("orgId") ? { orgId: series.orgId } : {}),
  };

  // With the series' previous values, an overridable field keeps a date's own
  // value only when the date carries a series exception (closed, different
  // time) and its value differs from the series' previous one. Every other
  // date follows the series as before, including rows that drifted from it.
  // Start and end time are judged as a pair so a date can't end up finishing
  // before it starts. All SET expressions read the row's values before the
  // update, so one statement does it.
  const previous = options?.previous;
  const instance = schema.eventInstances;
  const sameAs = (column: SQL | AnyColumn, value: unknown): SQL =>
    sql`${column} IS NOT DISTINCT FROM ${value}`;
  const matchesPrevious = (field: OverridableInstanceField): SQL => {
    if (!previous) return sql`TRUE`;
    if (field === "startTime" || field === "endTime") {
      const start = sameAs(instance.startTime, previous.startTime);
      const end = sameAs(instance.endTime, previous.endTime);
      return sql`(${start} AND ${end})`;
    }
    return sameAs(instance[field], previous[field]);
  };
  const update: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(instanceUpdate)) {
    if (!previous || !isOverridableField(field)) {
      update[field] = value;
      continue;
    }
    const follows = sql`${instance.seriesException} IS NULL OR ${matchesPrevious(field)}`;
    update[field] =
      sql`CASE WHEN ${follows} THEN ${value} ELSE ${instance[field]} END`;
  }
  if (Object.keys(update).length > 0) {
    await db
      .update(schema.eventInstances)
      .set(update)
      .where(inArray(schema.eventInstances.id, instanceIds));
  }

  // Update event types if provided
  if (
    series.eventTypeIds !== undefined &&
    shouldUpdate("eventTypeIds") &&
    associationInstanceIds.length > 0
  ) {
    // Delete existing event type associations
    await db
      .delete(schema.eventInstancesXEventTypes)
      .where(
        inArray(
          schema.eventInstancesXEventTypes.eventInstanceId,
          associationInstanceIds,
        ),
      );

    // Add new associations
    if (series.eventTypeIds.length > 0) {
      await db.insert(schema.eventInstancesXEventTypes).values(
        associationInstanceIds.flatMap((id) =>
          series.eventTypeIds!.map((eventTypeId) => ({
            eventInstanceId: id,
            eventTypeId,
          })),
        ),
      );
    }
  }

  // Update event tags if provided (an empty array intentionally clears them).
  if (
    series.eventTagIds !== undefined &&
    shouldUpdate("eventTagIds") &&
    associationInstanceIds.length > 0
  ) {
    await db
      .delete(schema.eventTagsXEventInstances)
      .where(
        inArray(
          schema.eventTagsXEventInstances.eventInstanceId,
          associationInstanceIds,
        ),
      );

    if (series.eventTagIds.length > 0) {
      await db.insert(schema.eventTagsXEventInstances).values(
        associationInstanceIds.flatMap((id) =>
          series.eventTagIds!.map((eventTagId) => ({
            eventInstanceId: id,
            eventTagId,
          })),
        ),
      );
    }
  }

  return futureInstances.length;
} /**
 * Recreate future event instances (delete and recreate)
 * Used when structural changes are made to a series
 */
export async function recreateFutureInstances(
  db: AppDb,
  series: SeriesData,
  startDate?: string,
  yearsAhead = 4,
): Promise<{ deleted: number; created: number }> {
  return db.transaction((tx) =>
    recreateFutureInstancesInTransaction(
      tx as unknown as AppDb,
      series,
      startDate,
      yearsAhead,
    ),
  );
}

async function recreateFutureInstancesInTransaction(
  db: AppDb,
  series: SeriesData,
  startDate: string | undefined,
  yearsAhead: number,
): Promise<{ deleted: number; created: number }> {
  const fromDate = startDate ?? getCurrentDate();

  // Delete existing future instances
  const deleted = await deleteFutureInstancesForSeries(db, series.id, fromDate);

  // Create new instances
  const created = await createEventInstancesForSeriesInTransaction(
    db,
    series,
    yearsAhead,
    fromDate,
  );

  return { deleted, created };
}

/** A series row with its event type and tag ids, as it stood at one moment. */
export type SeriesSnapshot = SeriesData & {
  eventTypeIds: number[];
  eventTagIds: number[];
};

/**
 * Read a series with its event type and tag ids. `lock` takes a row lock so a
 * concurrent edit can't slip between this read and the caller's write. It is
 * NO KEY UPDATE, not UPDATE, so it doesn't block the foreign-key check of a
 * date being moved onto this series, which could deadlock with the sync.
 */
export async function loadSeriesSnapshot(
  db: AppDb,
  seriesId: number,
  options?: { lock?: boolean },
): Promise<SeriesSnapshot | undefined> {
  const query = db
    .select()
    .from(schema.events)
    .where(eq(schema.events.id, seriesId));
  const [event] = await (options?.lock ? query.for("no key update") : query);
  if (!event) return undefined;

  const typeRows = await db
    .select({ id: schema.eventsXEventTypes.eventTypeId })
    .from(schema.eventsXEventTypes)
    .where(eq(schema.eventsXEventTypes.eventId, seriesId));
  const tagRows = await db
    .select({ id: schema.eventTagsXEvents.eventTagId })
    .from(schema.eventTagsXEvents)
    .where(eq(schema.eventTagsXEvents.eventId, seriesId));

  return {
    ...event,
    meta: event.meta,
    eventTypeIds: typeRows.map(({ id }) => id).sort((a, b) => a - b),
    eventTagIds: tagRows.map(({ id }) => id).sort((a, b) => a - b),
  };
}

const sortedIds = (ids: number[]) => [...ids].sort((a, b) => a - b);
const sameIds = (a: number[], b: number[]) => {
  const left = sortedIds(a);
  const right = sortedIds(b);
  return left.length === right.length && left.every((id, i) => id === right[i]);
};

/**
 * The fields of a series that differ between two snapshots of it, in the form
 * updateFutureInstances takes, so a series edit writes only what it changed
 * to the series' future dates. Event type and tag ids are compared as sets.
 * A change to either start or end time lists both, so a date never gets half
 * of the series' new time.
 */
export function changedInstanceFields(
  before: SeriesSnapshot,
  after: SeriesSnapshot,
): InstanceSyncField[] {
  const fields: InstanceSyncField[] = [];
  // Start and end time travel as a pair: writing one alone onto a date whose
  // time drifted could leave it ending before it starts.
  if (
    before.startTime !== after.startTime ||
    before.endTime !== after.endTime
  ) {
    fields.push("startTime", "endTime");
  }
  fields.push(
    ...(
      [
        "locationId",
        "description",
        "name",
        "orgId",
        "isPrivate",
        "highlight",
      ] as const
    ).filter((field) => before[field] !== after[field]),
  );
  if (!isDeepStrictEqual(before.meta, after.meta)) fields.push("meta");
  if (!sameIds(before.eventTypeIds, after.eventTypeIds)) {
    fields.push("eventTypeIds");
  }
  if (!sameIds(before.eventTagIds, after.eventTagIds)) {
    fields.push("eventTagIds");
  }
  return fields;
}

/** The caller holds the series lock so two extensions cannot fill the same gap. */
export async function syncExistingSeries(
  db: AppDb,
  before: SeriesData,
  after: SeriesData,
  fields: InstanceSyncField[],
  session: Context["session"],
): Promise<void> {
  // Moving the schedule changes which dates exist. Moving only its boundary
  // must preserve the instance IDs that attendance and announcements use.
  if (isStructuralChange(before, { ...after, endDate: before.endDate })) {
    await recreateFutureInstances(db, after);
    return;
  }
  if (before.endDate !== after.endDate) {
    await reconcileSeriesEnd(db, before.endDate, after, session);
  }
  if (fields.length) {
    await updateFutureInstances(db, after, undefined, {
      fields,
      previous: before,
    });
  }
  const oldEnd = before.endDate;
  if (after.isActive && oldEnd && (!after.endDate || after.endDate > oldEnd)) {
    await guardSeriesVenues(db, after.id, oldEnd);
  }
}

// Temporary moves keep the series link, so permission on the series alone
// does not authorize changes at every host AO.
async function changeSeriesStatus(
  db: AppDb,
  series: Pick<SeriesData, "orgId">,
  session: Context["session"],
  range: SQL,
  active: boolean,
) {
  const instance = schema.eventInstances;
  const affected = await db
    .select({
      id: instance.id,
      orgId: instance.orgId,
      date: instance.startDate,
      isPrivate: instance.isPrivate,
    })
    .from(instance)
    .where(range)
    .orderBy(asc(instance.id))
    .for("no key update");
  if (!affected.length) return 0;
  const hostIds = [...new Set(affected.map((row) => row.orgId))];
  const otherOrgs = hostIds.filter((id) => id !== series.orgId);
  const access = await checkHasRolesOnOrgs({
    session,
    db,
    checks: otherOrgs.map((orgId) => ({ orgId, roleName: "editor" })),
  });
  const denied = otherOrgs.filter((_, index) => !access[index]?.success);
  if (denied.length || active) {
    const hostQuery = db
      .select({
        id: schema.orgs.id,
        name: schema.orgs.name,
        active: schema.orgs.isActive,
      })
      .from(schema.orgs)
      .where(inArray(schema.orgs.id, denied.length ? denied : hostIds))
      .orderBy(asc(schema.orgs.id));
    // AO shutdown locks the host before its workouts. Never wait on that
    // lock while holding workout locks. Denials only need display names.
    const hosts = denied.length
      ? await hostQuery
      : await hostQuery.for("share", { skipLocked: true });
    if (!denied.length && hosts.length !== hostIds.length) {
      throw new ORPCError("BAD_REQUEST", {
        message: "A workout AO is being updated. Retry the series edit.",
      });
    }
    const blocked = denied.length
      ? hosts
      : hosts.filter((host) => !host.active);
    if (denied.length || blocked.length) {
      const details =
        blocked
          .map((host) => {
            const dates = affected
              .filter(
                (row) =>
                  row.orgId === host.id && (!denied.length || !row.isPrivate),
              )
              .map((row) => row.date)
              .sort();
            if (!dates.length) return "a restricted workout AO";
            return `${host.name} (${dates.slice(0, 3).join(", ")}${dates.length > 3 ? ", …" : ""})`;
          })
          .join("; ") || "a restricted workout AO";
      if (denied.length)
        throw new ORPCError("UNAUTHORIZED", {
          message: `Editor access is required to change workouts at ${details}.`,
        });
      throw new ORPCError("BAD_REQUEST", {
        message: `Reactivate ${details} before restoring these workouts.`,
      });
    }
    await logIfOrgTreeExceedsMaxDepth(db);
    const orgIds = new Set([...hostIds, series.orgId]);
    const eligible = await db
      .select({ id: schema.orgs.id })
      .from(schema.orgs)
      .where(
        and(
          inArray(schema.orgs.id, [...orgIds]),
          orgAndAncestorsAreActive(schema.orgs.id),
        ),
      );
    if (eligible.length !== orgIds.size) {
      throw new ORPCError("BAD_REQUEST", {
        message:
          "Reactivate the series AO, host AOs and their inactive parent organizations before restoring these workouts.",
      });
    }
  }
  await db
    .update(instance)
    .set({ isActive: active, deactivatedBySeriesEnd: !active })
    .where(
      inArray(
        instance.id,
        affected.map((row) => row.id),
      ),
    );
  return affected.length;
}

async function reconcileSeriesEnd(
  db: AppDb,
  oldEnd: string | null,
  series: SeriesData,
  session: Context["session"],
) {
  const instance = schema.eventInstances;
  const today = getCurrentDate();
  const future = and(
    eq(instance.seriesId, series.id),
    gte(instance.startDate, today),
  );
  const end = series.endDate;
  if (end && (!oldEnd || end < oldEnd)) {
    await changeSeriesStatus(
      db,
      series,
      session,
      and(future, gt(instance.startDate, end), eq(instance.isActive, true))!,
      false,
    );
    return;
  }
  if (!oldEnd) return;
  const addedRange = and(
    future,
    gt(instance.startDate, oldEnd),
    end ? lte(instance.startDate, end) : undefined,
  );
  if (series.isActive)
    await changeSeriesStatus(
      db,
      series,
      session,
      and(addedRange, eq(instance.deactivatedBySeriesEnd, true))!,
      true,
    );
  // A moved workout may sit outside the extension but still reserve a slot inside it.
  const existing = await db
    .select({ date: instance.startDate, slot: instance.seriesSlotDate })
    .from(instance)
    .where(
      or(
        addedRange,
        and(
          eq(instance.seriesId, series.id),
          gte(instance.seriesSlotDate, today),
          gt(instance.seriesSlotDate, oldEnd),
          end ? lte(instance.seriesSlotDate, end) : undefined,
        ),
      ),
    );
  const occupied = new Set(existing.flatMap((row) => [row.date, row.slot]));
  const missing = seriesScheduleDates(series, 4, today).filter(
    (date) => date > oldEnd && !occupied.has(date),
  );
  await insertSeriesDates(db, series, missing);
}

/**
 * Bring a series' current and future instances in line with an edit written
 * outside event.crupdate, given the series as it was before the edit. A
 * change to the recurrence or start regenerates dates; a cutoff edit keeps
 * matching instances. Other edits respect per-date overrides. A one-off
 * that becomes a series gets dates from today or its start, whichever is
 * later. Inactive series and one-off events are left alone.
 */
export async function syncFutureInstancesAfterSeriesEdit(
  db: AppDb,
  before: SeriesSnapshot,
  session: Context["session"],
): Promise<void> {
  const after = await loadSeriesSnapshot(db, before.id);
  if (!after?.isActive || !after.dayOfWeek) return;

  if (!before.dayOfWeek) {
    // No cutoff: dates start at today or the series' start, whichever is later.
    await createEventInstancesForSeries(db, after);
    return;
  }
  await syncExistingSeries(
    db,
    before,
    after,
    changedInstanceFields(before, after),
    session,
  );
}
