import { ORPCError } from "@orpc/server";
import { z } from "zod";

import {
  aliasedTable,
  and,
  asc,
  countDistinct,
  eq,
  ilike,
  inArray,
  or,
  schema,
  sql,
} from "@acme/db";
import type { ActiveRequestType } from "@acme/shared/app/enums";
import { DayOfWeek } from "@acme/shared/app/enums";
import { RequestType, UpdateRequestStatus } from "@acme/shared/app/enums";
import { arrayOrSingle, parseSorting } from "@acme/shared/app/functions";
import type { UpdateRequestOrgIdFields } from "@acme/validators/request-schemas";
import {
  CreateAOAndLocationAndEventSchema,
  CreateEventSchema,
  DeleteAOSchema,
  DeleteEventSchema,
  EditAOAndLocationSchema,
  EditEventSchema,
  MoveAOToDifferentLocationSchema,
  MoveAOToDifferentRegionSchema,
  MoveAOToNewLocationSchema,
  MoveEventToDifferentAOSchema,
  MoveEventToNewAOSchema,
  MoveEventToNewLocationSchema,
} from "@acme/validators/request-schemas";

import type { UpdateRequestData } from "../lib/types";
import type { Context } from "../shared";

import {
  checkHasRoleOnOrg,
  checkHasRolesOnOrgs,
} from "../check-has-role-on-org";
import { getEditableOrgIdsForUser } from "../get-editable-org-ids";
import { getSortingColumns } from "../get-sorting-columns";
import { checkUpdatePermissions } from "../lib/check-update-permissions";
import { paginationFields, resolvePagination } from "../lib/pagination";
import type { CreatedEntityIds } from "../lib/update-request-handlers";
import {
  handleCreateEvent,
  handleCreateLocationAndEvent,
  handleDeleteAO,
  handleDeleteEvent,
  handleEditAOAndLocation,
  handleEditEvent,
  handleMoveAOToDifferentLocation,
  handleMoveAOToDifferentRegion,
  handleMoveAOToNewLocation,
  handleMoveEventToDifferentAO,
  handleMoveEventToNewAO,
  handleMoveEventToNewLocation,
  recordUpdateRequest,
} from "../lib/update-request-handlers";
import { notifyMapDataChange } from "../lib/webhook-events";
import { logDebug, logError } from "../logger";
import { notifyMapChangeRequest } from "../services/map-request-notification";
import { editorProcedure, protectedProcedure } from "../shared";
import { withPagination } from "../with-pagination";

const ValidateSubmissionByAdminSchema = z.discriminatedUnion("requestType", [
  CreateAOAndLocationAndEventSchema,
  CreateEventSchema,
  EditEventSchema,
  EditAOAndLocationSchema,
  MoveAOToDifferentRegionSchema,
  MoveAOToDifferentLocationSchema,
  MoveAOToNewLocationSchema,
  MoveEventToDifferentAOSchema,
  MoveEventToNewAOSchema,
  MoveEventToNewLocationSchema,
  DeleteEventSchema,
  DeleteAOSchema,
]);

const USES_ORIGINAL_IDS: readonly string[] = [
  "edit_ao_and_location",
  "create_event",
  "edit_event",
];

const normalizeAdminRequestInput = (input: unknown) => {
  const source =
    input && typeof input === "object"
      ? (input as Record<string, unknown>)
      : {};
  const normalized = { ...source };
  const meta =
    normalized.meta && typeof normalized.meta === "object"
      ? (normalized.meta as Record<string, unknown>)
      : {};
  const usesOriginalIds = USES_ORIGINAL_IDS.includes(
    String(normalized.requestType),
  );

  if (usesOriginalIds) {
    normalized.originalRegionId ??= normalized.regionId;
    normalized.originalAoId ??= normalized.aoId;
    normalized.originalLocationId ??= normalized.locationId;
    normalized.originalEventId ??= normalized.eventId;
  }

  if (normalized.requestType === "create_ao_and_location_and_event") {
    normalized.originalRegionId ??=
      meta.originalRegionId ?? normalized.regionId;
  }

  if (normalized.requestType === "move_event_to_different_ao") {
    normalized.originalRegionId ??= meta.originalRegionId;
    normalized.originalAoId ??= meta.originalAoId;
    normalized.originalEventId ??= meta.originalEventId ?? normalized.eventId;
    normalized.newRegionId ??= meta.newRegionId ?? normalized.regionId;
    normalized.newAoId ??= meta.newAoId ?? normalized.aoId;
    normalized.newLocationId ??= meta.newLocationId ?? normalized.locationId;
  }

  if (normalized.requestType === "move_ao_to_different_location") {
    normalized.originalRegionId ??=
      meta.originalRegionId ?? normalized.regionId;
    normalized.originalAoId ??= meta.originalAoId ?? normalized.aoId;
    normalized.originalLocationId ??= meta.originalLocationId;
    normalized.newLocationId ??= meta.newLocationId ?? normalized.locationId;
    // No distinct target location was selected: null newLocationId so
    // handleMoveAOToDifferentLocation creates one from the submitted address.
    if (normalized.newLocationId === normalized.originalLocationId) {
      normalized.newLocationId = null;
    }
  }

  if (normalized.requestType === "move_ao_to_new_location") {
    normalized.originalRegionId ??=
      meta.originalRegionId ?? normalized.regionId;
    normalized.originalAoId ??= meta.originalAoId ?? normalized.aoId;
    normalized.originalLocationId ??=
      meta.originalLocationId ?? normalized.locationId;
  }

  if (normalized.requestType === "move_ao_to_different_region") {
    normalized.originalRegionId ??= meta.originalRegionId;
    normalized.originalAoId ??= meta.originalAoId ?? normalized.aoId;
    // The review form's RegionSelectField binds to `regionId`, and for this
    // request type the stored `regionId` column IS the destination region
    // (recordUpdateRequest writes newRegionId into regionId). An `??=` here let
    // the originally-requested meta.newRegionId shadow a reviewer's edit, so an
    // admin who changed the destination was silently ignored. Honor an
    // explicitly-submitted positive regionId over meta.newRegionId. (#8)
    const submittedRegionId =
      typeof normalized.regionId === "number" && normalized.regionId > 0
        ? normalized.regionId
        : undefined;
    normalized.newRegionId =
      submittedRegionId ?? normalized.newRegionId ?? meta.newRegionId;
  }

  if (normalized.requestType === "move_event_to_new_ao") {
    normalized.originalRegionId ??=
      meta.originalRegionId ?? normalized.regionId;
    normalized.originalAoId ??= meta.originalAoId ?? normalized.aoId;
    normalized.originalEventId ??= meta.originalEventId ?? normalized.eventId;
    normalized.originalLocationId ??=
      meta.originalLocationId ?? normalized.locationId;
    normalized.newLocationId ??= meta.newLocationId ?? normalized.locationId;
  }

  if (normalized.requestType === "move_event_to_new_location") {
    normalized.originalRegionId ??=
      meta.originalRegionId ?? normalized.regionId;
    normalized.originalEventId ??= meta.originalEventId ?? normalized.eventId;
    normalized.originalLocationId ??=
      meta.originalLocationId ?? normalized.locationId;
  }

  if (normalized.requestType === "delete_event") {
    normalized.originalRegionId ??=
      meta.originalRegionId ?? normalized.regionId;
    normalized.originalEventId ??= meta.originalEventId ?? normalized.eventId;
  }

  if (normalized.requestType === "delete_ao") {
    normalized.originalRegionId ??=
      meta.originalRegionId ?? normalized.regionId;
    normalized.originalAoId ??= meta.originalAoId ?? normalized.aoId;
  }

  return normalized;
};

const updateRequestMutationOutput = z.object({
  status: z.enum(UpdateRequestStatus).describe("The status of the request"),
  updateRequest: z.object({
    id: z.string().describe("Request ID"),
  }),
});

/**
 * Requests visible to an editor of `orgIds`. `regionId` holds the destination
 * of a move, so the source region and AO (kept in `meta`) count too.
 */
const requestScope = (orgIds: number[]) => {
  const textIds = orgIds.map(String);
  return or(
    inArray(schema.updateRequests.regionId, orgIds),
    inArray(schema.updateRequests.aoId, orgIds),
    inArray(sql`${schema.updateRequests.meta}->>'originalRegionId'`, textIds),
    inArray(sql`${schema.updateRequests.meta}->>'originalAoId'`, textIds),
  );
};

export const requestRouter = {
  all: editorProcedure
    .input(
      z
        .object({
          ...paginationFields("requests"),
          sorting: parseSorting().describe(
            "Sort results by field(s). Format: [{ id: 'fieldName', desc: true/false }]. Available fields: id, status, requestType, regionName, aoName, workoutName, dayOfWeek, startTime, endTime, description, locationAddress, submittedBy, created.",
          ),
          searchTerm: z
            .string()
            .optional()
            .describe(
              "Search requests by submitter name, event name, description, location info, or AO name.",
            ),
          onlyMine: z.coerce
            .boolean()
            .optional()
            .describe(
              "Deprecated and ignored. Results are always limited to requests affecting regions or AOs where the requester has editor or admin role, unless they hold a Nation-level role.",
            ),
          statuses: arrayOrSingle(z.enum(UpdateRequestStatus))
            .optional()
            .describe(
              "Filter requests by status. Matches requests with ANY of the given statuses (pending, approved, rejected, reverted).",
            ),
        })
        .optional(),
    )
    .route({
      method: "GET",
      path: "/",
      tags: ["request"],
      summary: "List all requests",
      description:
        "Get a paginated list of map change requests with optional filtering and sorting. Limited to requests affecting regions or AOs where the requester has editor or admin role, unless they hold a Nation-level role.",
    })
    .output(
      z.object({
        requests: z
          .array(
            z.object({
              id: z.string().describe("The unique identifier of the request"),
              submittedBy: z.string().describe("The email of the submitter"),
              submitterValidated: z
                .boolean()
                .nullable()
                .describe("Whether the submitter is validated"),
              oldWorkoutName: z
                .string()
                .nullable()
                .describe("The name of the old workout"),
              newWorkoutName: z
                .string()
                .nullable()
                .describe("The name of the new workout"),
              oldRegionName: z
                .string()
                .nullable()
                .describe("The name of the old region"),
              newRegionName: z
                .string()
                .nullable()
                .describe("The name of the new region"),
              oldAoName: z
                .string()
                .nullable()
                .describe("The name of the old ao"),
              newAoName: z
                .string()
                .nullable()
                .describe("The name of the new ao"),
              oldDayOfWeek: z
                .string()
                .nullable()
                .describe("The day of the week of the old workout"),
              newDayOfWeek: z
                .string()
                .nullable()
                .describe("The day of the week of the new workout"),
              oldStartTime: z
                .string()
                .nullable()
                .describe("The start time of the old workout"),
              newStartTime: z
                .string()
                .nullable()
                .describe("The start time of the new workout"),
              oldEndTime: z
                .string()
                .nullable()
                .describe("The end time of the old workout"),
              newEndTime: z
                .string()
                .nullable()
                .describe("The end time of the new workout"),
              oldDescription: z
                .string()
                .nullable()
                .describe("The description of the old workout"),
              newDescription: z
                .string()
                .nullable()
                .describe("The description of the new workout"),
              oldLocationAddress: z
                .string()
                .nullable()
                .describe("The address of the old location"),
              newLocationAddress: z
                .string()
                .nullable()
                .describe("The address of the new location"),
              oldLocationAddress2: z
                .string()
                .nullable()
                .describe("The address 2 of the old location"),
              newLocationAddress2: z
                .string()
                .nullable()
                .describe("The address 2 of the new location"),
              oldLocationCity: z
                .string()
                .nullable()
                .describe("The city of the old location"),
              newLocationCity: z
                .string()
                .nullable()
                .describe("The city of the new location"),
              oldLocationState: z
                .string()
                .nullable()
                .describe("The state of the old location"),
              newLocationState: z
                .string()
                .nullable()
                .describe("The state of the new location"),
              oldLocationCountry: z
                .string()
                .nullable()
                .describe("The country of the old location"),
              newLocationCountry: z
                .string()
                .nullable()
                .describe("The country of the new location"),
              oldLocationZipCode: z
                .string()
                .nullable()
                .describe("The zip code of the old location"),
              newLocationZipCode: z
                .string()
                .nullable()
                .describe("The zip code of the new location"),
              oldLocationLat: z
                .number()
                .nullable()
                .describe("The latitude of the old location"),
              newLocationLat: z
                .number()
                .nullable()
                .describe("The latitude of the new location"),
              oldLocationLng: z
                .number()
                .nullable()
                .describe("The longitude of the old location"),
              newLocationLng: z
                .number()
                .nullable()
                .describe("The longitude of the new location"),
              created: z.string().describe("The date the request was created"),
              status: z
                .enum(UpdateRequestStatus)
                .describe("The status of the request"),
              requestType: z.string().describe("The type of the request"),
            }),
          )
          .describe("List of requests"),
        totalCount: z.number().describe("The total number of requests"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const oldAoOrg = aliasedTable(schema.orgs, "old_ao_org");
      const oldRegionOrg = aliasedTable(schema.orgs, "old_region_org");
      const oldLocation = aliasedTable(schema.locations, "old_location");
      const oldEvent = aliasedTable(schema.events, "old_event");
      const newRegionOrg = aliasedTable(schema.orgs, "new_region_org");

      const { limit, offset, usePagination } = resolvePagination({
        pageSize: input?.pageSize,
        pageIndex: input?.pageIndex,
        defaultPageSize: 10,
      });

      // Requests carry submitter emails, so they're always scoped to the
      // caller's orgs.
      const { editableOrgs, isNationAdmin } =
        await getEditableOrgIdsForUser(ctx);
      if (editableOrgs.length === 0 && !isNationAdmin) {
        return { requests: [], totalCount: 0 };
      }

      const where = and(
        input?.statuses?.length
          ? inArray(schema.updateRequests.status, input.statuses)
          : undefined,
        input?.searchTerm
          ? or(
              ilike(schema.updateRequests.submittedBy, `%${input.searchTerm}%`),
              ilike(schema.updateRequests.eventName, `%${input.searchTerm}%`),
              ilike(
                schema.updateRequests.eventDescription,
                `%${input.searchTerm}%`,
              ),
              ilike(schema.updateRequests.aoName, `%${input.searchTerm}%`),
              ilike(
                schema.updateRequests.locationName,
                `%${input.searchTerm}%`,
              ),
              ilike(
                schema.updateRequests.locationDescription,
                `%${input.searchTerm}%`,
              ),
            )
          : undefined,
        isNationAdmin
          ? undefined
          : requestScope(editableOrgs.map((org) => org.id)),
      );

      const sortedColumns = getSortingColumns(
        input?.sorting,
        {
          id: schema.updateRequests.id,
          status: schema.updateRequests.status,
          requestType: schema.updateRequests.requestType,
          regionName: newRegionOrg.name,
          aoName: schema.updateRequests.aoName,
          workoutName: schema.updateRequests.eventName,
          dayOfWeek: schema.updateRequests.eventDayOfWeek,
          startTime: schema.updateRequests.eventStartTime,
          endTime: schema.updateRequests.eventEndTime,
          description: schema.updateRequests.eventDescription,
          locationAddress: schema.updateRequests.locationAddress,
          locationAddress2: schema.updateRequests.locationAddress2,
          locationCity: schema.updateRequests.locationCity,
          locationState: schema.updateRequests.locationState,
          locationZip: schema.updateRequests.locationZip,
          locationCountry: schema.updateRequests.locationCountry,
          latitude: schema.updateRequests.locationLat,
          longitude: schema.updateRequests.locationLng,
          submittedBy: schema.updateRequests.submittedBy,
          created: schema.updateRequests.created,
        },
        "id",
      ).concat(asc(schema.updateRequests.id));

      const select = {
        id: schema.updateRequests.id,
        submittedBy: schema.updateRequests.submittedBy,
        submitterValidated: schema.updateRequests.submitterValidated,
        oldWorkoutName: oldEvent.name,
        newWorkoutName: schema.updateRequests.eventName,
        oldRegionName: oldRegionOrg.name,
        newRegionName: newRegionOrg.name,
        oldAoName: oldAoOrg.name,
        newAoName: schema.updateRequests.aoName,
        oldDayOfWeek: oldEvent.dayOfWeek,
        newDayOfWeek: schema.updateRequests.eventDayOfWeek,
        oldStartTime: oldEvent.startTime,
        newStartTime: schema.updateRequests.eventStartTime,
        oldEndTime: oldEvent.endTime,
        newEndTime: schema.updateRequests.eventEndTime,
        oldDescription: oldEvent.description,
        newDescription: schema.updateRequests.eventDescription,
        oldLocationAddress: oldLocation.addressStreet,
        newLocationAddress: schema.updateRequests.locationAddress,
        oldLocationAddress2: oldLocation.addressStreet2,
        newLocationAddress2: schema.updateRequests.locationAddress2,
        oldLocationCity: oldLocation.addressCity,
        newLocationCity: schema.updateRequests.locationCity,
        oldLocationState: oldLocation.addressState,
        newLocationState: schema.updateRequests.locationState,
        oldLocationCountry: oldLocation.addressCountry,
        newLocationCountry: schema.updateRequests.locationCountry,
        oldLocationZipCode: oldLocation.addressZip,
        newLocationZipCode: schema.updateRequests.locationZip,
        oldLocationLat: oldLocation.latitude,
        newLocationLat: schema.updateRequests.locationLat,
        oldLocationLng: oldLocation.longitude,
        newLocationLng: schema.updateRequests.locationLng,
        created: schema.updateRequests.created,
        status: schema.updateRequests.status,
        requestType: schema.updateRequests.requestType,
      };

      const [totalCount] = await ctx.db
        .select({ count: countDistinct(schema.updateRequests.id) })
        .from(schema.updateRequests)
        .where(where);

      const query = ctx.db
        .select(select)
        .from(schema.updateRequests)
        .leftJoin(
          newRegionOrg,
          eq(schema.updateRequests.regionId, newRegionOrg.id),
        )
        .leftJoin(oldEvent, eq(schema.updateRequests.eventId, oldEvent.id))
        .leftJoin(
          oldAoOrg,
          eq(
            oldAoOrg.id,
            sql<number>`COALESCE(${oldEvent.orgId}, ${schema.updateRequests.aoId})`,
          ),
        )
        .leftJoin(oldRegionOrg, eq(oldRegionOrg.id, oldAoOrg.parentId))
        .leftJoin(
          oldLocation,
          eq(
            oldLocation.id,
            sql<number>`COALESCE(${oldEvent.locationId}, ${schema.updateRequests.locationId})`,
          ),
        )
        .where(where);

      const requests = usePagination
        ? await withPagination(query.$dynamic(), sortedColumns, offset, limit)
        : await query.orderBy(...sortedColumns).limit(limit);

      return { requests, totalCount: totalCount?.count ?? 0 };
    }),
  byId: editorProcedure
    .input(
      z.object({
        id: z.string().describe("The unique identifier of the request"),
      }),
    )
    .route({
      method: "GET",
      path: "/id/{id}",
      tags: ["request"],
      summary: "Get request by ID",
      description:
        "Retrieve detailed information about a specific map change request including the proposed changes and current status. Returns null for requests that do not affect a region or AO where the requester has editor or admin role.",
    })
    .output(
      z.object({
        request: z
          .object({
            id: z.string().describe("Request ID"),
            token: z.string().describe("Request token"),
            regionId: z.number().describe("Region ID"),
            eventId: z.number().nullable().describe("Event ID"),
            eventTypeIds: z
              .array(z.number())
              .nullable()
              .describe("Event type IDs"),
            eventTag: z.string().nullable().describe("Event tag"),
            eventSeriesId: z.number().nullable().describe("Event series ID"),
            eventIsSeries: z
              .boolean()
              .nullable()
              .describe("Whether the event is a series"),
            eventIsActive: z
              .boolean()
              .nullable()
              .describe("Whether the event is active"),
            eventHighlight: z
              .boolean()
              .nullable()
              .describe("Whether the event is highlighted"),
            eventStartDate: z.string().nullable().describe("Event start date"),
            eventEndDate: z.string().nullable().describe("Event end date"),
            eventStartTime: z.string().nullable().describe("Event start time"),
            eventEndTime: z.string().nullable().describe("Event end time"),
            eventDayOfWeek: z
              .enum(DayOfWeek)
              .nullable()
              .describe("Event day of week"),
            eventName: z.string().nullable().describe("Event name"),
            eventDescription: z
              .string()
              .nullable()
              .describe("Event description"),
            eventRecurrencePattern: z
              .string()
              .nullable()
              .describe("Event recurrence pattern"),
            eventRecurrenceInterval: z
              .number()
              .nullable()
              .describe("Event recurrence interval"),
            eventIndexWithinInterval: z
              .number()
              .nullable()
              .describe("Event index within interval"),
            eventMeta: z.any().nullable().describe("Event metadata"),
            eventContactEmail: z
              .string()
              .nullable()
              .describe("Event contact email"),
            locationName: z.string().nullable().describe("Location name"),
            locationDescription: z
              .string()
              .nullable()
              .describe("Location description"),
            locationAddress: z.string().nullable().describe("Location address"),
            locationAddress2: z
              .string()
              .nullable()
              .describe("Location address line 2"),
            locationCity: z.string().nullable().describe("Location city"),
            locationState: z.string().nullable().describe("Location state"),
            locationZip: z.string().nullable().describe("Location zip code"),
            locationCountry: z.string().nullable().describe("Location country"),
            locationLat: z.number().nullable().describe("Location latitude"),
            locationLng: z.number().nullable().describe("Location longitude"),
            locationId: z.number().nullable().describe("Location ID"),
            locationContactEmail: z
              .string()
              .nullable()
              .describe("Location contact email"),
            aoId: z.number().nullable().describe("AO ID"),
            aoName: z.string().nullable().describe("AO name"),
            aoLogo: z.string().nullable().describe("AO logo URL"),
            aoWebsite: z.string().nullable().describe("AO website URL"),
            submittedBy: z.string().describe("Submitter email"),
            submitterValidated: z
              .boolean()
              .nullable()
              .describe("Whether the submitter is validated"),
            reviewedBy: z.string().nullable().describe("Reviewer email"),
            reviewedAt: z.string().nullable().describe("Review date"),
            status: z.enum(UpdateRequestStatus).describe("Request status"),
            meta: z.any().nullable().describe("Request metadata"),
            created: z.string().describe("Date the request was created"),
            updated: z.string().describe("Date the request was last updated"),
            requestType: z.enum(RequestType).describe("Request type"),
          })
          .nullable()
          .describe("The request"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      // Same scope as `all`; out-of-scope requests read as missing so their
      // ids can't be probed.
      const { editableOrgs, isNationAdmin } =
        await getEditableOrgIdsForUser(ctx);
      if (editableOrgs.length === 0 && !isNationAdmin) {
        return { request: null };
      }
      const [request] = await ctx.db
        .select()
        .from(schema.updateRequests)
        .where(
          and(
            eq(schema.updateRequests.id, input.id),
            isNationAdmin
              ? undefined
              : requestScope(editableOrgs.map((org) => org.id)),
          ),
        );
      return { request: request ?? null };
    }),
  myLocationEditStatus: protectedProcedure
    .input(
      z.object({
        id: z.uuid(),
        locationId: z.number().int().positive().max(2147483647),
      }),
    )
    .route({
      method: "POST",
      path: "/my-location-edit-status",
      tags: ["request"],
      summary: "Check the status of your own location edit",
      description:
        "Returns the status of a matching location edit submitted by the signed-in user, or null when no such edit is visible.",
    })
    .output(z.enum(UpdateRequestStatus).nullable())
    .handler(async ({ context: ctx, input }) => {
      const email = ctx.session?.user?.email;
      if (!email || ctx.session?.apiKey) throw missingIdentityError(ctx);

      const [request] = await ctx.db
        .select({ status: schema.updateRequests.status })
        .from(schema.updateRequests)
        .where(
          and(
            eq(schema.updateRequests.id, input.id),
            eq(schema.updateRequests.locationId, input.locationId),
            eq(schema.updateRequests.requestType, "edit_ao_and_location"),
            eq(schema.updateRequests.submittedBy, email),
          ),
        );
      return request?.status ?? null;
    }),
  canDeleteEvent: protectedProcedure
    .input(z.object({ eventId: z.coerce.number() }))
    .route({
      method: "GET",
      path: "/can-delete-event",
      tags: ["request"],
      summary: "Check if event can be deleted",
      description:
        "Check if there is a pending delete request for a specific event",
    })
    .output(
      z.object({
        canDelete: z.boolean().describe("Whether the event can be deleted"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const [request] = await ctx.db
        .select()
        .from(schema.updateRequests)
        .where(
          and(
            eq(schema.updateRequests.eventId, input.eventId),
            eq(schema.updateRequests.requestType, "delete_event"),
            eq(schema.updateRequests.status, "pending"),
          ),
        );
      return { canDelete: !!request };
    }),
  canEditRegions: protectedProcedure
    .input(z.object({ orgIds: z.array(z.number()) }))
    .route({
      method: "POST",
      path: "/can-edit-regions",
      tags: ["request"],
      summary: "Check region edit permissions",
      description:
        "Check if the current user has editor permissions for specified organizations",
    })
    .handler(async ({ context: ctx, input }) => {
      // protectedProcedure guarantees an authenticated session, so every result
      // comes from checkHasRolesOnOrgs (modes: direct-permission/org-admin/no-permission).
      const results = await checkHasRolesOnOrgs({
        session: ctx.session,
        db: ctx.db,
        checks: input.orgIds.map((orgId) => ({
          orgId,
          roleName: "editor" as const,
        })),
      });
      return { results };
    }),
  submitCreateAOAndLocationAndEventRequest: protectedProcedure
    .input(CreateAOAndLocationAndEventSchema)
    .route({
      method: "POST",
      path: "/create-ao-and-location-and-event-request",
      tags: ["request"],
      summary: "Submit create ao and location and event request",
      description: "Submit a request to create an ao, location, and event",
    })
    .output(
      z.object({
        status: z
          .enum(UpdateRequestStatus)
          .describe("The status of the request"),
        updateRequest: z.object({
          id: z.string().describe("Request ID"),
        }),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const handler = handleCreateLocationAndEvent;
      return await handleRequest({ ctx, input, handler });
    }),
  submitCreateEventRequest: protectedProcedure
    .input(CreateEventSchema)
    .route({
      method: "POST",
      path: "/create-event-request",
      tags: ["request"],
      summary: "Submit create event request",
      description: "Submit a request to create an event",
    })
    .output(
      z.object({
        status: z
          .enum(UpdateRequestStatus)
          .describe("The status of the request"),
        updateRequest: z.object({
          id: z.string().optional().describe("Request ID"),
          regionId: z.number().optional().describe("Region ID"),
          eventId: z.number().nullable().optional().describe("Event ID"),
          submittedBy: z.string().optional().describe("Submitter email"),
          reviewedBy: z
            .string()
            .nullable()
            .optional()
            .describe("Reviewer email"),
          reviewedAt: z.string().nullable().optional().describe("Review date"),
          status: z
            .enum(UpdateRequestStatus)
            .optional()
            .describe("Request status"),
          meta: z.any().nullable().optional().describe("Request metadata"),
          created: z
            .string()
            .optional()
            .describe("Date the request was created"),
          updated: z
            .string()
            .optional()
            .describe("Date the request was last updated"),
          requestType: z.enum(RequestType).optional().describe("Request type"),
        }),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const handler = handleCreateEvent;
      return await handleRequest({ ctx, input, handler });
    }),
  submitEditEventRequest: protectedProcedure
    .input(EditEventSchema)
    .handler(async ({ context: ctx, input }) => {
      const handler = handleEditEvent;
      return await handleRequest({ ctx, input, handler });
    }),
  submitEditAOAndLocationRequest: protectedProcedure
    .input(EditAOAndLocationSchema)
    .handler(async ({ context: ctx, input }) => {
      const handler = handleEditAOAndLocation;
      return await handleRequest({ ctx, input, handler });
    }),
  submitMoveAOToDifferentRegionRequest: protectedProcedure
    .input(MoveAOToDifferentRegionSchema)
    .handler(async ({ context: ctx, input }) => {
      const handler = handleMoveAOToDifferentRegion;
      return await handleRequest({ ctx, input, handler });
    }),
  submitMoveAOToDifferentLocationRequest: protectedProcedure
    .input(MoveAOToDifferentLocationSchema)
    .handler(async ({ context: ctx, input }) => {
      const handler = handleMoveAOToDifferentLocation;
      return await handleRequest({ ctx, input, handler });
    }),
  submitMoveAOToNewLocationRequest: protectedProcedure
    .input(MoveAOToNewLocationSchema)
    .handler(async ({ context: ctx, input }) => {
      const handler = handleMoveAOToNewLocation;
      return await handleRequest({ ctx, input, handler });
    }),
  submitMoveEventToDifferentAoRequest: protectedProcedure
    .input(MoveEventToDifferentAOSchema)
    .handler(async ({ context: ctx, input }) => {
      const handler = handleMoveEventToDifferentAO;
      return await handleRequest({ ctx, input, handler });
    }),
  submitMoveEventToNewAoRequest: protectedProcedure
    .input(MoveEventToNewAOSchema)
    .handler(async ({ context: ctx, input }) => {
      const handler = handleMoveEventToNewAO;
      return await handleRequest({ ctx, input, handler });
    }),
  submitMoveEventToNewLocationRequest: protectedProcedure
    .input(MoveEventToNewLocationSchema)
    .handler(async ({ context: ctx, input }) => {
      const handler = handleMoveEventToNewLocation;
      return await handleRequest({ ctx, input, handler });
    }),
  submitDeleteEventRequest: protectedProcedure
    .input(DeleteEventSchema)
    .handler(async ({ context: ctx, input }) => {
      const handler = handleDeleteEvent;
      return await handleRequest({ ctx, input, handler });
    }),
  submitDeleteAORequest: protectedProcedure
    .input(DeleteAOSchema)
    .handler(async ({ context: ctx, input }) => {
      const handler = handleDeleteAO;
      return await handleRequest({ ctx, input, handler });
    }),
  validateSubmissionByAdmin: editorProcedure
    // Normalize (backfill originalIds/currentValues from meta) then validate
    // against the discriminated union at the input boundary, so the handler
    // receives a fully-typed request instead of an untyped record. A new
    // request type now fails to type-check at the switch below rather than
    // slipping through un-normalized to a runtime error. (#9)
    .input(
      z.preprocess(normalizeAdminRequestInput, ValidateSubmissionByAdminSchema),
    )
    .route({
      method: "POST",
      path: "/validate-submission-by-admin",
      tags: ["request"],
      summary: "Validate request by admin",
      description: "Approve and apply a pending map change request",
    })
    .output(updateRequestMutationOutput)
    .handler(async ({ context: ctx, input }) => {
      // `input` is already normalized + validated by the preprocess above.
      // Reviewers must hold the editor role on the region the request is
      // filed under (editorProcedure only proves a role on *some* org).
      const reviewRegionId =
        ("newRegionId" in input ? input.newRegionId : undefined) ??
        input.originalRegionId;
      const { success: canReviewRegion } = await checkHasRoleOnOrg({
        orgId: reviewRegionId,
        session: ctx.session,
        db: ctx.db,
        roleName: "editor",
      });
      if (!canReviewRegion) {
        throw new ORPCError("UNAUTHORIZED", {
          message: "You are not authorized to edit this region",
        });
      }

      // An approve must apply. If the reviewer lacks the editor role on any
      // org the change touches, fail loudly instead of letting handleRequest
      // silently re-record the request as pending and re-notify its admins.
      const reviewPermissions = await checkUpdatePermissions({
        ctx,
        input,
      });
      if (!reviewPermissions.success) {
        throw new ORPCError("UNAUTHORIZED", {
          message:
            "You can't approve this request: it affects an org you don't have the editor role on. Ask an admin of the affected org(s) to review it.",
        });
      }

      // A request can outlive the locations it points at; hitting the FK
      // constraint would surface as an opaque 500, so check up front and 404
      // instead. A non-null `newLocationId` is always written; a null one means
      // "create a fresh location", so there is nothing to look up.
      const locationChecks: { id: number; message: string }[] = [];
      if (
        "originalLocationId" in input &&
        input.originalLocationId != null &&
        USES_ORIGINAL_IDS.includes(input.requestType)
      ) {
        locationChecks.push({
          id: input.originalLocationId,
          message: "Failed to find location to update",
        });
      }
      if ("newLocationId" in input && input.newLocationId != null) {
        locationChecks.push({
          id: input.newLocationId,
          message: "Failed to find target location",
        });
      }
      if (locationChecks.length > 0) {
        const found = await ctx.db
          .select({ id: schema.locations.id })
          .from(schema.locations)
          .where(
            inArray(
              schema.locations.id,
              locationChecks.map((check) => check.id),
            ),
          );
        const foundIds = new Set(found.map((location) => location.id));
        const missing = locationChecks.find((check) => !foundIds.has(check.id));

        if (missing) {
          throw new ORPCError("NOT_FOUND", { message: missing.message });
        }
      }

      switch (input.requestType) {
        case "create_ao_and_location_and_event":
          return await handleRequest({
            ctx,
            input,
            handler: handleCreateLocationAndEvent,
          });
        case "create_event":
          return await handleRequest({
            ctx,
            input,
            handler: handleCreateEvent,
          });
        case "edit_event":
          return await handleRequest({
            ctx,
            input,
            handler: handleEditEvent,
          });
        case "edit_ao_and_location":
          return await handleRequest({
            ctx,
            input,
            handler: handleEditAOAndLocation,
            reviewingLocationEdit: true,
          });
        case "move_ao_to_different_region":
          return await handleRequest({
            ctx,
            input,
            handler: handleMoveAOToDifferentRegion,
          });
        case "move_ao_to_different_location":
          return await handleRequest({
            ctx,
            input,
            handler: handleMoveAOToDifferentLocation,
          });
        case "move_ao_to_new_location":
          return await handleRequest({
            ctx,
            input,
            handler: handleMoveAOToNewLocation,
          });
        case "move_event_to_different_ao":
          return await handleRequest({
            ctx,
            input,
            handler: handleMoveEventToDifferentAO,
          });
        case "move_event_to_new_ao":
          return await handleRequest({
            ctx,
            input,
            handler: handleMoveEventToNewAO,
          });
        case "move_event_to_new_location":
          return await handleRequest({
            ctx,
            input,
            handler: handleMoveEventToNewLocation,
          });
        case "delete_event":
          return await handleRequest({
            ctx,
            input,
            handler: handleDeleteEvent,
          });
        case "delete_ao":
          return await handleRequest({
            ctx,
            input,
            handler: handleDeleteAO,
          });
        default: {
          // Exhaustiveness guard: if a new request type is added to
          // ValidateSubmissionByAdminSchema without a case here, this fails to
          // compile instead of silently falling through to an empty response.
          const _exhaustive: never = input;
          throw new ORPCError("BAD_REQUEST", {
            message: `Unhandled request type: ${String(
              (_exhaustive as { requestType?: string }).requestType,
            )}`,
          });
        }
      }
    }),

  rejectSubmission: editorProcedure
    .input(z.object({ id: z.string() }))
    .route({
      method: "POST",
      path: "/reject-submission",
      tags: ["request"],
      summary: "Reject request",
      description: "Reject a pending map change request",
    })
    .output(
      z.object({
        status: z
          .enum(UpdateRequestStatus)
          .describe("The status of the request"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      // Every review names a person, as approval does through `checkRequest`;
      // an API-key session carries no email, so a key cannot reject.
      const reviewer = ctx.session?.user?.email;
      if (!reviewer) throw missingIdentityError(ctx);

      const [updateRequest] = await ctx.db
        .select()
        .from(schema.updateRequests)
        .where(eq(schema.updateRequests.id, input.id));

      if (!updateRequest) {
        throw new ORPCError("NOT_FOUND", {
          message: "Failed to find update request",
        });
      }

      const { success: hasPermissionToEditThisRegion } =
        await checkHasRoleOnOrg({
          orgId: updateRequest.regionId,
          session: ctx.session,
          db: ctx.db,
          roleName: "editor",
        });

      if (!hasPermissionToEditThisRegion) {
        throw new ORPCError("UNAUTHORIZED", {
          message: "You are not authorized to edit this region",
        });
      }
      // Only a pending request can be rejected. Guard atomically (status is in
      // the WHERE clause) so racing reviewers can't reject an already-applied
      // approval and leave the audit trail contradicting the live map. (#11)
      const [rejected] = await ctx.db
        .update(schema.updateRequests)
        .set({
          status: "rejected",
          reviewedBy: reviewer,
          reviewedAt: new Date().toISOString(),
        })
        .where(
          and(
            eq(schema.updateRequests.id, input.id),
            eq(schema.updateRequests.status, "pending"),
          ),
        )
        .returning({ id: schema.updateRequests.id });

      if (!rejected) {
        // The row was pending when we read it above but the guarded UPDATE
        // matched nothing, so another reviewer resolved it in between. Don't
        // interpolate the stale pre-read status (it would say "already been
        // pending") — the current state is approved-or-rejected either way.
        throw new ORPCError("CONFLICT", {
          message: "This request has already been reviewed.",
        });
      }

      return {
        status: "rejected",
      };
    }),
};

interface CheckRequestInput extends UpdateRequestOrgIdFields {
  submittedBy: string;
}

// An API-key session is valid but can never carry an email, so it gets a
// message naming the actual fix instead of "Email is required".
const missingIdentityError = (ctx: Context) =>
  new ORPCError("UNAUTHORIZED", {
    message: ctx.session?.apiKey
      ? "API keys cannot submit or review change requests; sign in with a user account"
      : "Email is required",
  });

const checkRequest = async ({
  input,
  ctx,
}: {
  input: CheckRequestInput;
  ctx: Context;
}) => {
  const regionId = input.newRegionId ?? input.originalRegionId;
  if (!regionId) {
    throw new ORPCError("BAD_REQUEST", {
      message: "Region id is required",
    });
  }

  // `protectedProcedure` guarantees a session user but not that it carries an
  // email, so this is a missing session identity rather than bad input. An
  // API-key session never carries one, so a key can neither submit a request
  // nor approve one.
  //
  // This has to precede the `submittedBy` resolution below, not follow it: the
  // session email is the only identity accepted, so an emailless session can
  // never yield a usable `submittedBy`. Checking input first reported
  // BAD_REQUEST "Submitted by is required" for what is really an emailless
  // session — the wrong status for the actual cause.
  const email = ctx.session?.user?.email;
  if (!email) throw missingIdentityError(ctx);

  // Identity for the audit trail comes from the session, never from the client.
  // `input.submittedBy` is required by the request schemas and echoed back in
  // the recorded row, but it is deliberately not trusted here — honoring it
  // would let a caller attribute a change to someone else. It was already
  // unreachable as a fallback (the email check above rejects every session that
  // would have needed it), so this is the previous behavior made explicit.
  const submittedBy = email;

  const permissions = await checkUpdatePermissions({
    input,
    ctx,
  });

  return {
    email,
    permissions,
    regionId,
    submittedBy,
  };
};

const notifyPendingRequest = async ({
  ctx,
  result,
}: {
  ctx: Context;
  result: {
    status: "pending";
    updateRequest: { id: string };
  };
}) => {
  // Notify admins and editors about the new request
  try {
    await notifyMapChangeRequest({
      db: ctx.db,
      requestId: result.updateRequest.id,
    });
  } catch (error) {
    logError(
      "api.request.notify_failed",
      { requestId: result.updateRequest.id },
      error,
    );
    // Don't fail the request if notification fails
  }
};

const REQUEST_TYPE_TO_MAP_EVENT: Record<
  ActiveRequestType,
  "map.created" | "map.updated" | "map.deleted"
> = {
  create_ao_and_location_and_event: "map.created",
  create_event: "map.created",
  edit_event: "map.updated",
  edit_ao_and_location: "map.updated",
  move_ao_to_different_region: "map.updated",
  move_ao_to_new_location: "map.updated",
  move_ao_to_different_location: "map.updated",
  move_event_to_different_ao: "map.updated",
  move_event_to_new_location: "map.updated",
  move_event_to_new_ao: "map.updated",
  delete_event: "map.deleted",
  delete_ao: "map.deleted",
};

const pendingRegionNotificationTasks = new Set<Promise<void>>();

/** Wait for detached region notification work to finish (used by deterministic tests). */
export const waitForRegionNotificationTasks = async () => {
  await Promise.all([...pendingRegionNotificationTasks]);
};

type HandleableRequestInput = CheckRequestInput & {
  id?: string | null;
  requestType: UpdateRequestData["requestType"];
  submittedBy: string;
  reviewedBy?: string | null;
  meta?: Record<string, unknown> | null;
  eventMeta?: Record<string, unknown> | null;
  eventDayOfWeek?: string | null;
};

interface HandleRequestInput<T extends HandleableRequestInput> {
  ctx: Context;
  reviewingLocationEdit?: boolean;
  input: T;
  handler: (ctx: Context, input: T) => Promise<CreatedEntityIds | void>;
}

const handleRequest = async <T extends HandleableRequestInput>({
  ctx,
  input,
  handler,
  reviewingLocationEdit = false,
}: HandleRequestInput<T>): Promise<{
  status: "approved" | "pending" | "rejected";
  updateRequest: { id: string };
}> => {
  const { email, permissions, submittedBy } = await checkRequest({
    input,
    ctx,
  });
  const updateRequestData = {
    ...input,
    submittedBy,
  } as Pick<UpdateRequestData, "requestType" | "submittedBy"> &
    Record<string, unknown>;
  // Not reviewed yet — never trust a client-supplied reviewedBy
  updateRequestData.reviewedBy = null;
  if (permissions.success) {
    // Apply the change and record the audit row atomically, so a failure to
    // record can't leave an applied-but-unaudited change behind (and a retry
    // after such a failure can't apply the change twice).
    const { updateRequest, notificationRegionId } = await ctx.db.transaction(
      async (tx) => {
        const txCtx: Context = { ...ctx, db: tx as unknown as Context["db"] };
        // Guard against re-applying an already-reviewed request (two reviewers
        // racing to approve the same queue item, or an approve after the row was
        // already resolved). Lock the stored row and require it to still be
        // pending. A fresh submission has no matching row yet, so this is a no-op
        // for the submit path. Without this, a second approve re-runs the apply
        // handler — duplicating created entities — while onConflictDoUpdate reuses
        // the same audit row. (#11)
        let lockedLocationEdit = false;
        const existingId = typeof input.id === "string" ? input.id : undefined;
        if (existingId) {
          const [existing] = await tx
            .select({
              status: schema.updateRequests.status,
              requestType: schema.updateRequests.requestType,
              regionId: schema.updateRequests.regionId,
              locationId: schema.updateRequests.locationId,
              aoId: schema.updateRequests.aoId,
              submittedBy: schema.updateRequests.submittedBy,
            })
            .from(schema.updateRequests)
            .where(eq(schema.updateRequests.id, existingId))
            .for("update");
          if (existing && existing.status !== "pending") {
            throw new ORPCError("CONFLICT", {
              message: `This request has already been ${existing.status}.`,
            });
          }
          if (
            existing &&
            (existing.requestType === "edit_ao_and_location" ||
              input.requestType === "edit_ao_and_location")
          ) {
            if (
              !reviewingLocationEdit ||
              input.requestType !== existing.requestType
            ) {
              throw new ORPCError("CONFLICT", {
                message: "This request ID is already in use.",
              });
            }
            // The review form can point at a different region. The reviewer
            // still needs edit rights where the original request was filed.
            if (existing.regionId !== input.originalRegionId) {
              const { success } = await checkHasRoleOnOrg({
                orgId: existing.regionId,
                session: txCtx.session,
                db: txCtx.db,
                roleName: "editor",
              });
              if (!success) {
                throw new ORPCError("UNAUTHORIZED", {
                  message: "You are not authorized to edit this region",
                });
              }
            }
            lockedLocationEdit = true;
            // Approval would otherwise record the reviewer as the submitter, and
            // the original submitter could no longer look up their edit's status.
            if (
              input.originalLocationId === existing.locationId &&
              input.originalAoId === existing.aoId
            ) {
              updateRequestData.submittedBy = existing.submittedBy;
            }
          }
        }
        let notificationRegionId: number | null = null;
        let eventSnapshot: { aoId: number } | undefined;
        if (input.originalEventId) {
          const [snapshot] = await tx
            .select({ aoId: schema.events.orgId })
            .from(schema.events)
            .where(eq(schema.events.id, input.originalEventId));
          if (!snapshot) {
            throw new ORPCError("NOT_FOUND", {
              message: "Failed to find event to update.",
            });
          }
          eventSnapshot = snapshot;
        }

        // Lock every existing AO whose membership participates in the request
        // (including the event's actual source) in stable ID order before
        // locking the event. Rechecking permissions only after these locks
        // prevents a concurrent AO reparent from making preflight authorization
        // stale.
        const aoIds = [input.originalAoId, input.newAoId, eventSnapshot?.aoId]
          .filter((id): id is number => id != null)
          .filter((id, index, ids) => ids.indexOf(id) === index)
          .sort((a, b) => a - b);
        const lockedAos = aoIds.length
          ? await tx
              .select({ id: schema.orgs.id, regionId: schema.orgs.parentId })
              .from(schema.orgs)
              .where(inArray(schema.orgs.id, aoIds))
              .orderBy(asc(schema.orgs.id))
              .for("no key update")
          : [];

        if (input.originalEventId && eventSnapshot) {
          const [event] = await tx
            .select({ aoId: schema.events.orgId })
            .from(schema.events)
            .where(eq(schema.events.id, input.originalEventId))
            .for("update");
          if (event?.aoId !== eventSnapshot.aoId) {
            throw new ORPCError("CONFLICT", {
              message:
                "The event's AO changed while this request was being applied.",
            });
          }
        }

        const lockedPermissions = await checkUpdatePermissions({
          input,
          ctx: txCtx,
        });
        if (!lockedPermissions.success) {
          throw new ORPCError("UNAUTHORIZED", {
            message:
              "You can't apply this request: you no longer have the editor role on every affected org.",
          });
        }

        if (
          input.requestType === "move_event_to_different_ao" &&
          input.originalEventId
        ) {
          if (input.newAoId == null) {
            throw new ORPCError("BAD_REQUEST", {
              message: "A destination AO is required.",
            });
          }
          const sourceAo = lockedAos.find(
            (ao) => ao.id === eventSnapshot?.aoId,
          );
          const destinationAo = lockedAos.find((ao) => ao.id === input.newAoId);
          if (!sourceAo) {
            throw new ORPCError("CONFLICT", {
              message:
                "The source AO changed while this request was being applied.",
            });
          }
          if (!destinationAo) {
            throw new ORPCError("NOT_FOUND", {
              message: "Failed to find destination AO.",
            });
          }
          if (sourceAo.regionId !== destinationAo.regionId) {
            notificationRegionId = destinationAo.regionId;
          }
        } else if (input.requestType === "create_event" && input.originalAoId) {
          notificationRegionId =
            lockedAos.find((ao) => ao.id === input.originalAoId)?.regionId ??
            null;
        }
        const created = (await handler(txCtx, input)) ?? {};
        if (input.requestType === "move_ao_to_different_region") {
          notificationRegionId =
            created.notificationSourceRegionId === created.notificationRegionId
              ? null
              : (created.notificationRegionId ?? null);
        } else if (input.requestType === "create_ao_and_location_and_event") {
          notificationRegionId = input.originalRegionId ?? null;
        }
        const updateRequest = await recordUpdateRequest({
          ctx: txCtx,
          lockedLocationEdit,
          updateRequest: {
            ...updateRequestData,
            reviewedBy: email,
            // Link the audit row to the entities the handler just created;
            // recordUpdateRequest maps new* ids onto the aoId/locationId columns
            ...(created.eventId !== undefined && { eventId: created.eventId }),
            ...(created.aoId !== undefined && { newAoId: created.aoId }),
            ...(created.locationId !== undefined && {
              newLocationId: created.locationId,
            }),
          },
          status: "approved",
        });
        return { updateRequest, notificationRegionId };
      },
    );
    // Notify webhooks and invalidate the map cache only after the commit
    notifyMapDataChange({
      // handleRequest is only ever invoked by the active-request approve
      // handlers below; the legacy "edit" type never reaches this path.
      type: REQUEST_TYPE_TO_MAP_EVENT[
        updateRequest.requestType as ActiveRequestType
      ],
      eventId: updateRequest.eventId ?? undefined,
      locationId: updateRequest.locationId ?? undefined,
      orgId: updateRequest.aoId ?? updateRequest.regionId,
    });
    if (
      updateRequest.requestType === "create_ao_and_location_and_event" ||
      updateRequest.requestType === "create_event" ||
      updateRequest.requestType === "move_ao_to_different_region" ||
      updateRequest.requestType === "move_event_to_different_ao"
    ) {
      // This side effect must run only after the transaction commits, and must
      // never make an already-committed map change fail. The destination is
      // captured inside the transaction (under the AO lock when an existing AO
      // is involved); detached work must not resolve it after a possible reparent.
      const notificationTask = (async () => {
        try {
          if (notificationRegionId == null) {
            logDebug("api.request.region_in_a_box_no_region", {
              requestId: updateRequest.id,
              requestType: updateRequest.requestType,
            });
            return;
          }

          const { maybeNotifyRegionInABox } =
            await import("../lib/first-event-service");
          await maybeNotifyRegionInABox(ctx.db, notificationRegionId);
        } catch (error) {
          logError(
            "api.request.region_in_a_box_notification_failed",
            {
              requestId: updateRequest.id,
              requestType: updateRequest.requestType,
              regionId: notificationRegionId,
            },
            error,
          );
        }
      })();
      pendingRegionNotificationTasks.add(notificationTask);
      void notificationTask.finally(() =>
        pendingRegionNotificationTasks.delete(notificationTask),
      );
    }
    const result = { status: "approved" as const, updateRequest };
    return result;
  } else {
    // An existing row for this id means we're reviewing an already-submitted
    // request without permission (a fresh submission's id never collides).
    // Reject here instead of letting onConflictDoUpdate below silently reset
    // it to "pending" and re-notify admins.
    const existingId = typeof input.id === "string" ? input.id : undefined;
    if (existingId) {
      const [existing] = await ctx.db
        .select({ status: schema.updateRequests.status })
        .from(schema.updateRequests)
        .where(eq(schema.updateRequests.id, existingId));
      if (existing) {
        throw new ORPCError("UNAUTHORIZED", {
          message:
            "You can't approve this request: it affects an org you don't have the editor role on. Ask an admin of the affected org(s) to review it.",
        });
      }
    }
    const updateRequest = await recordUpdateRequest({
      ctx,
      updateRequest: updateRequestData,
      status: "pending",
    });
    const result = { status: "pending" as const, updateRequest };
    await notifyPendingRequest({ ctx, result });
    return result;
  }
};
