import { ORPCError } from "@orpc/server";
import { z } from "zod";

import type { SQL } from "@acme/db";
import {
  aliasedTable,
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gte,
  ilike,
  inArray,
  isNull,
  lte,
  notExists,
  or,
  schema,
  sql,
} from "@acme/db";
import { backblastDismissals } from "@acme/db/schema/schema";
import { SeriesException } from "@acme/shared/app/enums";
import {
  arrayOrSingle,
  getFullAddress,
  queryBooleanSchema,
} from "@acme/shared/app/functions";
import { Permission } from "@acme/shared/app/permissions";

import { checkHasRoleOnOrg } from "../check-has-role-on-org";
import { captureEventWeather, saveBackblast } from "../lib/backblast";
import { reassignEventInstances } from "../lib/event-instance-reassign";
import { paginationFields, resolvePagination } from "../lib/pagination";
import { guardVenueWrite, isUpcoming } from "../lib/venue-guard";
import {
  canRestoreWorkout,
  checkWorkoutDate,
  lockSchedules,
  originalSlot,
} from "../lib/workout-placement";
import { logWarn } from "../logger";
import { orgAndAncestorsAreActive } from "../org-activity";
import { logIfOrgTreeExceedsMaxDepth } from "../org-tree";
import type { Context } from "../shared";
import {
  editorProcedure,
  permissionProcedure,
  protectedProcedure,
  publicReadProcedure,
} from "../shared";
import { withPagination } from "../with-pagination";

const booleanStringSchema = z
  .union([z.boolean(), z.enum(["true", "false"])])
  .transform((value) => value === true || value === "true");

type SlackChannelSource =
  | "event_instance_meta"
  | "region_settings"
  | "region_settings_misconfigured"
  | "ao_org_meta"
  | "none";

interface SlackChannelContext {
  channelId: string | null;
  source: SlackChannelSource;
}

const getNonEmptySlackChannelId = (meta: unknown): string | null => {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
    return null;
  }

  const channelId = (meta as Record<string, unknown>).slack_channel_id;
  return typeof channelId === "string" && channelId.trim().length > 0
    ? channelId.trim()
    : null;
};

type SpecifiedDestinationChannelResolution =
  | { status: "not_configured" }
  | { status: "configured"; channelId: string }
  | { status: "misconfigured" };

const getSpecifiedDestinationChannelId = (
  settings: unknown,
  kind: "preblast" | "backblast",
): SpecifiedDestinationChannelResolution => {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    return { status: "not_configured" };
  }

  const settingsRecord = settings as Record<string, unknown>;
  const destinationKey = `default_${kind}_destination`;
  const channelKey = `${kind}_destination_channel`;

  if (settingsRecord[destinationKey] !== "specified_channel") {
    return { status: "not_configured" };
  }

  const channelId = settingsRecord[channelKey];
  if (typeof channelId === "string" && channelId.trim().length > 0) {
    return { status: "configured", channelId: channelId.trim() };
  }

  return { status: "misconfigured" };
};

const resolveSlackChannel = ({
  eventInstanceChannelId,
  regionSettings,
  aoChannelId,
  kind,
}: {
  eventInstanceChannelId: string | null;
  regionSettings: unknown;
  aoChannelId: string | null;
  kind: "preblast" | "backblast";
}): SlackChannelContext => {
  if (eventInstanceChannelId) {
    return { channelId: eventInstanceChannelId, source: "event_instance_meta" };
  }

  const regionChannel = getSpecifiedDestinationChannelId(regionSettings, kind);
  if (regionChannel.status === "configured") {
    return { channelId: regionChannel.channelId, source: "region_settings" };
  }
  if (regionChannel.status === "misconfigured") {
    logWarn("api.event_instance.slack_channel_misconfigured", { kind });
    return { channelId: null, source: "region_settings_misconfigured" };
  }

  if (aoChannelId) {
    return { channelId: aoChannelId, source: "ao_org_meta" };
  }

  return { channelId: null, source: "none" };
};

/** Event instance fields shared by the Q and Co-Q lookup responses. */
const qMenuEventFields = {
  id: z.number().describe("Event instance ID"),
  name: z.string().describe("Event instance name"),
  startDate: z.string().describe("Start date (YYYY-MM-DD)"),
  startTime: z.string().nullable().describe("Start time (HHMM)"),
  orgId: z.number().describe("ID of the AO or region the event is at"),
  orgName: z.string().nullable().describe("Name of that AO or region"),
  locationId: z.number().nullable().describe("Location ID"),
  seriesId: z
    .number()
    .nullable()
    .describe("ID of the series the instance belongs to"),
};

const preblastTsField = z
  .number()
  .nullable()
  .describe("Slack timestamp of the posted preblast, or null if none");

const backblastTsField = z
  .number()
  .nullable()
  .describe("Slack timestamp of the posted backblast, or null if none");

// Rejects what Postgres would otherwise turn into a 500: ids outside the int4
// range and, with MAX_FILTER_IDS, unbounded id lists.
const dbIdSchema = z.coerce.number().int().min(1).max(2_147_483_647);
// Above any list a real request sends, while keeping an anonymous request's IN
// list small.
const MAX_FILTER_IDS = 1000;
// Bounds how many rows one reassign call locks and rewrites.
const MAX_REASSIGN_IDS = 1000;
const backblastDismissalKindSchema = z
  .enum(backblastDismissals.kind.enumValues)
  .describe(
    "`already_posted`: the Q says the backblast was already posted, so reminders stop. `removed_from_list`: the workout is taken off its region's list of missing backblasts",
  );

// A YYYY-MM-DD date Postgres can store: it rejects year 0000, which the ISO
// format allows, and would fail the query with a 500.
const dbDateSchema = z.iso
  .date()
  .refine((date) => !date.startsWith("0000"), "Year 0000 is not a valid date");

// A query string sends one id as a scalar and several as a list; accept both.
const idListSchema = z.preprocess(
  (val) => (val === undefined || Array.isArray(val) ? val : [val]),
  z.array(dbIdSchema).max(MAX_FILTER_IDS),
);

/**
 * Without this, an unknown id violates the link table's foreign key and the
 * caller gets a 500. Checks existence only, so a retired type passes, newly
 * added or not. A check for active types must skip those the instance already
 * has, or it would block unrelated edits to that instance.
 */
async function assertEventTypesExist(
  db: Context["db"],
  ids: number[],
): Promise<void> {
  if (ids.length === 0) return;
  const existing = await db
    .select({ id: schema.eventTypes.id })
    .from(schema.eventTypes)
    .where(inArray(schema.eventTypes.id, ids));
  const existingIds = new Set(existing.map(({ id }) => id));
  const missing = new Set(ids.filter((id) => !existingIds.has(id)));
  if (missing.size > 0) {
    throw new ORPCError("BAD_REQUEST", {
      message: `Event type not found: ${[...missing].join(", ")}`,
    });
  }
}

/**
 * Refuses an event tag that doesn't exist, which would otherwise violate the
 * link table's foreign key and return a 500. A newly assigned tag must also be
 * active and either nation-wide (no `specificOrgId`) or specific to `orgId` or
 * its parent. A tag the instance already has skips that second check: the
 * Slackbot sends it back when it saves other changes.
 *
 * Call it in the saving transaction, after locking the host AO and then the
 * instance, so the AO's region, the instance's tag and the tag itself can't
 * change before the save commits.
 */
async function assertEventTagAssignable(
  tx: Pick<Context["db"], "select">,
  {
    eventTagId,
    instanceId,
    orgId,
  }: { eventTagId: number; instanceId: number | undefined; orgId: number },
): Promise<void> {
  const [tag] = await tx
    .select({
      isActive: schema.eventTags.isActive,
      specificOrgId: schema.eventTags.specificOrgId,
    })
    .from(schema.eventTags)
    .where(eq(schema.eventTags.id, eventTagId))
    .for("share");
  if (!tag) {
    throw new ORPCError("BAD_REQUEST", {
      message: `Event tag not found: ${eventTagId}`,
    });
  }

  if (instanceId != null) {
    const link = schema.eventTagsXEventInstances;
    const [linked] = await tx
      .select({ eventTagId: link.eventTagId })
      .from(link)
      .where(
        and(
          eq(link.eventInstanceId, instanceId),
          eq(link.eventTagId, eventTagId),
        ),
      );
    if (linked) return;
  }

  const [org] = await tx
    .select({ parentId: schema.orgs.parentId })
    .from(schema.orgs)
    .where(eq(schema.orgs.id, orgId));
  const isAvailable =
    tag.isActive &&
    (tag.specificOrgId == null ||
      tag.specificOrgId === orgId ||
      tag.specificOrgId === org?.parentId);
  if (!isAvailable) {
    throw new ORPCError("BAD_REQUEST", {
      message: `Event tag is retired or not available to this org: ${eventTagId}`,
    });
  }
}

// The series an instance belongs to. Queries that use `publicInstanceFilter`
// left-join it on the instance's seriesId.
const seriesEvent = aliasedTable(schema.events, "series_event");

/**
 * The event types a caller without a session may see, as `eventType.all`
 * lists them: active, with an active owner org chain (national types pass).
 */
const publicEventTypeFilter = () =>
  and(
    eq(schema.eventTypes.isActive, true),
    orgAndAncestorsAreActive(schema.eventTypes.specificOrgId),
  );

/**
 * The instances a caller without a credential may see: active, non-private,
 * and under an active org chain, with a live series and location when the
 * instance has them. The query must left-join `seriesEvent` and
 * `schema.locations` on the instance.
 */
const publicInstanceFilter = () =>
  and(
    eq(schema.eventInstances.isActive, true),
    eq(schema.eventInstances.isPrivate, false),
    orgAndAncestorsAreActive(schema.eventInstances.orgId),
    // Editing a series updates only current and future instances, so older
    // instances can stay public after their series is made private or
    // retired. Standalone instances pass.
    or(
      isNull(schema.eventInstances.seriesId),
      and(
        eq(seriesEvent.isActive, true),
        eq(seriesEvent.isPrivate, false),
        orgAndAncestorsAreActive(seriesEvent.orgId),
      ),
    ),
    // location.delete only soft-deletes, and a live AO can meet at a location
    // owned by a retired region, so check the location and its owner's org
    // chain too.
    or(
      isNull(schema.eventInstances.locationId),
      and(
        eq(schema.locations.isActive, true),
        orgAndAncestorsAreActive(schema.locations.orgId),
      ),
    ),
  );

// Bounds the number of events one public request can return.
const MAX_CALENDAR_HOME_LIMIT = 200;

/** The saved row, without the columns that only track series cutoffs. */
const savedInstanceSchema = z.object({
  id: z.number().describe("Event instance ID"),
  orgId: z.number().describe("Host organization ID"),
  locationId: z.number().nullable().describe("Location ID"),
  seriesId: z.number().nullable().describe("Series the instance belongs to"),
  seriesException: z
    .enum(SeriesException)
    .nullable()
    .describe("How the instance departs from its series"),
  name: z.string().describe("Event instance name"),
  description: z.string().nullable().describe("Event instance description"),
  email: z.string().nullable().describe("Contact email"),
  isActive: z.boolean().describe("Whether the instance is active"),
  isPrivate: z.boolean().describe("Whether the instance is private"),
  highlight: z.boolean().describe("Whether the instance is highlighted"),
  startDate: z.string().describe("Start date"),
  endDate: z.string().nullable().describe("End date"),
  startTime: z.string().nullable().describe("Start time"),
  endTime: z.string().nullable().describe("End time"),
  preblast: z.string().nullable().describe("Preblast text"),
  preblastRich: z.unknown().describe("Preblast as Slack rich text"),
  preblastTs: z.number().nullable().describe("Preblast post timestamp"),
  backblast: z.string().nullable().describe("Backblast text"),
  backblastRich: z.unknown().describe("Backblast as Slack rich text"),
  backblastTs: z.number().nullable().describe("Backblast post timestamp"),
  paxCount: z.number().nullable().describe("Number of PAX who attended"),
  fngCount: z.number().nullable().describe("Number of FNGs who attended"),
  meta: z.unknown().describe("Additional metadata"),
  created: z.string().describe("When the instance was created"),
  updated: z.string().describe("When the instance was last updated"),
});

/**
 * Event Instance Router
 * Event instances are individual event occurrences stored in the event_instances table.
 * They may or may not be linked to a series (recurring event) via seriesId.
 */
export const eventInstanceRouter = {
  // Public so a region's website can show its schedule without a credential,
  // like `event.all`. Anonymous callers see only active, non-private
  // instances whose series, location and org chains are all live, and never
  // `meta`, which holds Slack channel settings.
  all: publicReadProcedure
    .input(
      z
        .object({
          ...paginationFields("event instances"),
          searchTerm: z.string().optional(),
          statuses: arrayOrSingle(z.enum(["active", "inactive"])).optional(),
          sorting: z
            .array(z.object({ id: z.string(), desc: queryBooleanSchema }))
            .optional(),
          regionOrgId: dbIdSchema.optional(),
          aoOrgId: dbIdSchema.optional(),
          regionOrgIds: z
            .array(dbIdSchema)
            .max(MAX_FILTER_IDS)
            .optional()
            .describe(
              `Region org IDs to filter by (at most ${MAX_FILTER_IDS})`,
            ),
          aoOrgIds: z
            .array(dbIdSchema)
            .max(MAX_FILTER_IDS)
            .optional()
            .describe(`AO org IDs to filter by (at most ${MAX_FILTER_IDS})`),
          startDate: dbDateSchema
            .optional()
            .describe(
              "Inclusive lower bound on the instance start date (YYYY-MM-DD). Only instances starting on or after this date are returned.",
            ),
          startDateTo: dbDateSchema
            .optional()
            .describe(
              "Inclusive upper bound on the instance start date (YYYY-MM-DD). Only instances starting on or before this date are returned.",
            ),
          seriesId: dbIdSchema.optional(),
          onlyStandalone: queryBooleanSchema.optional(), // Only instances without a series
        })
        .optional(),
    )
    .route({
      method: "GET",
      path: "/",
      tags: ["event-instance"],
      summary: "List all event instances",
      description:
        "Get a paginated list of event instances (individual occurrences). Needs no credential. Without one, only active, non-private instances under active orgs, series and locations are listed, and `meta` is null.",
    })
    .output(
      z.object({
        eventInstances: z.array(
          z.object({
            id: z.number().describe("Event instance ID"),
            name: z.string().describe("Event instance name"),
            description: z
              .string()
              .nullable()
              .describe("Event instance description"),
            isActive: z.boolean().describe("Whether the instance is active"),
            aoName: z.string().nullable().describe("Name of the instance's AO"),
            regionName: z
              .string()
              .nullable()
              .describe("Name of the region above the instance's AO"),
            locationId: z.number().nullable().describe("Location ID"),
            locationName: z.string().nullable().describe("Location name"),
            locationAddress: z
              .string()
              .nullable()
              .describe("Location street address"),
            locationAddress2: z
              .string()
              .nullable()
              .describe("Location street address, second line"),
            locationCity: z.string().nullable().describe("Location city"),
            locationState: z.string().nullable().describe("Location state"),
            locationCountry: z.string().nullable().describe("Location country"),
            orgId: z.number().describe("ID of the org that runs the instance"),
            seriesId: z
              .number()
              .nullable()
              .describe("ID of the series (recurring event), if any"),
            seriesException: z
              .enum(SeriesException)
              .nullable()
              .describe(
                "How the instance deviates from its series, if it does",
              ),
            startDate: z.string().describe("Start date (YYYY-MM-DD)"),
            endDate: z.string().nullable().describe("End date (YYYY-MM-DD)"),
            startTime: z.string().nullable().describe("Start time (HHmm)"),
            endTime: z.string().nullable().describe("End time (HHmm)"),
            highlight: z
              .boolean()
              .describe("Whether the instance is highlighted"),
            meta: z
              .unknown()
              .nullable()
              .describe(
                "Instance metadata, such as Slack channel settings. Null for callers without a credential.",
              ),
            isPrivate: z.boolean().describe("Whether the instance is private"),
            paxCount: z
              .number()
              .nullable()
              .describe("Number of PAX who attended"),
            fngCount: z
              .number()
              .nullable()
              .describe("Number of FNGs who attended"),
            location: z
              .string()
              .nullable()
              .describe(
                "Display label: the location name, or the formatted address when the location has no name",
              ),
          }),
        ),
        totalCount: z
          .number()
          .describe("Total number of instances matching the filters"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const regionOrg = aliasedTable(schema.orgs, "region_org");
      const aoOrg = aliasedTable(schema.orgs, "ao_org");
      const { limit, offset, usePagination } = resolvePagination({
        pageSize: input?.pageSize,
        pageIndex: input?.pageIndex,
        defaultPageSize: 40,
      });

      const isAnonymous = !ctx.session?.user;
      // The org-chain checks below stop at ORG_TREE_MAX_DEPTH; this scan
      // warns operators when a deeper chain exists.
      if (isAnonymous) void logIfOrgTreeExceedsMaxDepth(ctx.db);

      const statusFilter = (() => {
        // Inactive instances were never meant to be public.
        if (isAnonymous) return eq(schema.eventInstances.isActive, true);
        const s = input?.statuses;
        if (s === undefined) return eq(schema.eventInstances.isActive, true);
        if (s.length === 0) return undefined;
        if (s.length >= 2) return undefined;
        return s.includes("active")
          ? eq(schema.eventInstances.isActive, true)
          : eq(schema.eventInstances.isActive, false);
      })();

      const where = and(
        statusFilter,
        isAnonymous ? publicInstanceFilter() : undefined,
        // Search filter
        input?.searchTerm
          ? or(
              ilike(schema.eventInstances.name, `%${input.searchTerm}%`),
              ilike(schema.eventInstances.description, `%${input.searchTerm}%`),
            )
          : undefined,
        // Region filter (through AO's parent)
        input?.regionOrgIds?.length
          ? inArray(regionOrg.id, input.regionOrgIds)
          : input?.regionOrgId
            ? eq(regionOrg.id, input.regionOrgId)
            : undefined,
        // AO filter
        input?.aoOrgIds?.length
          ? inArray(aoOrg.id, input.aoOrgIds)
          : input?.aoOrgId
            ? eq(aoOrg.id, input.aoOrgId)
            : undefined,
        // Start date filter
        input?.startDate
          ? gte(schema.eventInstances.startDate, input.startDate)
          : undefined,
        input?.startDateTo
          ? lte(schema.eventInstances.startDate, input.startDateTo)
          : undefined,
        // Series filter
        input?.seriesId
          ? eq(schema.eventInstances.seriesId, input.seriesId)
          : undefined,
        // Standalone instances only (no series link)
        input?.onlyStandalone
          ? isNull(schema.eventInstances.seriesId)
          : undefined,
      );

      const select = {
        id: schema.eventInstances.id,
        name: schema.eventInstances.name,
        description: schema.eventInstances.description,
        isActive: schema.eventInstances.isActive,
        aoName: aoOrg.name,
        regionName: regionOrg.name,
        locationId: schema.eventInstances.locationId,
        // Raw parts feed `getFullAddress` below, which formats them into the
        // single `location` string the admin table renders.
        locationName: schema.locations.name,
        locationAddress: schema.locations.addressStreet,
        locationAddress2: schema.locations.addressStreet2,
        locationCity: schema.locations.addressCity,
        locationState: schema.locations.addressState,
        locationCountry: schema.locations.addressCountry,
        orgId: schema.eventInstances.orgId,
        seriesId: schema.eventInstances.seriesId,
        seriesException: schema.eventInstances.seriesException,
        startDate: schema.eventInstances.startDate,
        endDate: schema.eventInstances.endDate,
        startTime: schema.eventInstances.startTime,
        endTime: schema.eventInstances.endTime,
        highlight: schema.eventInstances.highlight,
        // Anonymous callers never get meta, so it is not read for them.
        meta: isAnonymous
          ? sql<unknown>`NULL`.as("meta")
          : schema.eventInstances.meta,
        isPrivate: schema.eventInstances.isPrivate,
        paxCount: schema.eventInstances.paxCount,
        fngCount: schema.eventInstances.fngCount,
      };

      const [instanceCount] = await ctx.db
        .select({ count: count() })
        .from(schema.eventInstances)
        .leftJoin(
          aoOrg,
          and(
            eq(aoOrg.orgType, "ao"),
            eq(aoOrg.id, schema.eventInstances.orgId),
          ),
        )
        .leftJoin(
          regionOrg,
          and(
            eq(regionOrg.orgType, "region"),
            eq(regionOrg.id, aoOrg.parentId),
          ),
        )
        // The anonymous filter reads the location and the series.
        .leftJoin(
          schema.locations,
          eq(schema.locations.id, schema.eventInstances.locationId),
        )
        .leftJoin(
          seriesEvent,
          eq(seriesEvent.id, schema.eventInstances.seriesId),
        )
        .where(where);

      const requestedSorting = input?.sorting?.length
        ? input.sorting
        : undefined;

      const sortedColumns = requestedSorting?.map((sorting) => {
        const direction = sorting.desc ? desc : asc;
        switch (sorting.id) {
          case "startDate":
            return direction(schema.eventInstances.startDate);
          case "endDate":
            return direction(schema.eventInstances.endDate);
          case "startTime":
            return direction(schema.eventInstances.startTime);
          case "endTime":
            return direction(schema.eventInstances.endTime);
          case "name":
            return direction(schema.eventInstances.name);
          case "aoName":
            return direction(aoOrg.name);
          case "regionName":
            return direction(regionOrg.name);
          case "seriesException":
            return direction(schema.eventInstances.seriesException);
          case "isPrivate":
            return direction(schema.eventInstances.isPrivate);
          case "isActive":
            return direction(schema.eventInstances.isActive);
          case "location":
            return direction(
              sql`COALESCE(NULLIF(${schema.locations.name}, ''), ${schema.locations.addressStreet})`,
            );
          default:
            return direction(schema.eventInstances.startDate);
        }
      }) ?? [
        asc(schema.eventInstances.startDate),
        asc(schema.eventInstances.name),
      ];

      // Every sort ends on the id so ties have a deterministic order; without it
      // rows with equal sort keys can repeat or vanish between pages.
      sortedColumns.push(asc(schema.eventInstances.id));

      const query = ctx.db
        .select(select)
        .from(schema.eventInstances)
        .leftJoin(
          aoOrg,
          and(
            eq(aoOrg.orgType, "ao"),
            eq(aoOrg.id, schema.eventInstances.orgId),
          ),
        )
        .leftJoin(
          regionOrg,
          and(
            eq(regionOrg.orgType, "region"),
            eq(regionOrg.id, aoOrg.parentId),
          ),
        )
        // Left join: an instance without a location still belongs in the list.
        .leftJoin(
          schema.locations,
          eq(schema.locations.id, schema.eventInstances.locationId),
        )
        .leftJoin(
          seriesEvent,
          eq(seriesEvent.id, schema.eventInstances.seriesId),
        )
        .where(where);

      const instances = usePagination
        ? await withPagination(query.$dynamic(), sortedColumns, offset, limit)
        : await query.orderBy(...sortedColumns).limit(limit);

      // Every instance is returned; `location` is a display label that falls back
      // to the formatted address, and is null when neither is set.
      const instancesWithLocationLabel = instances.map((instance) => {
        const locationName = instance.locationName?.trim() ?? "";
        return {
          ...instance,
          location:
            locationName.length > 0 ? locationName : getFullAddress(instance),
        };
      });

      return {
        eventInstances: instancesWithLocationLabel,
        totalCount: instanceCount?.count ?? 0,
      };
    }),

  byId: protectedProcedure
    .input(
      z.object({
        id: z.coerce.number(),
        includeSlackChannelId: booleanStringSchema.optional().default(false),
      }),
    )
    .route({
      method: "GET",
      path: "/id/{id}",
      tags: ["event-instance"],
      summary: "Get event instance by ID",
      description:
        "Retrieve detailed information about a specific event instance",
    })
    .handler(async ({ context: ctx, input }) => {
      const aoOrg = aliasedTable(schema.orgs, "ao_org");

      const [instance] = await ctx.db
        .select({
          id: schema.eventInstances.id,
          name: schema.eventInstances.name,
          description: schema.eventInstances.description,
          isActive: schema.eventInstances.isActive,
          locationId: schema.eventInstances.locationId,
          orgId: schema.eventInstances.orgId,
          seriesId: schema.eventInstances.seriesId,
          seriesException: schema.eventInstances.seriesException,
          startDate: schema.eventInstances.startDate,
          endDate: schema.eventInstances.endDate,
          startTime: schema.eventInstances.startTime,
          endTime: schema.eventInstances.endTime,
          highlight: schema.eventInstances.highlight,
          meta: schema.eventInstances.meta,
          isPrivate: schema.eventInstances.isPrivate,
          paxCount: schema.eventInstances.paxCount,
          fngCount: schema.eventInstances.fngCount,
          preblast: schema.eventInstances.preblast,
          preblastRich: schema.eventInstances.preblastRich,
          preblastTs: schema.eventInstances.preblastTs,
          backblast: schema.eventInstances.backblast,
          backblastRich: schema.eventInstances.backblastRich,
          backblastTs: schema.eventInstances.backblastTs,
          org: sql<{
            id: number;
            name: string;
            parentId: number | null;
            meta: Record<string, unknown> | null;
          } | null>`
            CASE WHEN ${aoOrg.id} IS NOT NULL THEN
              jsonb_build_object(
                'id', ${aoOrg.id},
                'name', ${aoOrg.name},
                'parentId', ${aoOrg.parentId},
                'meta', ${aoOrg.meta}
              )
            ELSE NULL END
          `,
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
          eventTags: sql<
            { eventTagId: number; eventTagName: string }[]
          >`COALESCE(
            json_agg(
              DISTINCT jsonb_build_object(
                'eventTagId', ${schema.eventTags.id},
                'eventTagName', ${schema.eventTags.name}
              )
            )
            FILTER (
              WHERE ${schema.eventTags.id} IS NOT NULL
            ),
            '[]'
          )`,
          location: sql<{
            id: number;
            locationName: string | null;
            latitude: number | null;
            longitude: number | null;
          } | null>`
            CASE WHEN ${schema.locations.id} IS NOT NULL THEN
              jsonb_build_object(
                'id', ${schema.locations.id},
                'locationName', ${schema.locations.name},
                'latitude', ${schema.locations.latitude},
                'longitude', ${schema.locations.longitude}
              )
            ELSE NULL END
          `,
        })
        .from(schema.eventInstances)
        .leftJoin(
          aoOrg,
          and(
            eq(aoOrg.orgType, "ao"),
            eq(aoOrg.id, schema.eventInstances.orgId),
          ),
        )
        .leftJoin(
          schema.locations,
          eq(schema.locations.id, schema.eventInstances.locationId),
        )
        .leftJoin(
          schema.eventInstancesXEventTypes,
          eq(
            schema.eventInstancesXEventTypes.eventInstanceId,
            schema.eventInstances.id,
          ),
        )
        .leftJoin(
          schema.eventTypes,
          eq(
            schema.eventTypes.id,
            schema.eventInstancesXEventTypes.eventTypeId,
          ),
        )
        .leftJoin(
          schema.eventTagsXEventInstances,
          eq(
            schema.eventTagsXEventInstances.eventInstanceId,
            schema.eventInstances.id,
          ),
        )
        .leftJoin(
          schema.eventTags,
          eq(schema.eventTags.id, schema.eventTagsXEventInstances.eventTagId),
        )
        .where(eq(schema.eventInstances.id, input.id))
        .groupBy(
          schema.eventInstances.id,
          aoOrg.id,
          aoOrg.name,
          aoOrg.parentId,
          sql`${aoOrg.meta}::text`,
          schema.locations.id,
          schema.locations.name,
          schema.locations.latitude,
          schema.locations.longitude,
        );

      if (!instance || !input.includeSlackChannelId) {
        return instance ?? null;
      }

      const [eventOrg] = await ctx.db
        .select({
          id: schema.orgs.id,
          parentId: schema.orgs.parentId,
          orgType: schema.orgs.orgType,
          meta: schema.orgs.meta,
        })
        .from(schema.orgs)
        .where(eq(schema.orgs.id, instance.orgId));

      const regionOrgId =
        eventOrg?.orgType === "ao"
          ? eventOrg.parentId
          : eventOrg?.orgType === "region"
            ? eventOrg.id
            : null;
      const aoChannelId =
        eventOrg?.orgType === "ao"
          ? getNonEmptySlackChannelId(eventOrg.meta)
          : null;

      const regionOrg = aliasedTable(schema.orgs, "context_region_org");
      const regionSlackSpaces = regionOrgId
        ? await ctx.db
            .select({ settings: schema.slackSpaces.settings })
            .from(schema.orgsXSlackSpaces)
            .innerJoin(
              schema.slackSpaces,
              eq(schema.slackSpaces.id, schema.orgsXSlackSpaces.slackSpaceId),
            )
            .innerJoin(
              regionOrg,
              and(
                eq(regionOrg.id, schema.orgsXSlackSpaces.orgId),
                eq(regionOrg.orgType, "region"),
                eq(regionOrg.isActive, true),
              ),
            )
            .where(eq(schema.orgsXSlackSpaces.orgId, regionOrgId))
            .limit(2)
        : [];

      if (regionSlackSpaces.length > 1) {
        throw new ORPCError("CONFLICT", {
          message: "Multiple Slack spaces are linked to this region",
        });
      }

      const eventInstanceChannelId = getNonEmptySlackChannelId(instance.meta);
      const regionSettings = regionSlackSpaces[0]?.settings ?? null;

      return {
        ...instance,
        slackChannels: {
          preblast: resolveSlackChannel({
            eventInstanceChannelId,
            regionSettings,
            aoChannelId,
            kind: "preblast",
          }),
          backblast: resolveSlackChannel({
            eventInstanceChannelId,
            regionSettings,
            aoChannelId,
            kind: "backblast",
          }),
        },
      };
    }),

  crupdate: editorProcedure
    .input(
      z.object({
        id: z.coerce.number().optional(),
        name: z
          .string()
          .optional()
          .describe(
            "Event instance name. On update, omit the field to keep the stored name. A blank name, or no name on create, sets the default, '<AO name> - <event type name>', from the first active event type sent, or from the stored active event type with the lowest id when an update leaves event types untouched. Without one, the event type name is 'Event'.",
          ),
        description: z.string().nullish(),
        isActive: z.boolean().optional(),
        keepCanceled: z
          .boolean()
          .optional()
          .describe(
            "Cancel a cutoff-hidden workout on extension. Requires isActive: false.",
          ),
        locationId: z.coerce.number().nullish(),
        orgId: z.coerce.number(),
        seriesId: z.coerce.number().nullish(), // Link to series if this is a series instance
        seriesException: z.enum(SeriesException).nullish(), // Exception type for series instances
        startDate: dbDateSchema,
        endDate: dbDateSchema.nullish(),
        startTime: z.string().nullish(),
        endTime: z.string().nullish(),
        highlight: z.boolean().optional(),
        meta: z.record(z.string(), z.unknown()).nullish(),
        isPrivate: z.boolean().optional(),
        eventTypeIds: z
          .array(dbIdSchema)
          .max(MAX_FILTER_IDS)
          .optional()
          .describe(
            `Event types to associate (at most ${MAX_FILTER_IDS}). An empty array clears the association; omit the field to leave it untouched.`,
          ),
        // Legacy single-event-type field. The Slackbot (and any other existing
        // API client) still posts `eventTypeId`, so keep accepting it — dropping
        // it silently leaves the instance with no event type at all. A falsy id
        // means "not provided", matching the pre-`eventTypeIds` behaviour.
        eventTypeId: z.coerce
          .number()
          .int()
          .min(0)
          .max(2_147_483_647)
          .optional()
          .describe("Deprecated: use `eventTypeIds`. A single event type id."),
        eventTagId: dbIdSchema
          .nullish()
          .describe(
            "Event tag to associate. Null clears the association; omit the field to leave it untouched.",
          ),
        preblast: z.string().nullish(),
        preblastRich: z.record(z.string(), z.unknown()).nullish(),
        preblastTs: z.number().nullish(),
        // Backblast fields
        backblast: z.string().nullish(),
        backblastRich: z.array(z.record(z.string(), z.unknown())).nullish(),
        backblastTs: z.number().nullish(),
        paxCount: z.number().nullish(),
        fngCount: z.number().nullish(),
      }),
    )
    .route({
      method: "POST",
      path: "/",
      tags: ["event-instance"],
      summary: "Create or update event instance",
      description: "Create a new event instance or update an existing one",
    })
    .output(savedInstanceSchema)
    .handler(async ({ context: ctx, input }) => {
      // When updating, load the persisted instance and authorize against
      // its actual org — never trust the submitted orgId alone.
      let existingName: string | null = null;
      let existingIsActive: boolean | null = null;
      let existingHighlight: boolean | null = null;
      let existingIsPrivate: boolean | null = null;
      let existingSeriesId: number | null = null;
      let placement:
        | { orgId: number; startDate: string; locationId: number | null }
        | undefined;
      if (input.id) {
        const [existing] = await ctx.db
          .select({
            orgId: schema.eventInstances.orgId,
            startDate: schema.eventInstances.startDate,
            locationId: schema.eventInstances.locationId,
            name: schema.eventInstances.name,
            isActive: schema.eventInstances.isActive,
            highlight: schema.eventInstances.highlight,
            isPrivate: schema.eventInstances.isPrivate,
            seriesId: schema.eventInstances.seriesId,
          })
          .from(schema.eventInstances)
          .where(eq(schema.eventInstances.id, input.id));

        if (!existing) {
          throw new ORPCError("NOT_FOUND", {
            message: "Event instance not found",
          });
        }

        const sourceAuth = await checkHasRoleOnOrg({
          orgId: existing.orgId,
          session: ctx.session,
          db: ctx.db,
          roleName: "editor",
        });
        if (!sourceAuth.success) {
          throw new ORPCError("UNAUTHORIZED", {
            message: "You are not authorized to update this event instance",
          });
        }

        if (input.orgId !== existing.orgId) {
          const destAuth = await checkHasRoleOnOrg({
            orgId: input.orgId,
            session: ctx.session,
            db: ctx.db,
            roleName: "editor",
          });
          if (!destAuth.success) {
            throw new ORPCError("UNAUTHORIZED", {
              message:
                "You are not authorized to move this event instance to the destination organization",
            });
          }
        }

        existingName = existing.name;
        existingIsActive = existing.isActive;
        existingHighlight = existing.highlight;
        existingIsPrivate = existing.isPrivate;
        existingSeriesId = existing.seriesId;
        placement = existing;
      } else {
        const createAuth = await checkHasRoleOnOrg({
          orgId: input.orgId,
          session: ctx.session,
          db: ctx.db,
          roleName: "editor",
        });
        if (!createAuth.success) {
          throw new ORPCError("UNAUTHORIZED", {
            message: "You are not authorized to create event instances",
          });
        }
      }

      // Map status is keyed off `seriesId` alone, so a link writes against the
      // series' org — authorize there. Cross-AO links are legitimate (temporary
      // AO changes), so only check when the link actually changes.
      if (input.seriesId != null && input.seriesId !== existingSeriesId) {
        const [series] = await ctx.db
          .select({ orgId: schema.events.orgId })
          .from(schema.events)
          .where(eq(schema.events.id, input.seriesId));

        if (!series) {
          throw new ORPCError("NOT_FOUND", {
            message: "Series event not found",
          });
        }

        const seriesAuth = await checkHasRoleOnOrg({
          orgId: series.orgId,
          session: ctx.session,
          db: ctx.db,
          roleName: "editor",
        });
        if (!seriesAuth.success) {
          throw new ORPCError("UNAUTHORIZED", {
            message:
              "You are not authorized to link this event instance to the requested series",
          });
        }
      }

      // Key presence, not value, decides whether event types are rewritten, so
      // an empty `eventTypeIds` clears them. Older clients (the Slackbot) send
      // the singular `eventTypeId`, where a falsy id means "not provided".
      const legacyEventTypeId =
        input.eventTypeId != null && input.eventTypeId > 0
          ? input.eventTypeId
          : null;
      const shouldUpdateEventType =
        "eventTypeIds" in input || legacyEventTypeId != null;
      const resolvedEventTypeIds =
        input.eventTypeIds ??
        (legacyEventTypeId != null ? [legacyEventTypeId] : []);
      await assertEventTypesExist(ctx.db, resolvedEventTypeIds);

      // An omitted name keeps the stored one; an empty or blank name asks for
      // the default, so callers can reset a custom name.
      let name = input.name;
      if (!name || name.trim() === "") {
        if (input.name === undefined && existingName) {
          name = existingName;
        }

        // Still no name (new record, blank name, none stored): generate default
        if (!name || name.trim() === "") {
          // Get AO name
          const [ao] = await ctx.db
            .select({ name: schema.orgs.name })
            .from(schema.orgs)
            .where(eq(schema.orgs.id, input.orgId));
          const aoName = ao?.name ?? "Workout";

          // An update that leaves the event types untouched uses the stored ones.
          // Names are public, so skip types an anonymous caller may not see.
          const types = await ctx.db
            .select({ id: schema.eventTypes.id, name: schema.eventTypes.name })
            .from(schema.eventTypes)
            .where(
              and(
                inArray(
                  schema.eventTypes.id,
                  shouldUpdateEventType || !input.id
                    ? resolvedEventTypeIds
                    : ctx.db
                        .select({
                          id: schema.eventInstancesXEventTypes.eventTypeId,
                        })
                        .from(schema.eventInstancesXEventTypes)
                        .where(
                          eq(
                            schema.eventInstancesXEventTypes.eventInstanceId,
                            input.id,
                          ),
                        ),
                ),
                publicEventTypeFilter(),
              ),
            )
            .orderBy(asc(schema.eventTypes.id));
          const firstSentId = resolvedEventTypeIds.find((id) =>
            types.some((type) => type.id === id),
          );
          const eventTypeName =
            (types.find((type) => type.id === firstSentId) ?? types[0])?.name ??
            "Event";

          name = `${aoName} - ${eventTypeName}`;
        }
      }

      const isActive = input.isActive ?? existingIsActive ?? true;
      const highlight = input.highlight ?? existingHighlight ?? false;
      const isPrivate = input.isPrivate ?? existingIsPrivate ?? false;

      // Presence of the key — not truthiness of the value — decides whether the
      // association is rewritten, so an explicit null can clear it. Must be read
      // before destructuring, which would lose the distinction.
      const shouldUpdateEventTag = "eventTagId" in input;
      const {
        eventTypeIds: _inputEventTypeIds,
        eventTypeId: _inputEventTypeId,
        eventTagId,
        name: _inputName,
        isActive: _inputIsActive,
        keepCanceled,
        highlight: _inputHighlight,
        isPrivate: _inputIsPrivate,
        ...eventData
      } = input;

      const result = await ctx.db.transaction(async (tx) => {
        // AO moves lock the AO before its series and workouts, so lock host AOs
        // first here too. Leave a region unlocked: a move updates its AO count
        // last, so locking it here could deadlock. If a region changes areas after
        // the tag check, the result is the same as if it changed after the save.
        if (eventTagId != null) {
          await tx
            .select({ id: schema.orgs.id })
            .from(schema.orgs)
            .where(
              and(
                inArray(schema.orgs.id, [
                  input.orgId,
                  placement?.orgId ?? input.orgId,
                ]),
                eq(schema.orgs.orgType, "ao"),
              ),
            )
            .orderBy(asc(schema.orgs.id))
            .for("share");
        }
        const target =
          input.seriesId === undefined ? existingSeriesId : input.seriesId;
        const instance = schema.eventInstances;
        const moved =
          target !== existingSeriesId ||
          input.startDate !== placement?.startDate;
        const seriesIds = [existingSeriesId, target].filter((id) => id != null);
        if (keepCanceled && input.isActive !== false)
          throw new ORPCError("BAD_REQUEST", {
            message: "Keep canceled requires inactive status.",
          });
        const restoring = existingIsActive === false && input.isActive === true;
        const locationId =
          input.locationId === undefined
            ? placement?.locationId
            : input.locationId;
        const keepsVenue = locationId === placement?.locationId;
        // A move ignores past and canceled workouts, so one that becomes
        // upcoming needs the guard even at the venue it already has.
        const becomesUpcoming =
          isActive &&
          isUpcoming(input.startDate) &&
          (restoring || input.startDate !== placement?.startDate);
        if (!keepsVenue || becomesUpcoming) {
          await guardVenueWrite(tx, { locationId, hostOrgId: input.orgId });
        }
        if ((moved || restoring) && seriesIds.length) {
          await lockSchedules(tx, seriesIds);
        }
        let seriesSlotDate: string | null | undefined;
        if (input.id) {
          const [current] = await tx
            .select({
              orgId: instance.orgId,
              seriesId: instance.seriesId,
              startDate: instance.startDate,
              slot: instance.seriesSlotDate,
              active: instance.isActive,
              locationId: instance.locationId,
            })
            .from(instance)
            .where(eq(instance.id, input.id))
            .for("no key update");
          if (
            !current ||
            current.orgId !== placement?.orgId ||
            current.seriesId !== existingSeriesId ||
            current.startDate !== placement.startDate ||
            // An edit that leaves the venue out follows a move instead.
            (keepsVenue &&
              (input.locationId !== undefined || becomesUpcoming) &&
              current.locationId !== locationId) ||
            (input.isActive === true && current.active !== existingIsActive)
          ) {
            throw new ORPCError("CONFLICT", {
              message: "Workout changed. Reload before saving.",
            });
          }
          if (restoring && target != null) {
            void logIfOrgTreeExceedsMaxDepth(ctx.db);
            const eligible = await canRestoreWorkout(
              tx,
              target,
              input.orgId,
              input.startDate,
            );
            if (!eligible)
              throw new ORPCError("BAD_REQUEST", {
                message:
                  "Check the series end date and activate the series and host AO before restoring this workout.",
              });
          }
          seriesSlotDate =
            target != null && target === existingSeriesId
              ? originalSlot(current, input.startDate)
              : null;
        }
        if (eventTagId != null) {
          await assertEventTagAssignable(tx, {
            eventTagId,
            instanceId: input.id,
            orgId: input.orgId,
          });
        }
        if (moved && target != null) {
          void logIfOrgTreeExceedsMaxDepth(ctx.db);
          await checkWorkoutDate(tx, ctx.session, target, input);
        }
        // Create or update the event instance
        const [upserted] = await tx
          .insert(schema.eventInstances)
          .values({
            ...eventData,
            name,
            isActive,
            highlight,
            isPrivate,
          })
          .onConflictDoUpdate({
            target: [schema.eventInstances.id],
            set: {
              ...eventData,
              name,
              isActive: input.isActive,
              highlight,
              isPrivate,
              seriesSlotDate,
              deactivatedBySeriesEnd:
                input.isActive === true ||
                keepCanceled ||
                (input.seriesId !== undefined &&
                  input.seriesId !== existingSeriesId)
                  ? false
                  : undefined,
              // An edit without a timestamp must not move the current post to a stale channel.
              ...(input.meta !== undefined && input.preblastTs === undefined
                ? {
                    meta: sql`CASE WHEN ${schema.eventInstances.preblastTs} IS NOT NULL THEN
                  (coalesce(excluded.meta, '{}'::jsonb) - 'preblast_post_channel_id') ||
                  jsonb_strip_nulls(jsonb_build_object('preblast_post_channel_id', ${schema.eventInstances.meta} -> 'preblast_post_channel_id'))
                  ELSE excluded.meta END`,
                  }
                : {}),
            },
          })
          .returning();

        if (!upserted) {
          throw new ORPCError("INTERNAL_SERVER_ERROR", {
            message: "Failed to create/update event instance",
          });
        }

        // Handle event types in join table
        if (shouldUpdateEventType) {
          await tx
            .delete(schema.eventInstancesXEventTypes)
            .where(
              eq(schema.eventInstancesXEventTypes.eventInstanceId, upserted.id),
            );

          // Duplicates in the payload would violate the join table's primary
          // key, so collapse them before inserting.
          const uniqueEventTypeIds = [...new Set(resolvedEventTypeIds)];
          if (uniqueEventTypeIds.length > 0) {
            await tx.insert(schema.eventInstancesXEventTypes).values(
              uniqueEventTypeIds.map((id) => ({
                eventInstanceId: upserted.id,
                eventTypeId: id,
              })),
            );
          }
        }

        // Handle event tag in join table
        if (shouldUpdateEventTag) {
          await tx
            .delete(schema.eventTagsXEventInstances)
            .where(
              eq(schema.eventTagsXEventInstances.eventInstanceId, upserted.id),
            );

          if (eventTagId != null) {
            await tx.insert(schema.eventTagsXEventInstances).values({
              eventInstanceId: upserted.id,
              eventTagId,
            });
          }
        }

        const {
          deactivatedBySeriesEnd: _cutoff,
          seriesSlotDate: _slot,
          ...saved
        } = upserted;
        return saved;
      });

      return result;
    }),

  setClosure: editorProcedure
    .input(
      z.object({
        id: dbIdSchema.describe("The workout to close or reopen"),
        expectedOrgId: dbIdSchema.describe(
          "The host organization when the workout was selected",
        ),
        regionId: dbIdSchema.describe(
          "The region in which the action was requested",
        ),
        closed: z
          .boolean()
          .describe(
            "Close the workout when true; clear its exception when false",
          ),
        reason: z
          .string()
          .max(3000)
          .nullish()
          .describe("Optional closing reason; ignored on reopen"),
      }),
    )
    .route({
      method: "POST",
      path: "/id/{id}/closure",
      tags: ["event-instance"],
      summary: "Close or reopen a workout without changing its schedule",
      description:
        "Requires editor access on the current host. Closing replaces only the closure reason in metadata. Reopening clears the exception without changing the reason.",
    })
    .output(z.object({ id: dbIdSchema.describe("The updated workout") }))
    .handler(async ({ context: ctx, input }) =>
      ctx.db.transaction(async (tx) => {
        const event = schema.eventInstances;
        const org = schema.orgs;
        // AO moves lock the host before upcoming workouts. Lock only the host
        // in this join, then recheck ownership on the locked workout.
        const [host] = await tx
          .select({ id: org.id, orgType: org.orgType, parentId: org.parentId })
          .from(org)
          .innerJoin(event, eq(event.orgId, org.id))
          .where(eq(event.id, input.id))
          .for("share", { of: org });
        if (!host)
          throw new ORPCError("NOT_FOUND", { message: "Workout not found." });
        const [current] = await tx
          .select({
            orgId: event.orgId,
            active: event.isActive,
          })
          .from(event)
          .where(eq(event.id, input.id))
          .for("no key update");
        if (!current)
          throw new ORPCError("NOT_FOUND", { message: "Workout not found." });
        const access = await checkHasRoleOnOrg({
          orgId: current.orgId,
          session: ctx.session,
          db: tx,
          roleName: "editor",
        });
        if (!access.success)
          throw new ORPCError("UNAUTHORIZED", {
            message: "You cannot edit this workout.",
          });
        const regionId =
          host.orgType === "region"
            ? current.orgId
            : host.orgType === "ao"
              ? host.parentId
              : null;
        if (
          !current.active ||
          current.orgId !== host.id ||
          current.orgId !== input.expectedOrgId ||
          regionId !== input.regionId
        )
          throw new ORPCError("CONFLICT", {
            message: "Workout changed. Reload before saving.",
          });

        await tx
          .update(event)
          .set({
            seriesException: input.closed ? "closed" : null,
            meta: input.closed
              ? sql`(case when jsonb_typeof(${event.meta}) = 'object' then ${event.meta} else '{}'::jsonb end)
                  || jsonb_build_object('series_exception_reason', ${input.reason ?? null}::text)`
              : undefined,
          })
          .where(eq(event.id, input.id));
        return { id: input.id };
      }),
    ),

  dismissBackblast: permissionProcedure(Permission.EntitiesManage)
    .input(
      z.object({
        id: dbIdSchema.describe("The workout to stop chasing"),
        kind: backblastDismissalKindSchema,
      }),
    )
    .route({
      method: "POST",
      path: "/id/{id}/backblast-dismissal",
      tags: ["event-instance"],
      summary: "Stop chasing a workout's missing backblast",
      description:
        "Records one way a workout's missing backblast should no longer be chased. The two kinds are separate: neither implies the other. Works for any workout, active or not. Repeating a call succeeds and keeps the first record. There is no way to undo a dismissal.",
    })
    .output(
      z.object({
        eventInstanceId: dbIdSchema.describe("The dismissed workout"),
        kind: backblastDismissalKindSchema,
      }),
    )
    .handler(async ({ context: ctx, input }) =>
      ctx.db.transaction(async (tx) => {
        // The lock keeps the workout in the org that is checked until the dismissal is saved.
        const [workout] = await tx
          .select({ orgId: schema.eventInstances.orgId })
          .from(schema.eventInstances)
          .where(eq(schema.eventInstances.id, input.id))
          .for("share");
        if (!workout) {
          throw new ORPCError("NOT_FOUND", { message: "Workout not found." });
        }
        await ctx.assertPermissionsOnOrg(workout.orgId, tx);

        const dismissal = { eventInstanceId: input.id, kind: input.kind };
        await tx
          .insert(backblastDismissals)
          .values(dismissal)
          .onConflictDoNothing();
        return dismissal;
      }),
    ),

  saveBackblast: editorProcedure
    .input(
      z.object({
        eventInstanceId: dbIdSchema
          .optional()
          .describe(
            "The event instance the backblast is for. Omit to create one (an unscheduled backblast); `orgId` and `eventTypeId` are then required.",
          ),
        orgId: dbIdSchema
          .optional()
          .describe(
            "The event's AO (or other org). Required on creation. Omit to keep the current org.",
          ),
        expectedOrgId: dbIdSchema
          .optional()
          .describe(
            "For an existing event, refuse the save with a conflict if its current org differs. This does not request a move. Ignored on creation.",
          ),
        startDate: dbDateSchema.describe("The event's date, YYYY-MM-DD"),
        name: z.string().trim().min(1).describe("The backblast title"),
        locationId: dbIdSchema
          .nullish()
          .describe(
            "Omit to keep the location or send null to clear it. An existing event with `formMetaKeys` always keeps its location.",
          ),
        eventTypeId: dbIdSchema
          .optional()
          .describe(
            "The event's event type. One the event already has keeps all of its types unless the save moves the event to another org; any other replaces them. Omit to leave them unchanged.",
          ),
        backblast: z.string().describe("The backblast as plain text"),
        backblastRich: z
          .array(z.record(z.string(), z.unknown()))
          .describe("The backblast as Slack Block Kit blocks"),
        backblastTs: z
          .number()
          .nullable()
          .describe(
            "Slack timestamp of the posted backblast, or null when it isn't posted",
          ),
        paxCount: z
          .number()
          .int()
          .min(0)
          .max(2_147_483_647)
          .nullable()
          .describe("Total PAX"),
        fngCount: z
          .number()
          .int()
          .min(0)
          .max(2_147_483_647)
          .nullable()
          .describe("Total FNGs"),
        meta: z
          .record(z.string(), z.unknown())
          .describe(
            "Replaces the event's `meta`, except that for an existing event with `formMetaKeys` only the listed keys change. The `weather` and `gloom_misery_index` keys are set by the API and ignored here.",
          ),
        formMetaKeys: z
          .array(z.string())
          .max(MAX_FILTER_IDS)
          .optional()
          .describe(
            "For an existing event, keep its date and location and update only these metadata keys. Listed keys absent from meta are cleared. Ignored on creation.",
          ),
        qUserId: dbIdSchema.describe("The Q"),
        coQUserIds: z
          .array(dbIdSchema)
          .max(MAX_FILTER_IDS)
          .describe("The Co-Qs"),
        paxUserIds: z
          .array(dbIdSchema)
          .max(MAX_FILTER_IDS)
          .describe(
            "Everyone else who attended. Someone also listed as Q or Co-Q keeps that type.",
          ),
      }),
    )
    .route({
      method: "POST",
      path: "/backblast",
      tags: ["event-instance"],
      summary: "Save a backblast",
      description:
        "Saves a backblast in one transaction: the event instance's fields, its event type, and its actual (not planned) attendance, which is replaced as a whole with each attendee's attendance type: `q` for the Q, `co_q` for Co-Qs, `pax` for everyone else. Without `eventInstanceId` it first creates the event instance, with the Q's planned attendance. The event must be active; every attendee must be an active user; a location or event type the save adds must be active and in the event's region. The stored weather reading is kept, and `gloom_misery_index` is worked out from its air temperature and `paxCount`.",
    })
    .output(
      z.object({
        eventInstanceId: z
          .number()
          .describe("The saved event instance, created when none was sent"),
        meta: z
          .record(z.string(), z.unknown())
          .describe("The event's `meta` as saved"),
      }),
    )
    .handler(({ context: ctx, input }) => saveBackblast(ctx, input)),

  captureWeather: editorProcedure
    .input(
      z.object({
        id: dbIdSchema.describe("The event instance"),
        locationId: dbIdSchema
          .optional()
          .describe(
            "Where to look up the weather, when it differs from the event's stored location",
          ),
      }),
    )
    .route({
      method: "POST",
      path: "/id/{id}/weather",
      tags: ["event-instance"],
      summary: "Capture an event's weather",
      description:
        "Returns the event's stored weather reading, or looks one up once (National Weather Service, falling back to Open-Meteo) at its location and start time and stores it in `meta.weather`. A stored reading is never replaced. Returns null, storing nothing, when there is nothing to store yet: the event has no location or start time (or an invalid one), the location has no coordinates, the workout hasn't started, or a weather source failed without answering and no other source had a reading. A later call tries again. Waits at most 8 seconds for the weather sources.",
    })
    .output(
      z.object({
        weather: z
          .record(z.string(), z.unknown())
          .nullable()
          .describe(
            "The stored reading: `status` is `captured` (with `source`, `observed_at` and `temperature_f`, plus `feels_like_f` and other conditions when the source reported them) or `unavailable`. Null when there is nothing to store yet.",
          ),
      }),
    )
    .handler(async ({ context: ctx, input }) => ({
      weather: await captureEventWeather(ctx, input),
    })),

  reassign: editorProcedure
    .input(
      z.object({
        eventInstanceIds: z
          .array(dbIdSchema)
          .min(1)
          .max(MAX_REASSIGN_IDS)
          .describe(
            `The event instances to move, active or not (at most ${MAX_REASSIGN_IDS}). A repeated id counts once.`,
          ),
        aoId: dbIdSchema.describe("Org ID of the AO to move them to"),
        eventTypeId: dbIdSchema.describe(
          "The event type that replaces all of their current ones",
        ),
      }),
    )
    .route({
      method: "POST",
      path: "/reassign",
      tags: ["event-instance"],
      summary: "Reassign event instances to an AO",
      description:
        "Moves the listed event instances to an AO and replaces each one's event types with the one sent, in one transaction: if any of them is refused, none changes. Every event instance must exist, the AO must be active, and the event type must be active and either nation-wide or from the AO's region. The caller must be an editor of the AO and of every org the event instances are in now. Nothing else on an event instance changes. Repeating a call has no further effect.",
    })
    .output(
      z.object({
        reassignedCount: z
          .number()
          .describe(
            "How many event instances now have that AO and event type through this call",
          ),
      }),
    )
    .handler(({ context: ctx, input }) => reassignEventInstances(ctx, input)),

  delete: editorProcedure
    .input(z.object({ id: z.coerce.number() }))
    .route({
      method: "DELETE",
      path: "/id/{id}",
      tags: ["event-instance"],
      summary: "Delete event instance",
      description: "Delete an event instance (hard delete)",
    })
    .handler(async ({ context: ctx, input }) => {
      const [instance] = await ctx.db
        .select()
        .from(schema.eventInstances)
        .where(eq(schema.eventInstances.id, input.id));

      if (!instance) {
        throw new ORPCError("NOT_FOUND", {
          message: "Event instance not found",
        });
      }

      // Editor, not admin: this soft delete is the same `isActive: false` write
      // `crupdate` already allows via its Status field.
      const roleCheckResult = await checkHasRoleOnOrg({
        orgId: instance.orgId,
        session: ctx.session,
        db: ctx.db,
        roleName: "editor",
      });
      if (!roleCheckResult.success) {
        throw new ORPCError("UNAUTHORIZED", {
          message: "You are not authorized to delete this event instance",
        });
      }

      // Soft delete for event instances
      await ctx.db
        .update(schema.eventInstances)
        .set({ isActive: false, deactivatedBySeriesEnd: false })
        .where(eq(schema.eventInstances.id, input.id));

      return { eventInstanceId: input.id };
    }),

  /**
   * Get upcoming events where the user is Q or Co-Q
   * Used for preblast selection menu
   */
  getUpcomingQs: protectedProcedure
    .input(
      z.object({
        userId: z.coerce.number(),
        regionOrgId: z.coerce.number(),
        /** Only return events without a posted preblast (preblast_ts IS NULL) */
        notPostedOnly: z
          .enum(["true", "false"])
          .optional()
          .default("true")
          .transform((v) => v === "true"),
      }),
    )
    .route({
      method: "GET",
      path: "/upcoming-qs",
      tags: ["event-instance"],
      summary: "Get upcoming events where user is Q/Co-Q",
      description:
        "Get events where the user has Q or Co-Q attendance for preblast creation",
    })
    .output(
      z.object({
        eventInstances: z
          .array(z.object({ ...qMenuEventFields, preblastTs: preblastTsField }))
          .describe(
            "Upcoming events where the user is Q or Co-Q, soonest first",
          ),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const aoOrg = aliasedTable(schema.orgs, "ao_org");

      // Get today's date in YYYY-MM-DD format
      const today = new Date().toISOString().split("T")[0]!;

      // Build where conditions
      const whereConditions = [
        // Event is active
        eq(schema.eventInstances.isActive, true),
        // Start date is today or later
        gte(schema.eventInstances.startDate, today),
        // User has planned attendance
        eq(schema.attendance.userId, input.userId),
        eq(schema.attendance.isPlanned, true),
        // Attendance is Q or Co-Q type
        inArray(schema.attendance.attendanceType, ["q", "co_q"]),
        // Event is in the region or a child org of the region
        or(
          eq(schema.eventInstances.orgId, input.regionOrgId),
          eq(aoOrg.parentId, input.regionOrgId),
        ),
      ];

      // Add preblast_ts IS NULL filter if notPostedOnly is true
      if (input.notPostedOnly) {
        whereConditions.push(isNull(schema.eventInstances.preblastTs));
      }

      const instances = await ctx.db
        .selectDistinct({
          id: schema.eventInstances.id,
          name: schema.eventInstances.name,
          startDate: schema.eventInstances.startDate,
          startTime: schema.eventInstances.startTime,
          orgId: schema.eventInstances.orgId,
          orgName: aoOrg.name,
          locationId: schema.eventInstances.locationId,
          seriesId: schema.eventInstances.seriesId,
          preblastTs: schema.eventInstances.preblastTs,
        })
        .from(schema.eventInstances)
        .leftJoin(aoOrg, eq(aoOrg.id, schema.eventInstances.orgId))
        .innerJoin(
          schema.attendance,
          eq(schema.attendance.eventInstanceId, schema.eventInstances.id),
        )
        .where(and(...whereConditions))
        .orderBy(
          asc(schema.eventInstances.startDate),
          asc(schema.eventInstances.startTime),
        );

      return { eventInstances: instances };
    }),

  /**
   * Get past events where the user is Q or Co-Q
   * Used for backblast selection menu
   */
  getPastQs: protectedProcedure
    .input(
      z.object({
        userId: z.coerce.number(),
        regionOrgId: z.coerce.number(),
        /** Only return events without a posted backblast (backblast_ts IS NULL) */
        notPostedOnly: z
          .enum(["true", "false"])
          .optional()
          .default("true")
          .transform((v) => v === "true"),
      }),
    )
    .route({
      method: "GET",
      path: "/past-qs",
      tags: ["event-instance"],
      summary: "Get past events where user is Q/Co-Q",
      description:
        "Get past events where the user has Q or Co-Q attendance for backblast creation",
    })
    .output(
      z.object({
        eventInstances: z
          .array(
            z.object({ ...qMenuEventFields, backblastTs: backblastTsField }),
          )
          .describe("Past events where the user was Q or Co-Q, latest first"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const aoOrg = aliasedTable(schema.orgs, "ao_org");

      // Get today's date in YYYY-MM-DD format
      const today = new Date().toISOString().split("T")[0]!;

      // Build where conditions
      const whereConditions = [
        // Event is active
        eq(schema.eventInstances.isActive, true),
        // Start date is today or earlier (past events)
        sql`${schema.eventInstances.startDate} <= ${today}`,
        // User has planned attendance
        eq(schema.attendance.userId, input.userId),
        eq(schema.attendance.isPlanned, true),
        // Attendance is Q or Co-Q type
        inArray(schema.attendance.attendanceType, ["q", "co_q"]),
        // Event is in the region or a child org of the region
        or(
          eq(schema.eventInstances.orgId, input.regionOrgId),
          eq(aoOrg.parentId, input.regionOrgId),
        ),
      ];

      // Add backblast_ts IS NULL filter if notPostedOnly is true
      if (input.notPostedOnly) {
        whereConditions.push(isNull(schema.eventInstances.backblastTs));
      }

      const instances = await ctx.db
        .selectDistinct({
          id: schema.eventInstances.id,
          name: schema.eventInstances.name,
          startDate: schema.eventInstances.startDate,
          startTime: schema.eventInstances.startTime,
          orgId: schema.eventInstances.orgId,
          orgName: aoOrg.name,
          locationId: schema.eventInstances.locationId,
          seriesId: schema.eventInstances.seriesId,
          backblastTs: schema.eventInstances.backblastTs,
        })
        .from(schema.eventInstances)
        .leftJoin(aoOrg, eq(aoOrg.id, schema.eventInstances.orgId))
        .innerJoin(
          schema.attendance,
          eq(schema.attendance.eventInstanceId, schema.eventInstances.id),
        )
        .where(and(...whereConditions))
        .orderBy(
          desc(schema.eventInstances.startDate),
          desc(schema.eventInstances.startTime),
        );

      return { eventInstances: instances };
    }),

  /**
   * Get past events without any Q or Co-Q assigned
   * Used for backblast selection menu "unclaimed events" section
   */
  getEventsWithoutQ: protectedProcedure
    .input(
      z.object({
        regionOrgId: z.coerce.number(),
        /** Only return events without a posted backblast (backblast_ts IS NULL) */
        notPostedOnly: z
          .enum(["true", "false"])
          .optional()
          .default("true")
          .transform((v) => v === "true"),
        /** Maximum number of events to return */
        limit: z.coerce.number().optional().default(20),
      }),
    )
    .route({
      method: "GET",
      path: "/without-q",
      tags: ["event-instance"],
      summary: "Get past events without Q assigned",
      description: "Get past events that have no Q or Co-Q attendance assigned",
    })
    .output(
      z.object({
        eventInstances: z
          .array(
            z.object({ ...qMenuEventFields, backblastTs: backblastTsField }),
          )
          .describe("Past events with no planned Q or Co-Q, latest first"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const aoOrg = aliasedTable(schema.orgs, "ao_org");

      // Get today's date in YYYY-MM-DD format
      const today = new Date().toISOString().split("T")[0]!;

      // Planned Q or Co-Q attendance on the outer row's event instance,
      // correlated on event_instance_id so it can be checked per event.
      const plannedQOnEvent = ctx.db
        .select({ one: sql`1` })
        .from(schema.attendance)
        .where(
          and(
            eq(schema.attendance.eventInstanceId, schema.eventInstances.id),
            eq(schema.attendance.isPlanned, true),
            inArray(schema.attendance.attendanceType, ["q", "co_q"]),
          ),
        );

      // Build where conditions
      const whereConditions = [
        // Event is active
        eq(schema.eventInstances.isActive, true),
        // Start date is today or earlier (past events)
        sql`${schema.eventInstances.startDate} <= ${today}`,
        // Event is in the region or a child org of the region
        or(
          eq(schema.eventInstances.orgId, input.regionOrgId),
          eq(aoOrg.parentId, input.regionOrgId),
        ),
        // Exclude events that have Q or Co-Q
        notExists(plannedQOnEvent),
      ];

      // Add backblast_ts IS NULL filter if notPostedOnly is true
      if (input.notPostedOnly) {
        whereConditions.push(isNull(schema.eventInstances.backblastTs));
      }

      const instances = await ctx.db
        .selectDistinct({
          id: schema.eventInstances.id,
          name: schema.eventInstances.name,
          startDate: schema.eventInstances.startDate,
          startTime: schema.eventInstances.startTime,
          orgId: schema.eventInstances.orgId,
          orgName: aoOrg.name,
          locationId: schema.eventInstances.locationId,
          seriesId: schema.eventInstances.seriesId,
          backblastTs: schema.eventInstances.backblastTs,
        })
        .from(schema.eventInstances)
        .leftJoin(aoOrg, eq(aoOrg.id, schema.eventInstances.orgId))
        .where(and(...whereConditions))
        .orderBy(
          desc(schema.eventInstances.startDate),
          desc(schema.eventInstances.startTime),
        )
        .limit(input.limit);

      return { eventInstances: instances };
    }),

  // Public so a region's website can show its schedule and who is Q without a
  // credential. Callers without a session user see only what
  // `publicInstanceFilter` allows, never `meta`, and no per-user data:
  // `userId` is ignored for them.
  calendarHomeSchedule: publicReadProcedure
    .input(
      z.object({
        userId: dbIdSchema
          .optional()
          .describe(
            "User whose planned attendance sets userAttending and userIsQ and filters onlyUserEvents. Ignored for callers with no session (no credential, or an API key holding no role).",
          ),
        regionOrgId: dbIdSchema.describe(
          "Region whose AOs' events are listed when aoOrgIds is not given",
        ),
        aoOrgIds: idListSchema
          .optional()
          .describe(
            `AO org IDs to list events for, in place of the region's AOs (at most ${MAX_FILTER_IDS})`,
          ),
        startDate: dbDateSchema
          .optional()
          .describe(
            "First date to list events from (YYYY-MM-DD); defaults to today (UTC)",
          ),
        eventTypeIds: idListSchema
          .optional()
          .describe(
            `Only events having at least one of these event types (at most ${MAX_FILTER_IDS})`,
          ),
        // Use transform instead of coerce for booleans to handle "false" string correctly
        openQOnly: z
          .union([z.boolean(), z.string()])
          .transform((val) => val === true || val === "true")
          .optional()
          .default(false)
          .describe("Only events with no planned Q or Co-Q"),
        onlyUserEvents: z
          .union([z.boolean(), z.string()])
          .transform((val) => val === true || val === "true")
          .optional()
          .default(false)
          .describe(
            "Only events the user has planned attendance at. Needs userId from a caller with a session; lists nothing for callers with no session.",
          ),
        limit: z.coerce
          .number()
          .int()
          .min(1)
          .max(MAX_CALENDAR_HOME_LIMIT)
          .optional()
          .default(45)
          .describe(
            `Most events to return (at most ${MAX_CALENDAR_HOME_LIMIT})`,
          ),
      }),
    )
    .route({
      method: "GET",
      path: "/calendar-home-schedule",
      tags: ["event-instance"],
      summary: "Get calendar home schedule",
      description:
        "Get events for calendar home view with Q info and user attendance status. Needs no credential. A caller with no session (no credential, or an API key holding no role) gets only active, non-private instances under active orgs, series and locations, and only their active event types under active orgs; `meta` is null and `userId` is ignored.",
    })
    .output(
      z.object({
        events: z
          .array(
            z.object({
              id: z.number().describe("Event instance ID"),
              name: z.string().describe("Event instance name"),
              startDate: z.string().describe("Start date (YYYY-MM-DD)"),
              startTime: z.string().nullable().describe("Start time (HHMM)"),
              orgId: z
                .number()
                .describe("ID of the AO or region the event is at"),
              orgName: z
                .string()
                .nullable()
                .describe("Name of that AO or region"),
              seriesId: z
                .number()
                .nullable()
                .describe("ID of the series the instance belongs to"),
              seriesName: z.string().nullable().describe("Series name"),
              seriesException: z
                .enum(SeriesException)
                .nullable()
                .describe(
                  `How this instance departs from its series: ${SeriesException.join(", ")}`,
                ),
              meta: z
                .unknown()
                .nullable()
                .describe(
                  "Free-form event instance metadata (JSON), such as Slack channel settings. Null for callers with no session.",
                ),
              hasPreblast: z
                .boolean()
                .describe("Whether a preblast has been posted"),
              eventTypes: z
                .array(
                  z.object({
                    id: z.number().describe("Event type ID"),
                    name: z.string().describe("Event type name"),
                  }),
                )
                .describe("The instance's event types"),
              plannedQs: z
                .string()
                .nullable()
                .describe(
                  'F3 names of the planned Q and Co-Qs, comma-separated, with "Unnamed" for one whose F3 name is missing or empty; null only when the event has no planned Q or Co-Q',
                ),
              userAttending: z
                .boolean()
                .describe(
                  "Whether the user has planned attendance. False for callers with no session.",
                ),
              userIsQ: z
                .boolean()
                .describe(
                  "Whether the user is a planned Q or Co-Q. False for callers with no session.",
                ),
            }),
          )
          .describe("Events from the start date on, soonest first"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const aoOrg = aliasedTable(schema.orgs, "ao_org");
      const instanceId = schema.eventInstances.id;
      const isAnonymous = !ctx.session?.user;
      // The org-chain checks in publicInstanceFilter stop at
      // ORG_TREE_MAX_DEPTH; this scan warns operators when a deeper chain
      // exists.
      if (isAnonymous) void logIfOrgTreeExceedsMaxDepth(ctx.db);
      const userId = isAnonymous ? undefined : input.userId;
      if (input.onlyUserEvents && userId === undefined) {
        if (!isAnonymous) {
          throw new ORPCError("BAD_REQUEST", {
            message: "onlyUserEvents needs userId",
          });
        }
        return { events: [] };
      }

      const startDate =
        input.startDate ?? new Date().toISOString().split("T")[0]!;

      const plannedAttendance = (...where: (SQL | undefined)[]) =>
        ctx.db
          .select({ one: sql`1` })
          .from(schema.attendance)
          .where(
            and(
              eq(schema.attendance.eventInstanceId, instanceId),
              eq(schema.attendance.isPlanned, true),
              ...where,
            ),
          );
      const isLeader = inArray(schema.attendance.attendanceType, ["q", "co_q"]);
      const isUser =
        userId === undefined ? undefined : eq(schema.attendance.userId, userId);

      // Every filter, the attendance and event-type ones included, runs before
      // the limit so events that don't match never take a place on the page.
      // The response's event types and attendance are then read only for the
      // events on the page.
      const page = ctx.db.$with("home_page").as(
        ctx.db
          .select({ id: instanceId })
          .from(schema.eventInstances)
          .leftJoin(aoOrg, eq(aoOrg.id, schema.eventInstances.orgId))
          .leftJoin(
            seriesEvent,
            eq(seriesEvent.id, schema.eventInstances.seriesId),
          )
          .leftJoin(
            schema.locations,
            eq(schema.locations.id, schema.eventInstances.locationId),
          )
          .where(
            and(
              isAnonymous
                ? publicInstanceFilter()
                : eq(schema.eventInstances.isActive, true),
              gte(schema.eventInstances.startDate, startDate),
              // Specific AOs, or else every AO directly under the region.
              input.aoOrgIds?.length
                ? inArray(schema.eventInstances.orgId, input.aoOrgIds)
                : eq(aoOrg.parentId, input.regionOrgId),
              input.eventTypeIds?.length
                ? exists(
                    ctx.db
                      .select({ one: sql`1` })
                      .from(schema.eventInstancesXEventTypes)
                      .innerJoin(
                        schema.eventTypes,
                        eq(
                          schema.eventTypes.id,
                          schema.eventInstancesXEventTypes.eventTypeId,
                        ),
                      )
                      .where(
                        and(
                          eq(
                            schema.eventInstancesXEventTypes.eventInstanceId,
                            instanceId,
                          ),
                          inArray(
                            schema.eventInstancesXEventTypes.eventTypeId,
                            input.eventTypeIds,
                          ),
                          isAnonymous ? publicEventTypeFilter() : undefined,
                        ),
                      ),
                  )
                : undefined,
              input.openQOnly
                ? notExists(plannedAttendance(isLeader))
                : undefined,
              input.onlyUserEvents
                ? exists(plannedAttendance(isUser))
                : undefined,
            ),
          )
          .orderBy(
            asc(schema.eventInstances.startDate),
            asc(schema.eventInstances.startTime),
            asc(instanceId),
          )
          .limit(input.limit),
      );

      const events = await ctx.db
        .with(page)
        .select({
          id: instanceId,
          name: schema.eventInstances.name,
          startDate: schema.eventInstances.startDate,
          startTime: schema.eventInstances.startTime,
          orgId: schema.eventInstances.orgId,
          orgName: aoOrg.name,
          seriesId: schema.eventInstances.seriesId,
          seriesName: seriesEvent.name,
          seriesException: schema.eventInstances.seriesException,
          // Anonymous callers never get meta, so it is not read for them.
          meta: isAnonymous
            ? sql<unknown>`NULL`.as("meta")
            : schema.eventInstances.meta,
          hasPreblast: sql<boolean>`${schema.eventInstances.preblastTs} IS NOT NULL`,
          eventTypes: sql<{ id: number; name: string }[]>`(
            SELECT COALESCE(
              json_agg(
                json_build_object(
                  'id', ${schema.eventTypes.id},
                  'name', ${schema.eventTypes.name}
                )
                ORDER BY ${schema.eventTypes.name}, ${schema.eventTypes.id}
              ),
              '[]'::json
            )
            FROM ${schema.eventInstancesXEventTypes}
            JOIN ${schema.eventTypes}
              ON ${schema.eventTypes.id} = ${schema.eventInstancesXEventTypes.eventTypeId}
            WHERE ${and(
              eq(schema.eventInstancesXEventTypes.eventInstanceId, instanceId),
              isAnonymous ? publicEventTypeFilter() : undefined,
            )}
          )`,
          plannedQs: sql<string | null>`(
            SELECT string_agg(COALESCE(NULLIF(u.f3_name, ''), 'Unnamed'), ', ')
            FROM attendance a
            JOIN users u ON u.id = a.user_id
            WHERE a.event_instance_id = ${instanceId}
              AND a.is_planned = true
              AND a.attendance_type IN ('q', 'co_q')
          )`,
          userAttending:
            userId === undefined
              ? sql<boolean>`false`
              : exists(plannedAttendance(isUser)).mapWith(Boolean),
          userIsQ:
            userId === undefined
              ? sql<boolean>`false`
              : exists(plannedAttendance(isUser, isLeader)).mapWith(Boolean),
        })
        .from(page)
        .innerJoin(schema.eventInstances, eq(instanceId, page.id))
        .leftJoin(aoOrg, eq(aoOrg.id, schema.eventInstances.orgId))
        .leftJoin(
          seriesEvent,
          eq(seriesEvent.id, schema.eventInstances.seriesId),
        )
        .orderBy(
          asc(schema.eventInstances.startDate),
          asc(schema.eventInstances.startTime),
          asc(instanceId),
        );

      return { events };
    }),
};
