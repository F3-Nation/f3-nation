import { isDeepStrictEqual } from "node:util";

import { ORPCError } from "@orpc/server";
import type { SQL } from "drizzle-orm";
import { z } from "zod";

import {
  aliasedTable,
  and,
  asc,
  countDistinct,
  desc,
  eq,
  ilike,
  inArray,
  isNull,
  or,
  schema,
  sql,
} from "@acme/db";
import type { AppDb } from "@acme/db/client";
import {
  DayOfWeek,
  EventCadence,
  EventCategory,
  IsActiveStatus,
} from "@acme/shared/app/enums";
import {
  arrayOrSingle,
  getFullAddress,
  queryBooleanSchema,
} from "@acme/shared/app/functions";
import { EventCrupdateSchema } from "@acme/validators";

import { checkHasRoleOnOrg } from "../check-has-role-on-org";
import { getDescendantOrgIds } from "../get-descendant-org-ids";
import { getEditableOrgIdsForUser } from "../get-editable-org-ids";
import { defaultRecurrence } from "../lib/event-recurrence";
import { paginationFields, resolvePagination } from "../lib/pagination";
import { notifyMapDataChange } from "../lib/webhook-events";
import { logError } from "../logger";
import { orgAndAncestorsAreActive } from "../org-activity";
import { logIfOrgTreeExceedsMaxDepth } from "../org-tree";
import { requireEditorOnRescope } from "../require-editor-on-rescope";
import type { Context } from "../shared";
import {
  editorProcedure,
  protectedProcedure,
  publicReadProcedure,
} from "../shared";
import { withPagination } from "../with-pagination";

// Shared filter schema for events (used by both `all` and `count` endpoints)
const eventFilterSchema = z.object({
  searchTerm: z
    .string()
    .optional()
    .describe(
      "Search events by name or description. Case-insensitive partial matching.",
    ),
  statuses: arrayOrSingle(z.enum(["active", "inactive"]))
    .optional()
    .describe(
      "Filter events by status. Matches events with ANY of the given statuses.",
    ),
  eventTypeNames: arrayOrSingle(z.string())
    .optional()
    .describe(
      "Filter events by event type name(s). Matches events with ANY of the given type names.",
    ),
  eventCategories: arrayOrSingle(z.enum(EventCategory))
    .optional()
    .describe(
      "Filter events by event category(ies). Matches events with ANY of the given categories.",
    ),
  regionIds: arrayOrSingle(z.coerce.number())
    .optional()
    .describe(
      "Filter events by region ID(s). Returns events in ANY of the specified regions.",
    ),
  aoIds: arrayOrSingle(z.coerce.number())
    .optional()
    .describe(
      "Filter events by area organization (AO) ID(s). Returns events in ANY of the specified AOs.",
    ),
  onlyMine: z.coerce
    .boolean()
    .optional()
    .describe(
      "If true, only return events in organizations where the requester has editor or admin role.",
    ),
});

type EventFilterInput = z.infer<typeof eventFilterSchema>;

// Extended schema with pagination and sorting for the `all` endpoint
const eventAllInputSchema = eventFilterSchema
  .extend({
    ...paginationFields("events"),
    sorting: z
      .array(z.object({ id: z.string(), desc: queryBooleanSchema }))
      .optional()
      .describe(
        "Sort results by field(s). Format: [{ id: 'fieldName', desc: true/false }]. Available fields: regions, parent, status, dayOfWeek, created.",
      ),
  })
  .optional();

/**
 * A location or region-specific event type must belong to the event's AO,
 * its region, or another AO in that region. Only references the request adds (or all of them, when the
 * event is created or moved) are checked, so pre-existing links don't block
 * unrelated edits.
 */
async function assertEventRefsInScope({
  ctx,
  aoId,
  existingEvent,
  locationId,
  eventTypeIds,
}: {
  ctx: Context;
  aoId: number;
  existingEvent: typeof schema.events.$inferSelect | undefined;
  locationId: number | null | undefined;
  eventTypeIds: number[];
}): Promise<void> {
  // True on create, since there is no current org.
  const isNewPlacement = existingEvent?.orgId !== aoId;

  const checkLocation =
    locationId != null &&
    (isNewPlacement || existingEvent.locationId !== locationId);

  let typeIdsToCheck = eventTypeIds;
  if (!isNewPlacement) {
    const linked = await ctx.db
      .select({ id: schema.eventsXEventTypes.eventTypeId })
      .from(schema.eventsXEventTypes)
      .where(eq(schema.eventsXEventTypes.eventId, existingEvent.id));
    const linkedIds = new Set(linked.map(({ id }) => id));
    typeIdsToCheck = eventTypeIds.filter((id) => !linkedIds.has(id));
  }

  if (!checkLocation && typeIdsToCheck.length === 0) return;

  const [ao] = await ctx.db
    .select({ parentId: schema.orgs.parentId, orgType: schema.orgs.orgType })
    .from(schema.orgs)
    .where(eq(schema.orgs.id, aoId));
  if (!ao) {
    throw new ORPCError("NOT_FOUND", { message: "AO not found" });
  }
  const allowedOrgIds = ao.parentId == null ? [aoId] : [aoId, ao.parentId];
  // AOs in one region share that region's locations and event types.
  if (ao.orgType === "ao" && ao.parentId != null) {
    const siblings = await ctx.db
      .select({ id: schema.orgs.id })
      .from(schema.orgs)
      .where(
        and(
          eq(schema.orgs.parentId, ao.parentId),
          eq(schema.orgs.orgType, "ao"),
        ),
      );
    allowedOrgIds.push(...siblings.map(({ id }) => id));
  }

  if (checkLocation) {
    const [location] = await ctx.db
      .select({ orgId: schema.locations.orgId })
      .from(schema.locations)
      .where(eq(schema.locations.id, locationId));
    if (!location) {
      throw new ORPCError("NOT_FOUND", { message: "Location not found" });
    }
    if (!allowedOrgIds.includes(location.orgId)) {
      throw new ORPCError("BAD_REQUEST", {
        message: "Location must belong to the event's region",
      });
    }
  }

  if (typeIdsToCheck.length > 0) {
    const eventTypes = await ctx.db
      .select({ specificOrgId: schema.eventTypes.specificOrgId })
      .from(schema.eventTypes)
      .where(inArray(schema.eventTypes.id, typeIdsToCheck));
    if (eventTypes.length !== new Set(typeIdsToCheck).size) {
      throw new ORPCError("NOT_FOUND", { message: "Event type not found" });
    }
    const allInScope = eventTypes.every(
      ({ specificOrgId }) =>
        specificOrgId == null || allowedOrgIds.includes(specificOrgId),
    );
    if (!allInScope) {
      throw new ORPCError("BAD_REQUEST", {
        message:
          "Event types must be nation-wide or belong to the event's region",
      });
    }
  }
}

// Aliased tables used across event queries
const regionOrg = aliasedTable(schema.orgs, "region_org");
const allRegionOrg = aliasedTable(schema.orgs, "all_region_org");
const parentOrg = aliasedTable(schema.orgs, "parent_org");

const pendingRegionNotificationTasks = new Set<Promise<void>>();

/** Wait for detached region notification work to finish (used by deterministic tests). */
export const waitForEventRegionNotificationTasks = async () => {
  await Promise.all([...pendingRegionNotificationTasks]);
};

/**
 * Resolves editable org IDs for "onlyMine" filter
 * Returns empty result indicator if user has no access
 */
async function resolveEditableOrgIds(params: {
  ctx: Context;
  onlyMine?: boolean;
}): Promise<{ editableOrgIds: number[]; isNationAdmin: boolean } | null> {
  const { ctx, onlyMine } = params;

  if (!onlyMine) {
    return { editableOrgIds: [], isNationAdmin: false };
  }

  const result = await getEditableOrgIdsForUser(ctx);
  const { editableRootOrgIds, isNationAdmin } = result;

  if (!isNationAdmin && editableRootOrgIds.length > 0) {
    const editableOrgIds = await getDescendantOrgIds(
      ctx.db,
      editableRootOrgIds,
    );
    // Defensively fail closed if roots disappear between scope lookup and traversal.
    return editableOrgIds.length > 0 ? { editableOrgIds, isNationAdmin } : null;
  }

  // No direct editable roots means the scoped result must be empty.
  if (editableRootOrgIds.length === 0 && !isNationAdmin) {
    return null;
  }

  return { editableOrgIds: [], isNationAdmin };
}

/**
 * Builds the WHERE clause for event queries based on filter input
 */
function buildEventWhereClause(params: {
  input?: EventFilterInput;
  editableOrgIds: number[];
  isNationAdmin: boolean;
  isAnonymous: boolean;
}): SQL | undefined {
  const { input, editableOrgIds, isNationAdmin, isAnonymous } = params;

  // `all` is public; `count` stays protected. For anonymous list callers,
  // clamp to active-only regardless of what `statuses` they pass, since
  // inactive events were never meant to be public. Authenticated behavior
  // (including an explicit request for inactive/both) is unchanged.
  const effectiveStatuses = isAnonymous
    ? (["active"] as NonNullable<EventFilterInput["statuses"]>)
    : input?.statuses;

  return and(
    isAnonymous ? orgAndAncestorsAreActive(schema.events.orgId) : undefined,
    !effectiveStatuses?.length // no statuses provided, default to active
      ? eq(schema.events.isActive, true)
      : effectiveStatuses.length === IsActiveStatus.length
        ? undefined
        : eq(schema.events.isActive, effectiveStatuses.includes("active")),
    // publicReadProcedure lets an anonymous caller reach this endpoint;
    // isPrivate events were never filtered because every prior caller was at
    // least a signed-in user. Keep that behavior unchanged for authenticated
    // callers and only hide private events from anonymous ones.
    isAnonymous ? eq(schema.events.isPrivate, false) : undefined,
    // location.delete only soft-deletes the location (isActive: false) and
    // leaves its events untouched, so an anonymous caller could otherwise
    // still read a deleted location's name/address through an active event
    // that still points at it. Authenticated callers are unaffected.
    isAnonymous
      ? or(
          isNull(schema.events.locationId),
          eq(schema.locations.isActive, true),
        )
      : undefined,
    input?.searchTerm
      ? or(
          ilike(schema.events.name, `%${input.searchTerm}%`),
          ilike(schema.events.description, `%${input.searchTerm}%`),
        )
      : undefined,
    input?.eventTypeNames?.length
      ? inArray(schema.eventTypes.name, input.eventTypeNames)
      : undefined,
    input?.eventCategories?.length
      ? inArray(schema.eventTypes.eventCategory, input.eventCategories)
      : undefined,
    input?.regionIds?.length
      ? inArray(regionOrg.id, input.regionIds)
      : undefined,
    input?.aoIds?.length ? inArray(parentOrg.id, input.aoIds) : undefined,
    // Filter by editable org IDs if onlyMine is true and not a nation admin
    input?.onlyMine && !isNationAdmin && editableOrgIds.length > 0
      ? or(
          inArray(regionOrg.id, editableOrgIds),
          inArray(parentOrg.id, editableOrgIds),
        )
      : undefined,
  );
}

/**
 * Builds the base query with all required joins for event queries
 */
function buildEventBaseQuery(params: {
  db: AppDb;
  where: SQL | undefined;
  isAnonymous: boolean;
}) {
  const { db, where, isAnonymous } = params;

  return (
    db
      .select({ count: countDistinct(schema.events.id) })
      .from(schema.events)
      // Must be a LEFT JOIN so events without a location still appear in admin lists.
      .leftJoin(
        schema.locations,
        eq(schema.locations.id, schema.events.locationId),
      )
      .leftJoin(
        parentOrg,
        and(eq(parentOrg.orgType, "ao"), eq(parentOrg.id, schema.events.orgId)),
      )
      .leftJoin(
        regionOrg,
        and(
          eq(regionOrg.orgType, "region"),
          or(
            eq(regionOrg.id, schema.locations.orgId),
            eq(regionOrg.id, schema.events.orgId),
            eq(regionOrg.id, parentOrg.parentId),
          ),
        ),
      )
      .leftJoin(
        schema.eventsXEventTypes,
        eq(schema.eventsXEventTypes.eventId, schema.events.id),
      )
      .leftJoin(
        schema.eventTypes,
        and(
          eq(schema.eventTypes.id, schema.eventsXEventTypes.eventTypeId),
          isAnonymous
            ? orgAndAncestorsAreActive(schema.eventTypes.specificOrgId)
            : undefined,
        ),
      )
      .where(where)
  );
}

/**
 * Executes a count query for events with the given filters
 */
async function getEventCount(params: {
  db: AppDb;
  where: SQL | undefined;
  isAnonymous: boolean;
}): Promise<number> {
  const [eventCount] = await buildEventBaseQuery(params);

  return eventCount?.count ?? 0;
}

export const eventRouter = {
  all: publicReadProcedure
    .input(eventAllInputSchema)
    .route({
      method: "GET",
      path: "/",
      tags: ["event"],
      summary: "List all events",
      description:
        "Get a paginated list of workout events with optional filtering by event type, category, region, and other criteria. Supports searching, sorting, and pagination.",
    })
    .output(
      z.object({
        events: z.array(
          z.object({
            id: z.number().describe("Event ID"),
            name: z.string().describe("Event name"),
            description: z.string().nullable().describe("Event description"),
            isActive: z.boolean().describe("Whether the event is active"),
            isPrivate: z.boolean().describe("Whether the event is private"),
            highlight: z.boolean().describe("Whether the event is highlighted"),
            parent: z.string().nullable().describe("Parent organization name"),
            locationId: z.number().nullable().describe("Location ID"),
            startDate: z.string().nullable().describe("Event start date"),
            dayOfWeek: z
              .enum(DayOfWeek)
              .nullable()
              .describe("Event day of week"),
            startTime: z.string().nullable().describe("Event start time"),
            endTime: z.string().nullable().describe("Event end time"),
            email: z.string().nullable().describe("Event email"),
            created: z.string().describe("Event creation date"),
            locationName: z.string().nullable().describe("Location name"),
            locationAddress: z.string().nullable().describe("Location address"),
            locationAddress2: z
              .string()
              .nullable()
              .describe("Location address 2"),
            locationCity: z.string().nullable().describe("Location city"),
            locationState: z.string().nullable().describe("Location state"),
            locationZip: z.string().nullable().describe("Location zip"),
            parents: z
              .array(
                z.object({
                  parentId: z.number().describe("Parent organization ID"),
                  parentName: z.string().describe("Parent organization name"),
                }),
              )
              .describe("Parent organizations"),
            regions: z
              .array(
                z.object({
                  regionId: z.number().describe("Region ID"),
                  regionName: z.string().describe("Region name"),
                }),
              )
              .describe("Regions"),
            eventTypes: z
              .array(
                z.object({
                  eventTypeId: z.number().describe("Event type ID"),
                  eventTypeName: z.string().describe("Event type name"),
                  eventCategory: z
                    .enum(EventCategory)
                    .describe("Event category"),
                }),
              )
              .describe("Event types"),
            eventTagIds: z.array(z.number()).describe("Event tag IDs"),
            location: z.string().nullable().describe("Location"),
          }),
        ),
        totalCount: z.number().describe("Total number of events"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      // resolvePagination already bounds the "omit both params"
      // branch to a single default-sized page for every caller, so an
      // anonymous caller reaching this endpoint can no longer scrape
      // the whole table in one request — no anonymous-specific override
      // needed here (unlike isActive/isPrivate filtering, which still is).
      const { limit, offset, usePagination } = resolvePagination({
        pageSize: input?.pageSize,
        pageIndex: input?.pageIndex,
        defaultPageSize: 10,
      });

      // Resolve editable org IDs for "onlyMine" filter
      const editableResult = await resolveEditableOrgIds({
        ctx,
        onlyMine: input?.onlyMine,
      });

      // If user has no access, return empty result
      if (editableResult === null) {
        return { events: [], totalCount: 0 };
      }

      const { editableOrgIds, isNationAdmin } = editableResult;

      const isAnonymousAll = !ctx.session?.user;
      if (isAnonymousAll) void logIfOrgTreeExceedsMaxDepth(ctx.db);
      const where = buildEventWhereClause({
        input,
        editableOrgIds,
        isNationAdmin,
        isAnonymous: isAnonymousAll,
      });

      const sortedColumns = input?.sorting?.map((sorting) => {
        const direction = sorting.desc ? desc : asc;
        switch (sorting.id) {
          case "regions":
            return direction(sql`min(${allRegionOrg.name})`);
          case "parent":
            return direction(parentOrg.name);
          case "status":
            return direction(schema.events.isActive);
          case "dayOfWeek":
            return direction(schema.events.dayOfWeek);
          case "created":
            return direction(schema.events.created);
          default:
            return direction(schema.events.id);
        }
      }) ?? [desc(schema.events.id)];

      // Break tied sort values so rows cannot repeat or vanish between pages.
      sortedColumns.push(asc(schema.events.id));

      const select = {
        id: schema.events.id,
        name: schema.events.name,
        description: schema.events.description,
        isActive: schema.events.isActive,
        isPrivate: schema.events.isPrivate,
        highlight: schema.events.highlight,
        parent: parentOrg.name,
        locationId: schema.events.locationId,
        startDate: schema.events.startDate,
        dayOfWeek: schema.events.dayOfWeek,
        startTime: schema.events.startTime,
        endTime: schema.events.endTime,
        email: schema.events.email,
        created: schema.events.created,
        locationName: schema.locations.name,
        locationAddress: schema.locations.addressStreet,
        locationAddress2: schema.locations.addressStreet2,
        locationCity: schema.locations.addressCity,
        locationState: schema.locations.addressState,
        locationZip: schema.locations.addressZip,
        parents: sql<{ parentId: number; parentName: string }[]>`COALESCE(
        json_agg(
          DISTINCT jsonb_build_object(
            'parentId', ${parentOrg.id}, 
            'parentName', ${parentOrg.name}
          )
        ) 
        FILTER (
          WHERE ${parentOrg.id} IS NOT NULL
        ), 
        '[]'
      )`,
        regions: sql<{ regionId: number; regionName: string }[]>`COALESCE(
          json_agg(
            DISTINCT jsonb_build_object(
              'regionId', ${allRegionOrg.id},
              'regionName', ${allRegionOrg.name}
            )
          ) 
          FILTER (
            WHERE ${allRegionOrg.id} IS NOT NULL
          ), 
          '[]'
        )`,
        eventTypes: sql<
          {
            eventTypeId: number;
            eventTypeName: string;
            eventCategory: EventCategory;
          }[]
        >`COALESCE(
            json_agg(
              DISTINCT jsonb_build_object(
                'eventTypeId', ${schema.eventTypes.id},
                'eventTypeName', ${schema.eventTypes.name},
                'eventCategory', ${schema.eventTypes.eventCategory}
              )
            )
            FILTER (
              WHERE ${schema.eventTypes.id} IS NOT NULL
            ),
            '[]'
          )`,
        eventTagIds: sql<number[]>`COALESCE(
          ARRAY(SELECT ${schema.eventTagsXEvents.eventTagId}
            FROM ${schema.eventTagsXEvents}
            WHERE ${schema.eventTagsXEvents.eventId} = ${schema.events.id}),
          ARRAY[]::integer[]
        )`,
      };

      const totalCount = await getEventCount({
        db: ctx.db,
        where,
        isAnonymous: isAnonymousAll,
      });

      // Build the full query with select, joins, and groupBy
      const query = ctx.db
        .select(select)
        .from(schema.events)
        // Must be a LEFT JOIN so events without a location still appear in admin lists.
        .leftJoin(
          schema.locations,
          eq(schema.locations.id, schema.events.locationId),
        )
        .leftJoin(
          parentOrg,
          and(
            eq(parentOrg.orgType, "ao"),
            eq(parentOrg.id, schema.events.orgId),
          ),
        )
        .leftJoin(
          regionOrg,
          and(
            eq(regionOrg.orgType, "region"),
            or(
              eq(regionOrg.id, schema.locations.orgId),
              eq(regionOrg.id, schema.events.orgId),
              eq(regionOrg.id, parentOrg.parentId),
            ),
          ),
        )
        .leftJoin(
          // Keep all associations even when regionOrg is narrowed by filters.
          allRegionOrg,
          and(
            eq(allRegionOrg.orgType, "region"),
            or(
              eq(allRegionOrg.id, schema.locations.orgId),
              eq(allRegionOrg.id, schema.events.orgId),
              eq(allRegionOrg.id, parentOrg.parentId),
            ),
          ),
        )
        .leftJoin(
          schema.eventsXEventTypes,
          eq(schema.eventsXEventTypes.eventId, schema.events.id),
        )
        .leftJoin(
          schema.eventTypes,
          and(
            eq(schema.eventTypes.id, schema.eventsXEventTypes.eventTypeId),
            isAnonymousAll
              ? orgAndAncestorsAreActive(schema.eventTypes.specificOrgId)
              : undefined,
          ),
        )
        .where(where)
        .groupBy(
          schema.events.id,
          parentOrg.id,
          schema.locations.name,
          schema.locations.addressStreet,
          schema.locations.addressStreet2,
          schema.locations.addressCity,
          schema.locations.addressState,
          schema.locations.addressZip,
        );

      const events = usePagination
        ? await withPagination(query.$dynamic(), sortedColumns, offset, limit)
        : await query.orderBy(...sortedColumns).limit(limit);

      const eventsWithLocation = events.map((event) => ({
        ...event,
        location: getFullAddress(event),
        // publicReadProcedure lets an anonymous caller reach this endpoint
        // an event's contact email isn't part of the map's own
        // public browse payload, so don't let it leak here either.
        email: isAnonymousAll ? null : event.email,
      }));

      return { events: eventsWithLocation, totalCount };
    }),
  count: protectedProcedure
    .input(eventFilterSchema.optional())
    .route({
      method: "GET",
      path: "/count",
      tags: ["event"],
      summary: "Count events",
      description:
        "Get the total count of events matching the given filters. Useful for determining pagination requirements.",
    })
    .output(
      z.object({
        count: z.number().describe("Total number of events"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      // Resolve editable org IDs for "onlyMine" filter
      const editableResult = await resolveEditableOrgIds({
        ctx,
        onlyMine: input?.onlyMine,
      });

      // If user has no access, return zero count
      if (editableResult === null) {
        return { count: 0 };
      }

      const { editableOrgIds, isNationAdmin } = editableResult;

      const where = buildEventWhereClause({
        input,
        editableOrgIds,
        isNationAdmin,
        // protectedProcedure: always an authenticated caller.
        isAnonymous: false,
      });

      const count = await getEventCount({
        db: ctx.db,
        where,
        isAnonymous: false,
      });

      return { count };
    }),
  byId: publicReadProcedure
    .input(
      z.object({
        id: z.coerce.number().describe("The unique identifier of the event"),
      }),
    )
    .route({
      method: "GET",
      path: "/id/{id}",
      tags: ["event"],
      summary: "Get event by ID",
      description:
        "Retrieve detailed information about a specific event including location, schedule, and associated organizations",
    })
    .output(
      z.object({
        event: z
          .object({
            id: z.number().describe("Event ID"),
            name: z.string().describe("Event name"),
            description: z.string().nullable().describe("Event description"),
            isActive: z.boolean().describe("Whether the event is active"),
            location: z.string().nullable().describe("Location"),
            locationId: z.number().nullable().describe("Location ID"),
            startDate: z.string().nullable().describe("Event start date"),
            endDate: z.string().nullable().describe("Event end date"),
            dayOfWeek: z
              .enum(DayOfWeek)
              .nullable()
              .describe("Event day of week"),
            startTime: z.string().nullable().describe("Event start time"),
            endTime: z.string().nullable().describe("Event end time"),
            email: z.string().nullable().describe("Event email"),
            highlight: z.boolean().describe("Whether the event is highlighted"),
            created: z.string().describe("Event creation date"),
            meta: z
              .record(z.string(), z.unknown())
              .nullable()
              .describe("Event metadata"),
            isPrivate: z.boolean().describe("Whether the event is private"),
            aos: z
              .array(
                z.object({
                  aoId: z.number().describe("Parent organization ID"),
                  aoName: z.string().describe("Parent organization name"),
                }),
              )
              .describe("Parent organizations"),
            regions: z
              .array(
                z.object({
                  regionId: z.number().describe("Region ID"),
                  regionName: z.string().describe("Region name"),
                }),
              )
              .describe("Regions"),
            eventTypes: z
              .array(
                z.object({
                  eventTypeId: z.number().describe("Event type ID"),
                  eventTypeName: z.string().describe("Event type name"),
                }),
              )
              .describe("Event types"),
            eventTagIds: z.array(z.number()).describe("Event tag IDs"),
          })
          .nullable()
          .describe("The event"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const regionOrg = aliasedTable(schema.orgs, "region_org");
      const aoOrg = aliasedTable(schema.orgs, "ao_org");
      const isAnonymousById = !ctx.session?.user;
      if (isAnonymousById) void logIfOrgTreeExceedsMaxDepth(ctx.db);
      const [event] = await ctx.db
        .select({
          id: schema.events.id,
          name: schema.events.name,
          description: schema.events.description,
          isActive: schema.events.isActive,
          location: aoOrg.name,
          locationId: schema.events.locationId,
          locationIsActive: schema.locations.isActive,
          startDate: schema.events.startDate,
          endDate: schema.events.endDate,
          dayOfWeek: schema.events.dayOfWeek,
          startTime: schema.events.startTime,
          endTime: schema.events.endTime,
          email: schema.events.email,
          highlight: schema.events.highlight,
          created: schema.events.created,
          meta: schema.events.meta,
          isPrivate: schema.events.isPrivate,
          aos: sql<{ aoId: number; aoName: string }[]>`COALESCE(
            json_agg(
              DISTINCT jsonb_build_object(
                'aoId', ${aoOrg.id}, 
                'aoName', ${aoOrg.name}
              )
            ) 
            FILTER (
              WHERE ${aoOrg.id} IS NOT NULL
            ), 
            '[]'
          )`,
          regions: sql<{ regionId: number; regionName: string }[]>`COALESCE(
            json_agg(
              DISTINCT jsonb_build_object(
                'regionId', ${regionOrg.id}, 
                'regionName', ${regionOrg.name}
              )
            ) 
            FILTER (
              WHERE ${regionOrg.id} IS NOT NULL
            ), 
            '[]'
          )`,
          eventTypes: sql<
            { eventTypeId: number; eventTypeName: string }[]
          >`COALESCE(
            json_agg(
              DISTINCT jsonb_build_object(
                'eventTypeId', ${schema.eventTypes.id},
                'eventTypeName', ${schema.eventTypes.name}
              )
            )
            FILTER (
              WHERE ${schema.eventTypes.id} IS NOT NULL
            ),
            '[]'
          )`,
          eventTagIds: sql<number[]>`COALESCE(
            ARRAY(SELECT ${schema.eventTagsXEvents.eventTagId}
              FROM ${schema.eventTagsXEvents}
              WHERE ${schema.eventTagsXEvents.eventId} = ${schema.events.id}),
            ARRAY[]::integer[]
          )`,
        })
        .from(schema.events)
        .leftJoin(
          schema.locations,
          eq(schema.locations.id, schema.events.locationId),
        )
        .leftJoin(
          aoOrg,
          and(eq(aoOrg.orgType, "ao"), eq(aoOrg.id, schema.events.orgId)),
        )
        .leftJoin(
          regionOrg,
          and(
            eq(regionOrg.orgType, "region"),
            or(
              eq(regionOrg.id, schema.locations.orgId),
              eq(regionOrg.id, schema.events.orgId),
              eq(regionOrg.id, aoOrg.parentId),
            ),
          ),
        )
        .leftJoin(
          schema.eventsXEventTypes,
          eq(schema.eventsXEventTypes.eventId, schema.events.id),
        )
        .leftJoin(
          schema.eventTypes,
          and(
            eq(schema.eventTypes.id, schema.eventsXEventTypes.eventTypeId),
            isAnonymousById
              ? orgAndAncestorsAreActive(schema.eventTypes.specificOrgId)
              : undefined,
          ),
        )
        .where(
          and(
            eq(schema.events.id, input.id),
            isAnonymousById
              ? orgAndAncestorsAreActive(schema.events.orgId)
              : undefined,
          ),
        )
        .groupBy(schema.events.id, aoOrg.id, regionOrg.id, schema.locations.id);

      // SQL already checks the event's org chain for anonymous callers.
      // Also hide private, inactive, and soft-deleted-location event details
      // from anonymous callers, matching `all` and eventIdToRegionNameLookup.
      if (
        isAnonymousById &&
        (event?.isPrivate ||
          event?.isActive === false ||
          (event?.locationId && event.locationIsActive === false))
      ) {
        return { event: null };
      }

      // email/meta aren't part of the map's own public event payload;
      // locationIsActive is only here to compute the anonymous clamp above.
      if (!event) {
        return { event: null };
      }
      const { locationIsActive: _locationIsActive, ...eventFields } = event;
      return {
        event: {
          ...eventFields,
          email: isAnonymousById ? null : event.email,
          meta: isAnonymousById ? null : event.meta,
        },
      };
    }),
  crupdate: editorProcedure
    .input(EventCrupdateSchema)
    .route({
      method: "POST",
      path: "/",
      tags: ["event"],
      summary: "Create or update event",
      description:
        "Create a new event or update an existing one. Requires editor role for the event's organization; deactivating an active event requires admin role. Events are associated with locations and can have multiple event types. When creating or updating an event, future instances will be automatically created or updated based on the event's recurrence pattern. Changes to series events will cascade to future instances.",
    })
    .output(
      z.object({
        event: z
          .object({
            id: z.number().describe("Event ID"),
            orgId: z.number().describe("Organization ID"),
            locationId: z.number().nullable().describe("Location ID"),
            seriesId: z.number().nullable().describe("Series ID"),
            isActive: z.boolean().describe("Whether the event is active"),
            highlight: z.boolean().describe("Whether the event is highlighted"),
            startDate: z.string().describe("Event start date"),
            endDate: z.string().nullable().describe("Event end date"),
            startTime: z.string().nullable().describe("Event start time"),
            endTime: z.string().nullable().describe("Event end time"),
            dayOfWeek: z.enum(DayOfWeek).nullable().describe("Day of week"),
            name: z.string().describe("Event name"),
            description: z.string().nullable().describe("Event description"),
            recurrencePattern: z
              .enum(EventCadence)
              .nullable()
              .describe("Recurrence pattern"),
            recurrenceInterval: z
              .number()
              .nullable()
              .describe("Recurrence interval"),
            indexWithinInterval: z
              .number()
              .nullable()
              .describe("Index within interval"),
            meta: z
              .record(z.string(), z.unknown())
              .nullable()
              .describe("Event metadata"),
            isPrivate: z.boolean().describe("Whether the event is private"),
            created: z.string().describe("Date the event was created"),
            updated: z.string().describe("Date the event was last updated"),
            email: z.string().nullable().describe("Event contact email"),
          })
          .nullable()
          .describe("The created or updated event"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const [existingEvent] = input.id
        ? await ctx.db
            .select()
            .from(schema.events)
            .where(eq(schema.events.id, input.id))
        : [];

      if (!input.aoId) {
        throw new ORPCError("BAD_REQUEST", {
          message: "AO ID is required",
        });
      }
      const { eventTypeIds, eventTagIds, meta, ...eventData } = input;
      const normalizedEventTagIds =
        eventTagIds === undefined ? undefined : [...new Set(eventTagIds)];
      const mapSeed =
        typeof meta?.mapSeed === "boolean" ? meta.mapSeed : undefined;
      const eventToUpdate: typeof schema.events.$inferInsert = {
        ...eventData,
        orgId: input.aoId,
        ...(meta === undefined
          ? {}
          : {
              meta: meta
                ? {
                    ...meta,
                    mapSeed,
                    eventTypeId: undefined, // Remove eventTypeId from meta since we handle it in join table
                  }
                : null,
            }),
      };

      const {
        result,
        destinationRegionId,
        movedAcrossRegions,
        shouldNotifyFirstEventForRegion,
      } = await ctx.db.transaction(async (tx) => {
        const transactionDb = tx as unknown as AppDb;
        const transactionContext: Context = { ...ctx, db: transactionDb };
        const lockedAoIds = [
          ...new Set(
            [existingEvent?.orgId, input.aoId].filter(
              (id): id is number => id != null,
            ),
          ),
        ].sort((a, b) => a - b);
        const lockedAos = await transactionDb
          .select({ id: schema.orgs.id, parentId: schema.orgs.parentId })
          .from(schema.orgs)
          .where(inArray(schema.orgs.id, lockedAoIds))
          .orderBy(asc(schema.orgs.id))
          .for("no key update");
        const [transactionExistingEvent] = input.id
          ? await transactionDb
              .select()
              .from(schema.events)
              .where(eq(schema.events.id, input.id))
              .for("update")
          : [];
        if (
          transactionExistingEvent &&
          transactionExistingEvent.orgId !== existingEvent?.orgId
        ) {
          throw new ORPCError("CONFLICT", {
            message: "Event was modified concurrently; reload and retry",
          });
        }

        // Authorization and scope checks use the locked event placement and AO
        // hierarchy, so a concurrent event/AO move cannot invalidate them.
        await requireEditorOnRescope({
          ctx: transactionContext,
          currentOrgId: transactionExistingEvent?.orgId,
          targetOrgId: input.aoId,
          entity: "Event",
        });
        await assertEventRefsInScope({
          ctx: transactionContext,
          aoId: input.aoId,
          existingEvent: transactionExistingEvent,
          locationId: input.locationId,
          eventTypeIds: input.eventTypeIds,
        });

        const previousRegionId = lockedAos.find(
          ({ id }) => id === transactionExistingEvent?.orgId,
        )?.parentId;
        const destinationRegionId =
          lockedAos.find(({ id }) => id === input.aoId)?.parentId ?? undefined;
        const movedAcrossRegions =
          transactionExistingEvent !== undefined &&
          destinationRegionId != null &&
          previousRegionId !== destinationRegionId;

        const isDeactivationTransition =
          transactionExistingEvent?.isActive === true && !input.isActive;
        const isStatusTransition =
          transactionExistingEvent !== undefined &&
          transactionExistingEvent.isActive !== input.isActive;

        if (isDeactivationTransition) {
          const adminRoleCheck = await checkHasRoleOnOrg({
            orgId: transactionExistingEvent.orgId,
            session: ctx.session,
            db: transactionDb,
            roleName: "admin",
          });
          if (!adminRoleCheck.success) {
            throw new ORPCError("UNAUTHORIZED", {
              message: "You are not authorized to deactivate this Event",
            });
          }
        }

        if (transactionExistingEvent?.dayOfWeek && input.dayOfWeek === null) {
          throw new ORPCError("BAD_REQUEST", {
            message:
              "An existing event series cannot be converted to a one-off",
          });
        }

        // A stored NULL cadence is weekly, so compare defaulted values or every
        // legacy row would look like its schedule changed. Fields the caller
        // left out keep their stored value.
        const storedRecurrence =
          transactionExistingEvent &&
          defaultRecurrence(transactionExistingEvent);
        const recurrence = defaultRecurrence({
          recurrencePattern:
            input.recurrencePattern !== undefined
              ? input.recurrencePattern
              : transactionExistingEvent?.recurrencePattern,
          recurrenceInterval:
            input.recurrenceInterval !== undefined
              ? input.recurrenceInterval
              : transactionExistingEvent?.recurrenceInterval,
        });

        const structuralScheduleChanged =
          transactionExistingEvent !== undefined &&
          ((input.dayOfWeek !== undefined &&
            input.dayOfWeek !== transactionExistingEvent.dayOfWeek) ||
            recurrence.recurrencePattern !==
              storedRecurrence?.recurrencePattern ||
            recurrence.recurrenceInterval !==
              storedRecurrence.recurrenceInterval ||
            (input.indexWithinInterval !== undefined &&
              input.indexWithinInterval !==
                transactionExistingEvent.indexWithinInterval) ||
            input.startDate !== transactionExistingEvent.startDate ||
            (input.endDate !== undefined &&
              input.endDate !== transactionExistingEvent.endDate));

        if (
          isStatusTransition &&
          transactionExistingEvent.dayOfWeek &&
          structuralScheduleChanged
        ) {
          throw new ORPCError("BAD_REQUEST", {
            message:
              "An existing event series cannot change its schedule during a status transition",
          });
        }

        Object.assign(eventToUpdate, recurrence);

        const [result] = await transactionDb
          .insert(schema.events)
          .values(eventToUpdate)
          .onConflictDoUpdate({
            target: [schema.events.id],
            set: eventToUpdate,
          })
          .returning();

        if (!result) {
          throw new ORPCError("INTERNAL_SERVER_ERROR", {
            message: "Failed to create/update event",
          });
        }

        if (normalizedEventTagIds !== undefined) {
          const [destinationOrg] = await transactionDb
            .select({ parentId: schema.orgs.parentId })
            .from(schema.orgs)
            .where(eq(schema.orgs.id, result.orgId));
          const availableTags = await transactionDb
            .select({ id: schema.eventTags.id })
            .from(schema.eventTags)
            .where(
              and(
                inArray(schema.eventTags.id, normalizedEventTagIds),
                eq(schema.eventTags.isActive, true),
                or(
                  isNull(schema.eventTags.specificOrgId),
                  eq(schema.eventTags.specificOrgId, result.orgId),
                  destinationOrg?.parentId
                    ? eq(
                        schema.eventTags.specificOrgId,
                        destinationOrg.parentId,
                      )
                    : undefined,
                ),
              ),
            );

          if (availableTags.length !== normalizedEventTagIds.length) {
            throw new ORPCError("BAD_REQUEST", {
              message: "Invalid event tags",
            });
          }
        }

        const effectiveEventTagIds =
          normalizedEventTagIds === undefined && transactionExistingEvent
            ? (
                await transactionDb
                  .select({ eventTagId: schema.eventTagsXEvents.eventTagId })
                  .from(schema.eventTagsXEvents)
                  .where(eq(schema.eventTagsXEvents.eventId, result.id))
              ).map(({ eventTagId }) => eventTagId)
            : normalizedEventTagIds;

        let eventTypesChanged = false;
        if (transactionExistingEvent) {
          const existingEventTypes = await transactionDb
            .select({ eventTypeId: schema.eventsXEventTypes.eventTypeId })
            .from(schema.eventsXEventTypes)
            .where(eq(schema.eventsXEventTypes.eventId, result.id));
          const existingIds = existingEventTypes
            .map(({ eventTypeId }) => eventTypeId)
            .sort((a, b) => a - b);
          const updatedIds = [...eventTypeIds].sort((a, b) => a - b);
          eventTypesChanged =
            existingIds.length !== updatedIds.length ||
            existingIds.some((id, index) => id !== updatedIds[index]);
        }

        let eventTagsChanged = false;
        if (normalizedEventTagIds !== undefined && transactionExistingEvent) {
          const existingEventTags = await transactionDb
            .select({ eventTagId: schema.eventTagsXEvents.eventTagId })
            .from(schema.eventTagsXEvents)
            .where(eq(schema.eventTagsXEvents.eventId, result.id));
          const existingIds = existingEventTags
            .map(({ eventTagId }) => eventTagId)
            .sort((a, b) => a - b);
          const updatedIds = [...normalizedEventTagIds].sort((a, b) => a - b);
          eventTagsChanged =
            existingIds.length !== updatedIds.length ||
            existingIds.some((id, index) => id !== updatedIds[index]);
        }

        // Handle event type in join table
        await transactionDb
          .delete(schema.eventsXEventTypes)
          .where(eq(schema.eventsXEventTypes.eventId, result.id));

        await transactionDb.insert(schema.eventsXEventTypes).values(
          eventTypeIds.map((eventTypeId: number) => ({
            eventId: result.id,
            eventTypeId,
          })),
        );

        if (normalizedEventTagIds !== undefined) {
          await transactionDb
            .delete(schema.eventTagsXEvents)
            .where(eq(schema.eventTagsXEvents.eventId, result.id));
          if (normalizedEventTagIds.length > 0) {
            await transactionDb.insert(schema.eventTagsXEvents).values(
              normalizedEventTagIds.map((eventTagId) => ({
                eventId: result.id,
                eventTagId,
              })),
            );
          }
        }

        // Handle event instance cascade operations for series (events with a weekday).
        // crupdate defaults the cadence above, so it is never null here.
        if (result.dayOfWeek || transactionExistingEvent?.dayOfWeek) {
          const {
            isStructuralChange,
            createEventInstancesForSeries,
            updateFutureInstances,
            recreateFutureInstances,
            softDeleteFutureInstancesForSeries,
            reactivateFutureInstancesForSeries,
          } = await import("../lib/cascade-service");

          // Build series data for cascade operations
          const seriesData = {
            id: result.id,
            orgId: result.orgId,
            locationId: result.locationId,
            name: result.name,
            description: result.description,
            startDate: result.startDate,
            endDate: result.endDate,
            startTime: result.startTime,
            endTime: result.endTime,
            dayOfWeek: result.dayOfWeek,
            recurrencePattern: result.recurrencePattern,
            recurrenceInterval: result.recurrenceInterval,
            indexWithinInterval: result.indexWithinInterval,
            isActive: result.isActive,
            isPrivate: result.isPrivate,
            highlight: result.highlight,
            meta: result.meta,
            eventTypeIds: eventTypeIds,
            // Use the effective tags for every cascade path. This preserves
            // tags when a non-series event is converted to a series and when
            // an update omits eventTagIds.
            eventTagIds: effectiveEventTagIds,
          };

          if (isStatusTransition) {
            // Existing-series status transitions never recreate the schedule;
            // converting a one-off to a series creates its first schedule.
            // Deactivation still closes the old schedule if the event becomes
            // a one-off. Reactivation must not revive an obsolete schedule.
            if (
              isDeactivationTransition &&
              (transactionExistingEvent.dayOfWeek || result.dayOfWeek)
            ) {
              await softDeleteFutureInstancesForSeries(
                transactionDb,
                result.id,
              );
            } else if (!isDeactivationTransition && result.dayOfWeek) {
              if (!transactionExistingEvent.dayOfWeek) {
                // An existing one-off becoming a series is a new schedule,
                // unlike reactivating an existing series.
                await createEventInstancesForSeries(
                  transactionDb,
                  seriesData,
                  4,
                  seriesData.startDate,
                );
              } else {
                await reactivateFutureInstancesForSeries(
                  transactionDb,
                  result.id,
                );
              }
            }

            if (result.dayOfWeek && transactionExistingEvent.dayOfWeek) {
              const instanceUpdateFields = (
                [
                  "locationId",
                  "startTime",
                  "endTime",
                  "isPrivate",
                  "meta",
                  "description",
                  "highlight",
                  "name",
                  "orgId",
                ] as (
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
                  | "eventTagIds"
                )[]
              ).filter((field) => {
                const key = field as keyof typeof result;
                return field === "meta"
                  ? !isDeepStrictEqual(
                      result.meta,
                      transactionExistingEvent.meta,
                    )
                  : result[key] !== transactionExistingEvent[key];
              });
              if (eventTypesChanged) {
                instanceUpdateFields.push("eventTypeIds");
              }
              if (eventTagsChanged) {
                instanceUpdateFields.push("eventTagIds");
              }
              if (instanceUpdateFields.length > 0) {
                await updateFutureInstances(
                  transactionDb,
                  {
                    ...seriesData,
                    eventTagIds:
                      normalizedEventTagIds === undefined
                        ? undefined
                        : effectiveEventTagIds,
                  },
                  undefined,
                  {
                    fields: instanceUpdateFields,
                    previous: transactionExistingEvent,
                  },
                );
              }
            }
          } else if (!transactionExistingEvent) {
            // New series: create event instances from series start date
            await createEventInstancesForSeries(
              transactionDb,
              seriesData,
              4,
              seriesData.startDate,
            );
          } else if (transactionExistingEvent.dayOfWeek) {
            // Existing series: check for structural changes
            const existingSeriesData = {
              dayOfWeek: transactionExistingEvent.dayOfWeek,
              ...storedRecurrence,
              indexWithinInterval: transactionExistingEvent.indexWithinInterval,
              startDate: transactionExistingEvent.startDate,
              endDate: transactionExistingEvent.endDate,
            };

            const updatedSeriesData = {
              dayOfWeek: result.dayOfWeek,
              recurrencePattern: result.recurrencePattern,
              recurrenceInterval: result.recurrenceInterval,
              indexWithinInterval: result.indexWithinInterval,
              startDate: result.startDate,
              endDate: result.endDate,
            };

            if (isStructuralChange(existingSeriesData, updatedSeriesData)) {
              // Structural change: delete and recreate future instances
              await recreateFutureInstances(transactionDb, {
                ...seriesData,
              });
            } else {
              // Non-structural change: update future instances in place,
              // preserving differing overridable fields on marked exceptions.
              await updateFutureInstances(
                transactionDb,
                {
                  ...seriesData,
                  // An omitted tag field must not overwrite per-instance
                  // overrides during an in-place series update.
                  eventTagIds:
                    normalizedEventTagIds === undefined
                      ? undefined
                      : effectiveEventTagIds,
                },
                undefined,
                { previous: transactionExistingEvent },
              );
            }
          } else {
            // Converting a non-series event to a series: create instances from series start date
            await createEventInstancesForSeries(
              transactionDb,
              seriesData,
              4,
              seriesData.startDate,
            );
          }
        }

        return {
          result,
          destinationRegionId,
          movedAcrossRegions,
          shouldNotifyFirstEventForRegion:
            !transactionExistingEvent && Boolean(result.dayOfWeek),
        };
      });

      // Notify only after the transaction commits.
      if (shouldNotifyFirstEventForRegion) {
        const notificationTask = import("../lib/first-event-service")
          .then(({ maybeNotifyFirstEventForRegion }) =>
            maybeNotifyFirstEventForRegion(
              ctx.db,
              result.orgId,
              destinationRegionId,
            ),
          )
          .catch((err: unknown) =>
            logError(
              "api.event.first_event_notify_failed",
              { orgId: result.orgId, eventId: result.id },
              err,
            ),
          );
        pendingRegionNotificationTasks.add(notificationTask);
        void notificationTask.finally(() =>
          pendingRegionNotificationTasks.delete(notificationTask),
        );
      }
      if (existingEvent && movedAcrossRegions && destinationRegionId != null) {
        // Keep every notification-only operation detached from the committed update.
        const notificationTask = import("../lib/first-event-service")
          .then(({ maybeNotifyRegionInABox }) =>
            maybeNotifyRegionInABox(ctx.db, destinationRegionId),
          )
          .catch((err: unknown) =>
            logError(
              "api.event.region_in_a_box_notify_failed",
              { regionId: destinationRegionId, eventId: result.id },
              err,
            ),
          );
        pendingRegionNotificationTasks.add(notificationTask);
        void notificationTask.finally(() =>
          pendingRegionNotificationTasks.delete(notificationTask),
        );
      }
      notifyMapDataChange({
        type: input.id ? "event.updated" : "event.created",
        eventId: result.id,
      });

      return { event: result };
    }),
  eventIdToRegionNameLookup: publicReadProcedure
    .route({
      method: "GET",
      path: "/event-id-to-region-name-lookup",
      tags: ["event"],
      summary: "Event to region lookup",
      description: "Get a mapping of event IDs to their region names",
    })
    .output(
      z.object({
        lookup: z
          .record(z.string(), z.string())
          .describe("Mapping of event IDs to region names"),
      }),
    )
    .handler(async ({ context: ctx }) => {
      const isAnonymous = !ctx.session?.user;
      if (isAnonymous) void logIfOrgTreeExceedsMaxDepth(ctx.db);
      const result = await ctx.db
        .select({
          eventId: schema.events.id,
          regionName: regionOrg.name,
        })
        .from(schema.events)
        .leftJoin(parentOrg, eq(schema.events.orgId, parentOrg.id))
        .leftJoin(
          regionOrg,
          or(
            and(
              eq(schema.events.orgId, regionOrg.id),
              eq(regionOrg.orgType, "region"),
            ),
            and(
              eq(parentOrg.orgType, "ao"),
              eq(parentOrg.parentId, regionOrg.id),
              eq(regionOrg.orgType, "region"),
            ),
          ),
        )
        .leftJoin(
          schema.locations,
          eq(schema.locations.id, schema.events.locationId),
        )
        // publicReadProcedure lets an anonymous caller reach this endpoint
        // don't leak a private OR inactive event's ID (even bare,
        // with no other fields) to a caller with no session at all.
        // location.delete only soft-deletes the location and leaves its
        // events untouched, so an event at a deleted location must be
        // hidden here too, same as buildEventWhereClause.
        .where(
          isAnonymous
            ? and(
                eq(schema.events.isPrivate, false),
                eq(schema.events.isActive, true),
                orgAndAncestorsAreActive(schema.events.orgId),
                or(
                  isNull(schema.events.locationId),
                  eq(schema.locations.isActive, true),
                ),
              )
            : undefined,
        )
        .groupBy(schema.events.id, regionOrg.id);

      const lookup = result.reduce(
        (acc, curr) => {
          if (curr.regionName) {
            acc[curr.eventId] = curr.regionName;
          }
          return acc;
        },
        {} as Record<number, string>,
      );

      return { lookup };
    }),
  delete: editorProcedure
    .input(
      z.object({
        id: z.coerce
          .number()
          .describe("The unique identifier of the event to delete"),
      }),
    )
    .output(
      z.object({
        eventId: z.coerce
          .number()
          .describe("The unique identifier of the event that was deleted"),
      }),
    )
    .route({
      method: "DELETE",
      path: "/delete/{id}",
      tags: ["event"],
      summary: "Delete event",
      description:
        "Soft delete an event by marking it as inactive. The event will no longer appear on the map but the data is preserved. Future instances of this series event will also be soft deleted.",
    })
    .handler(async ({ context: ctx, input }) => {
      const [event] = await ctx.db
        .select()
        .from(schema.events)
        .where(eq(schema.events.id, input.id));
      if (!event) {
        throw new ORPCError("NOT_FOUND", {
          message: "Event not found",
        });
      }

      const roleCheckResult = await checkHasRoleOnOrg({
        orgId: event.orgId,
        session: ctx.session,
        db: ctx.db,
        roleName: "admin",
      });
      if (!roleCheckResult.success) {
        throw new ORPCError("UNAUTHORIZED", {
          message: "You are not authorized to delete this Event",
        });
      }
      await ctx.db.transaction(async (tx) => {
        await tx
          .update(schema.events)
          .set({ isActive: false })
          .where(
            and(
              eq(schema.events.id, input.id),
              eq(schema.events.isActive, true),
            ),
          );

        const { softDeleteFutureInstancesForSeries } =
          await import("../lib/cascade-service");
        await softDeleteFutureInstancesForSeries(tx, input.id);
      });

      // Notify webhooks and invalidate cache about the event deletion
      notifyMapDataChange({ type: "event.deleted", eventId: input.id });

      return { eventId: input.id };
    }),
};
