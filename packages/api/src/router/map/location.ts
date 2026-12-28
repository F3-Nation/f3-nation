import { os } from "@orpc/server";
import omit from "lodash/omit";
import { z } from "zod";

import {
  aliasedTable,
  and,
  asc,
  count,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
  schema,
  sql,
} from "@acme/db";
import {
  DayOfWeek,
  EventCadence,
  SeriesException,
} from "@acme/shared/app/enums";
import { getFullAddress } from "@acme/shared/app/functions";
import { formatSeriesCadence } from "@acme/shared/app/series-schedule";
import { isTruthy } from "@acme/shared/common/functions";
import type { LowBandwidthF3Marker } from "@acme/validators";
import { LowBandwidthF3Marker as LowBandwidthF3MarkerSchema } from "@acme/validators";

import {
  ancestorOrgsAreActive,
  inactiveOrgAndDescendantIds,
  orgAndAncestorsAreActive,
} from "../../org-activity";
import { logIfOrgTreeExceedsMaxDepth } from "../../org-tree";
import { mapDataFor } from "../../lib/map-data-cache";
import type { Context } from "../../shared";
import { protectedProcedure, publicReadProcedure } from "../../shared";

/**
 * The date window that makes an event current for the map: it starts within the
 * next six days, and it either has no end date or one that hasn't passed.
 * Shared by eventsAndLocations and locationWorkout so the two endpoints can't
 * drift apart on which events count as current.
 */
export const withinCurrentEventDateWindow = () =>
  and(
    lte(schema.events.startDate, sql`CURRENT_DATE + INTERVAL '6 days'`),
    or(
      isNull(schema.events.endDate),
      gte(schema.events.endDate, sql`CURRENT_DATE`),
    ),
  );

const isWeeklySeries = (event: typeof schema.events) =>
  sql`COALESCE(${event.recurrencePattern}, 'weekly') = 'weekly'
    AND COALESCE(${event.recurrenceInterval}, 1) <= 1`;

// A closure can omit the venue. Only a non-weekly series needs its home
// pin restored here; weekly closures already flag their weekday slot.
const mapVenueId = (
  instance: typeof schema.eventInstances,
  series: typeof schema.events,
) =>
  sql<
    number | null
  >`COALESCE(${instance.locationId}, CASE WHEN ${instance.seriesException} = 'closed' AND NOT (${isWeeklySeries(series)}) THEN ${series.locationId} END)`;

const venue = aliasedTable(schema.locations, "venue");
const candidate = aliasedTable(schema.eventInstances, "candidate");
const parent = aliasedTable(schema.events, "parent_series");

// Rank across locations before filtering to a pin. A moved date must not
// leave a second pin at the home venue for the following occurrence.
const nextNonWeeklyIds = sql`
  WITH dated AS MATERIALIZED (
    SELECT * FROM ${schema.events} AS parent_series
    WHERE NOT (${isWeeklySeries(parent)}) AND ${parent.isActive} AND NOT ${parent.isPrivate}
      AND ${orgAndAncestorsAreActive(parent.orgId)}
  )
  SELECT DISTINCT ON (${candidate.seriesId}) ${candidate.id}
  FROM ${schema.eventInstances} AS candidate
  JOIN dated AS parent_series ON ${parent.id} = ${candidate.seriesId}
  JOIN ${schema.locations} AS venue ON ${venue.id} = ${mapVenueId(candidate, parent)}
  WHERE ${candidate.isActive} AND NOT ${candidate.isPrivate}
    AND ${candidate.startDate} >= CURRENT_DATE
    AND ${venue.isActive} AND ${venue.latitude} IS NOT NULL AND ${venue.longitude} IS NOT NULL
    AND ${orgAndAncestorsAreActive(venue.orgId)}
    AND ${orgAndAncestorsAreActive(candidate.orgId)}
  ORDER BY ${candidate.seriesId}, ${candidate.startDate}, ${candidate.startTime}, ${candidate.id}
`;

/**
 * Which event instances the map surfaces as their own pin or pin status.
 * Shared by upcomingInstances and locationWorkout's instance context so a pin
 * drawn from an instance opens a detail panel with its own AO and region.
 *
 * Join the series before the location: mapVenueId needs the parent venue
 * for closures. Join aoOrg on the instance's organization.
 */
const isVisibleUpcomingInstance = ({
  aoOrg,
  seriesEvent,
}: {
  aoOrg: typeof schema.orgs;
  seriesEvent: typeof schema.events;
}) =>
  and(
    eq(schema.eventInstances.isActive, true),
    eq(schema.eventInstances.isPrivate, false),
    eq(aoOrg.isActive, true),
    // Descendants stay active when any ancestor organization is
    // retired; exclude their instances from public markers and pin
    // statuses.
    ancestorOrgsAreActive(schema.eventInstances.orgId),
    or(
      isNull(schema.eventInstances.seriesId),
      and(eq(seriesEvent.isActive, true), eq(seriesEvent.isPrivate, false)),
    ),
    sql`${schema.eventInstances.startDate} >= CURRENT_DATE`,
    // Locationless rows pass through (client skips markers without coords);
    // rows with a location must resolve to an active one.
    or(
      isNull(schema.eventInstances.locationId),
      eq(schema.locations.isActive, true),
    ),
    // Collect the small result first so the detail joins use primary keys
    // instead of scanning every future instance for a matching id.
    sql`${schema.eventInstances.id} = ANY(ARRAY(
      SELECT ${candidate.id}
      FROM ${schema.eventInstances} AS candidate
      LEFT JOIN ${schema.events} AS parent_series ON ${parent.id} = ${candidate.seriesId}
      WHERE ${candidate.startDate} BETWEEN CURRENT_DATE AND CURRENT_DATE + 30
        AND (${candidate.seriesId} IS NULL OR (
          ${isWeeklySeries(parent)} AND (
            ${candidate.seriesException} IS NOT NULL
            OR ${parent.locationId} IS NULL OR ${candidate.locationId} IS NULL
            OR ${candidate.locationId} <> ${parent.locationId}
          )
        ))
      UNION ALL (${nextNonWeeklyIds})
    ))`,
  );

/**
 * AO and region context for each visible upcoming instance at a location,
 * soonest first. One location can hold instances from different orgs, so the
 * context is per instance rather than per location. Each row is shaped as the
 * `parent*` and `region*` fields locationWorkout otherwise reads off a series'
 * org, plus the `instanceId` it belongs to. Empty when no instance would draw a
 * pin here.
 */
const getInstanceOrgsAtLocation = async (
  db: Context["db"],
  locationId: number,
) => {
  const aoOrg = aliasedTable(schema.orgs, "ao_org");
  const seriesEvent = aliasedTable(schema.events, "series_event");
  const regionOrg = aliasedTable(schema.orgs, "region_org");

  return (
    db
      .select({
        seriesId: schema.eventInstances.seriesId,
        instanceId: schema.eventInstances.id,
        parentId: aoOrg.id,
        parentLogo: aoOrg.logoUrl,
        parentName: aoOrg.name,
        parentWebsite: aoOrg.website,
        parentEmail: aoOrg.email,
        parentPhone: aoOrg.phone,
        parentTwitter: aoOrg.twitter,
        parentFacebook: aoOrg.facebook,
        parentInstagram: aoOrg.instagram,
        regionId: regionOrg.id,
        regionName: regionOrg.name,
        regionLogo: regionOrg.logoUrl,
        regionWebsite: regionOrg.website,
        regionEmail: regionOrg.email,
        regionPhone: regionOrg.phone,
        regionTwitter: regionOrg.twitter,
        regionFacebook: regionOrg.facebook,
        regionInstagram: regionOrg.instagram,
        regionType: regionOrg.orgType,
      })
      .from(schema.eventInstances)
      .leftJoin(seriesEvent, eq(seriesEvent.id, schema.eventInstances.seriesId))
      .leftJoin(
        schema.locations,
        eq(schema.locations.id, mapVenueId(schema.eventInstances, seriesEvent)),
      )
      .leftJoin(aoOrg, eq(schema.eventInstances.orgId, aoOrg.id))
      // Same region resolution as locationWorkout's series path: the org is
      // the region itself, or an AO directly under one.
      .leftJoin(
        regionOrg,
        or(
          and(eq(aoOrg.id, regionOrg.id), eq(regionOrg.orgType, "region")),
          and(
            eq(aoOrg.orgType, "ao"),
            eq(aoOrg.parentId, regionOrg.id),
            eq(regionOrg.orgType, "region"),
          ),
        ),
      )
      .where(
        and(
          or(
            eq(schema.eventInstances.locationId, locationId),
            and(
              isNull(schema.eventInstances.locationId),
              eq(schema.eventInstances.seriesException, "closed"),
              eq(seriesEvent.locationId, locationId),
            ),
          ),
          eq(schema.locations.id, locationId),
          isVisibleUpcomingInstance({ aoOrg, seriesEvent }),
        ),
      )
      .orderBy(
        asc(schema.eventInstances.startDate),
        asc(schema.eventInstances.startTime),
        asc(schema.eventInstances.id),
      )
  );
};

// Generated instances carry a copy of the series description, so only
// a description someone changed for this date is worth sending.
// Compared trimmed and with CRLF folded, so a copy that differs only
// in whitespace still counts as the copy.
const instanceDescription = (seriesEvent: typeof schema.events) => sql<
  string | null
>`CASE
            WHEN NULLIF(BTRIM(${schema.eventInstances.description}, E' \t\r\n'), '') IS NULL THEN NULL
            WHEN BTRIM(REPLACE(${schema.eventInstances.description}, E'\r\n', E'\n'), E' \t\r\n')
              IS NOT DISTINCT FROM BTRIM(REPLACE(${seriesEvent.description}, E'\r\n', E'\n'), E' \t\r\n') THEN NULL
            ELSE ${schema.eventInstances.description}
          END`;

const addressFields = {
  locationAddress: schema.locations.addressStreet,
  locationAddress2: schema.locations.addressStreet2,
  locationCity: schema.locations.addressCity,
  locationState: schema.locations.addressState,
  locationCountry: schema.locations.addressCountry,
};

// An instance can be rescheduled without an explicit exception flag.
const datedException = (series: typeof schema.events) => {
  const instance = schema.eventInstances;
  return sql<
    (typeof schema.eventInstances.$inferSelect)["seriesException"]
  >`COALESCE(${instance.seriesException}::text,
    CASE WHEN NOT (${isWeeklySeries(series)}) AND (
      (${instance.startTime} IS NOT NULL AND ${instance.startTime} IS DISTINCT FROM ${series.startTime})
      OR (${instance.endTime} IS NOT NULL AND ${instance.endTime} IS DISTINCT FROM ${series.endTime})
    ) THEN 'different-time' END)`;
};

const datedStart = (series: typeof schema.events) => sql<
  string | null
>`COALESCE(${schema.eventInstances.startTime},
  CASE WHEN NOT (${isWeeklySeries(series)}) AND ${schema.eventInstances.endTime} IS NOT NULL
    AND ${schema.eventInstances.seriesException} IS DISTINCT FROM 'closed'
    THEN ${series.startTime} END)`;

// Keep changes to later dates out of the marker feed: only the next date
// determines which venue gets a pin.
const getDatedChanges = async (
  db: Context["db"],
  ids: number[],
  panelId: number,
) => {
  if (!ids.length) return [];
  const instance = schema.eventInstances;
  const series = schema.events;
  const location = schema.locations;
  const referenceVenue = sql<number>`COALESCE(${series.locationId}, ${panelId})`;
  const rows = await db
    .select({
      id: instance.id,
      seriesId: series.id,
      homeId: referenceVenue,
      locationId: instance.locationId,
      startDate: instance.startDate,
      startTime: datedStart(series),
      endTime: instance.endTime,
      seriesException: datedException(series),
      description: instanceDescription(series),
      address: addressFields,
    })
    .from(instance)
    .innerJoin(series, eq(series.id, instance.seriesId))
    .innerJoin(
      location,
      eq(
        location.id,
        sql`COALESCE(${instance.locationId}, ${series.locationId})`,
      ),
    )
    .where(
      and(
        inArray(series.id, ids),
        sql`NOT (${isWeeklySeries(series)})`,
        isNotNull(location.latitude),
        isNotNull(location.longitude),
        eq(series.isActive, true),
        eq(series.isPrivate, false),
        orgAndAncestorsAreActive(series.orgId),
        eq(instance.isActive, true),
        eq(instance.isPrivate, false),
        orgAndAncestorsAreActive(instance.orgId),
        eq(location.isActive, true),
        orgAndAncestorsAreActive(location.orgId),
        gte(instance.startDate, sql`CURRENT_DATE`),
        lte(instance.startDate, sql`CURRENT_DATE + 30`),
        or(
          isNotNull(datedException(series)),
          and(
            isNotNull(instance.locationId),
            sql`${instance.locationId} <> ${referenceVenue}`,
          ),
        ),
      ),
    )
    .orderBy(instance.startDate, instance.startTime, instance.id);
  return rows.map(({ address, homeId, ...row }) => ({
    ...row,
    movedTo:
      row.locationId != null &&
      row.locationId !== homeId &&
      row.seriesException !== "closed"
        ? (getFullAddress(address) ?? "Another location")
        : null,
  }));
};

const datedChange = z.object({
  id: z.number().describe("Event instance ID"),
  seriesId: z.number().describe("Parent series ID"),
  locationId: z.number().nullable().describe("Instance venue ID, if recorded"),
  startDate: z.string().describe("Meeting date (YYYY-MM-DD)"),
  startTime: z.string().nullable().describe("Local start time"),
  endTime: z.string().nullable().describe("Local end time"),
  seriesException: z
    .enum(SeriesException)
    .nullable()
    .describe("Exception type, which can be absent for a move"),
  description: z.string().nullable().describe("Note specific to this date"),
  movedTo: z
    .string()
    .nullable()
    .describe("Destination address or fallback label for a moved meeting"),
});

const locationSeries = z.object({
  id: z.number().describe("Event ID"),
  name: z.string().describe("Event name"),
  description: z.string().nullable().describe("Event description"),
  dayOfWeek: z.enum(DayOfWeek).nullable().describe("Day of week"),
  startTime: z.string().nullable().describe("Event start time"),
  endTime: z.string().nullable().describe("Event end time"),
  startDate: z.string().nullable().describe("Date the event starts recurring"),
  endDate: z
    .string()
    .nullable()
    .describe("Date the event stops recurring, or null when open-ended"),
  recurrencePattern: z
    .enum(EventCadence)
    .nullable()
    .describe("How the series repeats. Null means every week."),
  recurrenceInterval: z
    .number()
    .nullable()
    .describe("Weeks or months between occurrences. Null means 1."),
  indexWithinInterval: z
    .number()
    .nullable()
    .describe(
      "Which occurrence of the weekday in a month. 1 is the first, 0 is the last. Null means the first.",
    ),
  eventTypes: z
    .array(z.object({ id: z.number(), name: z.string() }))
    .describe("Event types"),
  aoId: z.number().nullable().describe("AO org ID"),
  aoLogo: z.string().nullable().describe("AO logo URL"),
  aoWebsite: z.string().nullable().describe("AO website"),
  aoName: z.string().nullable().describe("AO name"),
});

export const mapLocationRouter = os.router({
  eventsAndLocations: publicReadProcedure
    .route({
      method: "GET",
      path: "/events-and-locations",
      tags: ["map.location"],
      summary: "Get map data",
      description:
        "Retrieve all locations and events for displaying on the map. Returns data in a low-bandwidth array format optimized for client-side rendering. Includes only active, non-private events.",
    })
    .output(
      z
        .array(LowBandwidthF3MarkerSchema)
        .describe("Low-bandwidth array of events and locations"),
    )
    .handler(({ context: ctx }) =>
      mapDataFor(ctx.reqHeaders, "eventsAndLocations", async () => {
        void logIfOrgTreeExceedsMaxDepth(ctx.db);

        const aoOrg = aliasedTable(schema.orgs, "ao_org");
        const regionOrg = aliasedTable(schema.orgs, "region_org");
        const locationsAndEvents = await ctx.db
          .select({
            locations: {
              id: schema.locations.id,
              name: aoOrg.name,
              logo: sql<
                string | null
              >`COALESCE(NULLIF(${aoOrg.logoUrl}, ''), NULLIF(${regionOrg.logoUrl}, ''))`,
              lat: schema.locations.latitude,
              lon: schema.locations.longitude,
              locationAddress: schema.locations.addressStreet,
              locationAddress2: schema.locations.addressStreet2,
              locationCity: schema.locations.addressCity,
              locationState: schema.locations.addressState,
              locationCountry: schema.locations.addressCountry,
            },
            events: {
              id: schema.events.id,
              locationId: schema.events.locationId,
              dayOfWeek: schema.events.dayOfWeek,
              startTime: schema.events.startTime,
              endTime: schema.events.endTime,
              startDate: schema.events.startDate,
              endDate: schema.events.endDate,
              name: schema.events.name,
              eventTypes: sql<{ id: number; name: string }[]>`COALESCE(
            json_agg(
              DISTINCT jsonb_build_object(
                'id', ${schema.eventTypes.id},
                'name', ${schema.eventTypes.name}
              )
            )
            FILTER (
              WHERE ${schema.eventTypes.id} IS NOT NULL
            ),
            '[]'
          )`,
            },
          })
          .from(schema.locations)
          // INNER JOIN ensures only locations with at least one active,
          // non-private event are returned (no orphaned pins on the map).
          .innerJoin(
            schema.events,
            and(
              eq(schema.events.locationId, schema.locations.id),
              eq(schema.events.isActive, true),
              eq(schema.events.isPrivate, false),
              withinCurrentEventDateWindow(),
              isWeeklySeries(schema.events),
            ),
          )
          .leftJoin(aoOrg, eq(schema.events.orgId, aoOrg.id))
          .leftJoin(
            regionOrg,
            and(
              eq(regionOrg.id, aoOrg.parentId),
              eq(regionOrg.orgType, "region"),
            ),
          )
          .leftJoin(
            schema.eventsXEventTypes,
            eq(schema.eventsXEventTypes.eventId, schema.events.id),
          )
          .leftJoin(
            schema.eventTypes,
            eq(schema.eventTypes.id, schema.eventsXEventTypes.eventTypeId),
          )
          .where(
            and(
              eq(schema.locations.isActive, true),
              // Deactivating an org does not cascade to child AOs or events, so
              // the public map must hide them here: the event's own org, plus
              // every level above it (region, area, territory, sector, nation).
              or(isNull(aoOrg.id), eq(aoOrg.isActive, true)),
              ancestorOrgsAreActive(schema.events.orgId),
            ),
          )
          .groupBy(
            schema.locations.id,
            aoOrg.name,
            aoOrg.logoUrl,
            regionOrg.logoUrl,
            schema.events.id,
          );

        // Reduce the results into the expected format
        const locationEvents = locationsAndEvents.reduce(
          (acc, item) => {
            const location = item.locations;
            const event = item.events;

            if (
              !acc[location.id] &&
              location.lat != null &&
              location.lon != null
            ) {
              acc[location.id] = {
                ...location,
                name: location.name ?? "",
                fullAddress: getFullAddress(location),
                lat: location.lat,
                lon: location.lon,
                events: [],
              };
            }

            acc[location.id]?.events.push({
              ...omit(event, "locationId"),
              aoName: location.name ?? null,
              aoLogo: location.logo,
            });

            return acc;
          },
          {} as Record<
            number,
            {
              id: number;
              name: string;
              logo: string | null;
              lat: number;
              lon: number;
              fullAddress: string | null;
              events: (Omit<
                NonNullable<(typeof locationsAndEvents)[number]["events"]>,
                "locationId"
              > & {
                aoName: string | null;
                aoLogo: string | null;
              })[];
            }
          >,
        );

        const lowBandwidthLocationEvents: LowBandwidthF3Marker[] =
          Object.values(locationEvents).map((locationEvent) => [
            locationEvent.id,
            locationEvent.name,
            locationEvent.logo,
            locationEvent.lat,
            locationEvent.lon,
            locationEvent.fullAddress,
            locationEvent.events
              .sort(
                (a, b) =>
                  DayOfWeek.indexOf(a.dayOfWeek ?? "sunday") -
                  DayOfWeek.indexOf(b.dayOfWeek ?? "sunday"),
              )
              .map((event) => [
                event.id,
                event.name,
                event.dayOfWeek,
                event.startTime,
                event.eventTypes,
                event.aoName,
                event.aoLogo,
                event.startDate,
                event.endDate ?? null,
              ]),
          ]);

        return lowBandwidthLocationEvents;
      }),
    ),

  upcomingInstances: publicReadProcedure
    .route({
      method: "GET",
      path: "/upcoming-instances",
      tags: ["map.location"],
      summary: "Get upcoming dated workouts and schedule changes",
      description:
        "Returns the next public date of each non-weekly series, plus one-offs, weekly exceptions and weekly dates away from their usual location within 30 days.",
    })
    .output(
      z
        .array(
          z.object({
            id: z.number().describe("Event instance ID"),
            seriesDescription: z
              .string()
              .nullable()
              .optional()
              .describe("Permanent meeting notes for a dated series"),
            cadence: z
              .string()
              .nullish()
              .describe(
                "Schedule label for a non-weekly series, null otherwise",
              ),
            seriesId: z
              .number()
              .nullable()
              .describe("Parent series event ID, null for one-off instances"),
            locationId: z
              .number()
              .nullable()
              .describe(
                "Map venue ID, using the home venue for non-weekly closures without a location; null if unavailable",
              ),
            startDate: z.string().describe("Instance start date (YYYY-MM-DD)"),
            startTime: z.string().nullable().describe("Instance start time"),
            endTime: z.string().nullable().describe("Instance end time"),
            seriesException: z
              .enum(SeriesException)
              .nullable()
              .describe("Series exception type, null when not an exception"),
            highlight: z
              .boolean()
              .describe("Whether the instance is highlighted"),
            name: z.string().describe("Instance name"),
            description: z
              .string()
              .nullable()
              .describe(
                "The instance's own description: null when it is empty or the same as its series' description",
              ),
            // Location and AO columns come from LEFT JOINs, so every one of
            // them is null for a locationless instance.
            lat: z.number().nullable().describe("Location latitude"),
            lon: z.number().nullable().describe("Location longitude"),
            aoName: z.string().nullable().describe("AO name"),
            regionName: z
              .string()
              .nullish()
              .describe("Region hosting this occurrence"),
            aoLogo: z.string().nullable().describe("AO logo URL"),
            locationAddress: z.string().nullable().describe("Street address"),
            locationAddress2: z
              .string()
              .nullable()
              .describe("Street address line 2"),
            locationCity: z.string().nullable().describe("City"),
            locationState: z.string().nullable().describe("State"),
            locationCountry: z.string().nullable().describe("Country"),
            eventTypes: z
              .array(
                z.object({
                  id: z.number().describe("Event type ID"),
                  name: z.string().describe("Event type name"),
                }),
              )
              .describe("Event types, empty array when none are linked"),
            fullAddress: z
              .string()
              .nullable()
              .describe("Address assembled from the location columns"),
          }),
        )
        .describe("Upcoming event instances for map pin status flagging"),
    )
    .handler(({ context: ctx }) =>
      mapDataFor(ctx.reqHeaders, "upcomingInstances", async () => {
        void logIfOrgTreeExceedsMaxDepth(ctx.db);

        const aoOrg = aliasedTable(schema.orgs, "ao_org");
        const regionOrg = aliasedTable(schema.orgs, "region_org");
        const seriesEvent = aliasedTable(schema.events, "series_event");

        const instances = await ctx.db
          .select({
            id: schema.eventInstances.id,
            seriesId: schema.eventInstances.seriesId,
            schedule: {
              dayOfWeek: seriesEvent.dayOfWeek,
              recurrencePattern: seriesEvent.recurrencePattern,
              recurrenceInterval: seriesEvent.recurrenceInterval,
              indexWithinInterval: seriesEvent.indexWithinInterval,
            },
            locationId: schema.locations.id,
            seriesDescription: sql<
              string | null
            >`CASE WHEN ${seriesEvent.locationId} IS NULL
            OR (${venue.isActive} AND inactive_home.id IS NULL)
            THEN ${seriesEvent.description} END`,
            startDate: schema.eventInstances.startDate,
            startTime: datedStart(seriesEvent),
            endTime: schema.eventInstances.endTime,
            seriesException: datedException(seriesEvent),
            highlight: schema.eventInstances.highlight,
            name: schema.eventInstances.name,
            description: instanceDescription(seriesEvent),
            lat: schema.locations.latitude,
            lon: schema.locations.longitude,
            aoName: aoOrg.name,
            regionName: regionOrg.name,
            // Same empty-logo fallback as eventsAndLocations: a one-off whose AO
            // has no logo shows the region's, then the client uses the F3 mark.
            aoLogo: sql<
              string | null
            >`COALESCE(NULLIF(${aoOrg.logoUrl}, ''), NULLIF(${regionOrg.logoUrl}, ''))`,
            ...addressFields,
            eventTypes: sql<{ id: number; name: string }[]>`COALESCE(
            json_agg(
              DISTINCT jsonb_build_object(
                'id', ${schema.eventTypes.id},
                'name', ${schema.eventTypes.name}
              )
            )
            FILTER (
              WHERE ${schema.eventTypes.id} IS NOT NULL
            ),
            '[]'
          )`,
          })
          .from(schema.eventInstances)
          // LEFT join so locationless exceptions (e.g. "closed") still reach the
          // client to flag their parent series. The active-location check moves to
          // the WHERE clause, applied only to rows that have a location.
          .leftJoin(
            seriesEvent,
            eq(seriesEvent.id, schema.eventInstances.seriesId),
          )
          .leftJoin(
            schema.locations,
            eq(
              schema.locations.id,
              mapVenueId(schema.eventInstances, seriesEvent),
            ),
          )
          .leftJoin(venue, eq(venue.id, seriesEvent.locationId))
          .leftJoin(
            sql`(${inactiveOrgAndDescendantIds()}) AS inactive_home`,
            sql`inactive_home.id = ${venue.orgId}`,
          )
          .leftJoin(aoOrg, eq(schema.eventInstances.orgId, aoOrg.id))
          .leftJoin(
            regionOrg,
            and(
              or(
                and(eq(aoOrg.orgType, "ao"), eq(regionOrg.id, aoOrg.parentId)),
                eq(regionOrg.id, aoOrg.id),
              ),
              eq(regionOrg.orgType, "region"),
            ),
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
            and(
              eq(
                schema.eventTypes.id,
                schema.eventInstancesXEventTypes.eventTypeId,
              ),
              eq(schema.eventTypes.isActive, true),
              orgAndAncestorsAreActive(schema.eventTypes.specificOrgId),
            ),
          )
          .where(isVisibleUpcomingInstance({ aoOrg, seriesEvent }))
          .groupBy(
            schema.eventInstances.id,
            schema.locations.id,
            schema.locations.latitude,
            schema.locations.longitude,
            schema.locations.addressStreet,
            schema.locations.addressStreet2,
            schema.locations.addressCity,
            schema.locations.addressState,
            schema.locations.addressCountry,
            aoOrg.id,
            aoOrg.name,
            aoOrg.logoUrl,
            regionOrg.logoUrl,
            regionOrg.name,
            venue.id,
            sql`inactive_home.id`,
            seriesEvent.id,
            seriesEvent.dayOfWeek,
            seriesEvent.recurrencePattern,
            seriesEvent.recurrenceInterval,
            seriesEvent.indexWithinInterval,
          )
          .orderBy(
            schema.eventInstances.startDate,
            schema.eventInstances.startTime,
            schema.eventInstances.id,
          );

        return instances.map(({ schedule, seriesDescription, ...instance }) => {
          const cadence = schedule ? formatSeriesCadence(schedule) : null;
          return {
            ...instance,
            cadence,
            seriesDescription: cadence ? seriesDescription : null,
            fullAddress: getFullAddress(instance),
          };
        });
      }),
    ),
  locationWorkout: publicReadProcedure
    .input(
      z.object({
        locationId: z.coerce
          .number()
          .describe("The unique identifier of the location"),
      }),
    )
    .route({
      method: "GET",
      path: "/location-workout",
      tags: ["map.location"],
      summary: "Get location workout data",
      description:
        "Retrieve detailed workout information for a specific location, including weekly events, local dated series for editing, and organization details for dated occurrences",
    })
    .output(
      z.object({
        location: z
          .object({
            id: z.number().describe("Location ID"),
            name: z.string().describe("Location name"),
            description: z.string().nullable().describe("Location description"),
            lat: z.number().describe("Location latitude"),
            lon: z.number().describe("Location longitude"),
            orgId: z.number().describe("Organization ID"),
            locationName: z.string().describe("Location name (alias)"),
            locationMeta: z
              .record(z.string(), z.unknown())
              .nullable()
              .describe("Location metadata"),
            locationAddress: z
              .string()
              .nullable()
              .describe("Location street address"),
            locationAddress2: z
              .string()
              .nullable()
              .describe("Location street address line 2"),
            locationCity: z.string().nullable().describe("Location city"),
            locationState: z.string().nullable().describe("Location state"),
            locationZip: z.string().nullable().describe("Location zip code"),
            locationCountry: z.string().nullable().describe("Location country"),
            isActive: z.boolean().describe("Whether the location is active"),
            created: z.string().describe("Location creation date"),
            updated: z.string().describe("Location last updated date"),
            locationDescription: z
              .string()
              .nullable()
              .describe("Location description (alias)"),
            parentId: z.number().nullable().describe("Parent AO org ID"),
            parentLogo: z.string().nullable().describe("Parent AO logo URL"),
            parentName: z.string().nullable().describe("Parent AO name"),
            parentWebsite: z.string().nullable().describe("Parent AO website"),
            parentEmail: z.string().nullable().describe("Parent AO email"),
            parentPhone: z.string().nullable().describe("Parent AO phone"),
            parentTwitter: z.string().nullable().describe("Parent AO Twitter"),
            parentFacebook: z
              .string()
              .nullable()
              .describe("Parent AO Facebook"),
            parentInstagram: z
              .string()
              .nullable()
              .describe("Parent AO Instagram"),
            regionId: z.number().nullable().describe("Region org ID"),
            regionName: z.string().nullable().describe("Region name"),
            regionLogo: z.string().nullable().describe("Region logo URL"),
            regionWebsite: z.string().nullable().describe("Region website"),
            regionEmail: z.string().nullable().describe("Region email"),
            regionPhone: z.string().nullable().describe("Region phone"),
            regionTwitter: z.string().nullable().describe("Region Twitter"),
            regionFacebook: z.string().nullable().describe("Region Facebook"),
            regionInstagram: z.string().nullable().describe("Region Instagram"),
            regionType: z.string().nullable().describe("Region org type"),
            datedSeries: z
              .array(locationSeries)
              .optional()
              .describe("Local non-weekly edit targets, not weekday slots"),
            datedChanges: z
              .array(datedChange)
              .optional()
              .describe(
                "Public changes through 30 days out for non-weekly workouts shown here",
              ),
            instanceOrgs: z
              .array(
                z.object({
                  instanceId: z.number().describe("Event instance ID"),
                  parentId: z.number().nullable(),
                  parentLogo: z.string().nullable(),
                  parentName: z.string().nullable(),
                  parentWebsite: z.string().nullable(),
                  parentEmail: z.string().nullable(),
                  parentPhone: z.string().nullable(),
                  parentTwitter: z.string().nullable(),
                  parentFacebook: z.string().nullable(),
                  parentInstagram: z.string().nullable(),
                  regionId: z.number().nullable(),
                  regionName: z.string().nullable(),
                  regionLogo: z.string().nullable(),
                  regionWebsite: z.string().nullable(),
                  regionEmail: z.string().nullable(),
                  regionPhone: z.string().nullable(),
                  regionTwitter: z.string().nullable(),
                  regionFacebook: z.string().nullable(),
                  regionInstagram: z.string().nullable(),
                  regionType: z.string().nullable(),
                }),
              )
              .describe(
                "AO and region context per visible upcoming instance, soonest first, including locations with recurring workouts",
              ),
            fullAddress: z
              .string()
              .nullable()
              .describe("Full formatted address"),
            events: z
              .array(locationSeries)
              .describe("Weekly schedules at this location"),
          })
          .nullable()
          .describe("Location with events"),
        message: z
          .string()
          .optional()
          .describe("Error message if location not found"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      void logIfOrgTreeExceedsMaxDepth(ctx.db);

      const parentOrg = aliasedTable(schema.orgs, "parent_org");
      const regionOrg = aliasedTable(schema.orgs, "region_org");

      const locationQuery = ctx.db
        .select({
          location: {
            id: schema.locations.id,
            name: schema.locations.name,
            description: schema.locations.description,
            lat: schema.locations.latitude,
            lon: schema.locations.longitude,
            orgId: schema.locations.orgId,
            locationName: schema.locations.name,
            locationMeta: schema.locations.meta,
            locationAddress: schema.locations.addressStreet,
            locationAddress2: schema.locations.addressStreet2,
            locationCity: schema.locations.addressCity,
            locationState: schema.locations.addressState,
            locationZip: schema.locations.addressZip,
            locationCountry: schema.locations.addressCountry,
            isActive: schema.locations.isActive,
            created: schema.locations.created,
            updated: schema.locations.updated,
            locationDescription: schema.locations.description,
            parentId: parentOrg.id,
            parentLogo: parentOrg.logoUrl,
            parentName: parentOrg.name,
            parentWebsite: parentOrg.website,
            parentEmail: parentOrg.email,
            parentPhone: parentOrg.phone,
            parentTwitter: parentOrg.twitter,
            parentFacebook: parentOrg.facebook,
            parentInstagram: parentOrg.instagram,
            regionId: regionOrg.id,
            regionName: regionOrg.name,
            regionLogo: regionOrg.logoUrl,
            regionWebsite: regionOrg.website,
            regionEmail: regionOrg.email,
            regionPhone: regionOrg.phone,
            regionTwitter: regionOrg.twitter,
            regionFacebook: regionOrg.facebook,
            regionInstagram: regionOrg.instagram,
            regionType: regionOrg.orgType,
          },
          event: {
            id: schema.events.id,
            name: schema.events.name,
            description: schema.events.description,
            dayOfWeek: schema.events.dayOfWeek,
            startTime: schema.events.startTime,
            endTime: schema.events.endTime,
            startDate: schema.events.startDate,
            endDate: schema.events.endDate,
            recurrencePattern: schema.events.recurrencePattern,
            recurrenceInterval: schema.events.recurrenceInterval,
            indexWithinInterval: schema.events.indexWithinInterval,
            eventTypes: sql<{ id: number; name: string }[]>`COALESCE(
            json_agg(
              DISTINCT jsonb_build_object(
                'id', ${schema.eventTypes.id},
                'name', ${schema.eventTypes.name}
              )
            )
            FILTER (
              WHERE ${schema.eventTypes.id} IS NOT NULL
            ),
            '[]'
          )`,
            aoId: parentOrg.id,
            aoLogo: parentOrg.logoUrl,
            aoWebsite: parentOrg.website,
            aoName: parentOrg.name,
          },
        })
        .from(schema.locations)
        .leftJoin(
          schema.events,
          and(
            eq(schema.locations.id, schema.events.locationId),
            eq(schema.events.isActive, true),
            eq(schema.events.isPrivate, false),
            or(
              withinCurrentEventDateWindow(),
              sql`NOT (${isWeeklySeries(schema.events)})`,
            ),
            // Org checks live in the join, not the WHERE: a location whose
            // only series sits under a retired org must still come back (with
            // no events) so the instance fallback below can run for one-offs
            // from other orgs that upcomingInstances still pins here.
            sql`NOT EXISTS (
              SELECT 1 FROM ${schema.orgs}
              WHERE ${schema.orgs.id} = ${schema.events.orgId}
                AND ${schema.orgs.isActive} = false
            )`,
            ancestorOrgsAreActive(schema.events.orgId),
          ),
        )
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
          schema.eventsXEventTypes,
          eq(schema.eventsXEventTypes.eventId, schema.events.id),
        )
        .leftJoin(
          schema.eventTypes,
          and(
            eq(schema.eventTypes.id, schema.eventsXEventTypes.eventTypeId),
            eq(schema.eventTypes.isActive, true),
            orgAndAncestorsAreActive(schema.eventTypes.specificOrgId),
          ),
        )
        .where(
          and(
            eq(schema.locations.id, input.locationId),
            eq(schema.locations.isActive, true),
          ),
        )
        .groupBy(
          schema.locations.id,
          schema.events.id,
          parentOrg.id,
          regionOrg.id,
        );

      const [results, upcomingInstanceOrgs] = await Promise.all([
        locationQuery,
        getInstanceOrgsAtLocation(ctx.db, input.locationId),
      ]);
      const location =
        results.find(({ event }) => event.id && !formatSeriesCadence(event))
          ?.location ?? results[0]?.location;
      const parents = results
        .map((r) => r.event)
        .filter(
          (
            e,
          ): e is NonNullable<(typeof results)[number]["event"]> & {
            id: number;
            name: string;
          } => e.id != null && e.name != null,
        )
        .map((e) => ({ ...e, id: e.id, name: e.name }));

      const events = parents.filter((event) => !formatSeriesCadence(event));
      const localSeriesIds = new Set(
        upcomingInstanceOrgs.map((row) => row.seriesId),
      );
      const datedSeries = parents.filter(
        (event) => localSeriesIds.has(event.id) && formatSeriesCadence(event),
      );

      // One-off instances and away-from-home occurrences can belong to different
      // orgs even when this location also hosts a recurring workout. Return each
      // visible instance's AO/region context for the selected workout. Only use
      // the soonest instance as the location-level default when no weekly slot exists.
      const instanceOrgs = (location ? upcomingInstanceOrgs : []).map(
        ({ seriesId: _seriesId, ...orgs }) => ({
          ...orgs,
          // Same empty-string logo handling as the location-level fields below
          // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
          parentLogo: orgs.parentLogo || null,
          // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
          regionLogo: orgs.regionLogo || null,
        }),
      );
      const fallbackInstanceOrgs =
        events.length === 0 ? instanceOrgs[0] : undefined;

      // No events and no instances → stale link (LEFT JOIN yields a
      // null-event row when all events fall outside the date window). Return
      // a message instead of throwing so the client shows a friendly panel.
      if (!location || (events.length === 0 && !fallbackInstanceOrgs)) {
        return {
          location: null,
          message: "This workout is no longer scheduled.",
        };
      }

      if (location.lat == null || location.lon == null) {
        return {
          location: null,
          message: `Lat/lng not found for location id: ${input.locationId}`,
        };
      }

      const { instanceId: _instanceId, ...defaultInstanceOrgs } =
        fallbackInstanceOrgs ?? {};
      const { parentLogo, regionLogo } = fallbackInstanceOrgs ?? location;
      const locationWithEvents = {
        ...location,
        ...defaultInstanceOrgs,
        instanceOrgs,
        datedSeries,
        datedChanges: await getDatedChanges(
          ctx.db,
          [...localSeriesIds].filter((id) => id != null),
          input.locationId,
        ),
        // Need to handle empty string values for parent and region logos
        // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
        parentLogo: !parentLogo ? null : parentLogo,
        // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
        regionLogo: !regionLogo ? null : regionLogo,
        lat: location.lat,
        lon: location.lon,
        fullAddress: getFullAddress(location),
        events: events.sort(
          (a, b) =>
            DayOfWeek.indexOf(a.dayOfWeek ?? "sunday") -
            DayOfWeek.indexOf(b.dayOfWeek ?? "sunday"),
        ),
      };

      return { location: locationWithEvents, message: undefined };
    }),
  regions: protectedProcedure
    .route({
      method: "GET",
      path: "/regions",
      tags: ["map.location"],
      summary: "Get all regions",
      description:
        "Retrieve a list of all active F3 regions with their basic information (id, name, logo, website)",
    })
    .output(
      z.object({
        regions: z.array(
          z.object({
            id: z.number().describe("Region ID"),
            name: z.string().describe("Region name"),
            logo: z.string().nullable().describe("Region logo"),
            website: z.string().nullable().describe("Region website"),
          }),
        ),
      }),
    )
    .handler(async ({ context: ctx }) => {
      const regions = await ctx.db
        .select({
          id: schema.orgs.id,
          name: schema.orgs.name,
          logoUrl: schema.orgs.logoUrl,
          website: schema.orgs.website,
        })
        .from(schema.orgs)
        .where(eq(schema.orgs.orgType, "region"));
      return {
        regions: regions.map((region) => ({
          id: region.id,
          name: region.name,
          logo: region.logoUrl,
          website: region.website,
        })),
      };
    }),
  regionsWithLocation: publicReadProcedure
    .route({
      method: "GET",
      path: "/regions-with-location",
      tags: ["map.location"],
      summary: "Get regions with coordinates",
      description:
        "Retrieve all active regions that have associated location coordinates. Useful for displaying region centers on a map.",
    })
    .output(
      z.object({
        regionsWithLocation: z.array(
          z.object({
            id: z.number().describe("Region ID"),
            name: z.string().describe("Region name"),
            locationId: z.number().describe("Location ID"),
            lat: z.number().describe("Location latitude"),
            lon: z.number().describe("Location longitude"),
            logo: z.string().nullable().describe("AO logo URL"),
          }),
        ),
      }),
    )
    .handler(({ context: ctx }) =>
      mapDataFor(
        ctx.reqHeaders,
        ctx.session?.user
          ? "regionsWithLocation:signed-in"
          : "regionsWithLocation:anonymous",
        async () => {
          if (!ctx.session?.user) void logIfOrgTreeExceedsMaxDepth(ctx.db);
          const region = aliasedTable(schema.orgs, "region");
          // One row per region, decided in SQL. Joining every AO and every
          // location of a region returned (AOs x locations) rows per region
          // (~100k rows for ~560 regions on prod data) that were then deduped in
          // JS with an O(n^2) findIndex: 3-5s of CPU per call that blocked every
          // other request on the API instance. Picks are deterministic: the
          // region's lowest-id active location with coordinates, and the logo of
          // one of its child orgs, preferring one that has a logo.
          const aoLogo = sql<string | null>`(
        SELECT ${schema.orgs.logoUrl} FROM ${schema.orgs}
        WHERE ${schema.orgs.parentId} = ${region.id}
        ORDER BY (${schema.orgs.logoUrl} IS NULL OR ${schema.orgs.logoUrl} = ''), ${schema.orgs.id}
        LIMIT 1
      )`;
          const rows = await ctx.db
            .selectDistinctOn([region.id], {
              id: region.id,
              name: region.name,
              locationId: schema.locations.id,
              lat: schema.locations.latitude,
              lon: schema.locations.longitude,
              logo: aoLogo,
            })
            .from(region)
            .innerJoin(schema.locations, eq(schema.locations.orgId, region.id))
            .where(
              and(
                eq(schema.locations.isActive, true),
                eq(region.isActive, true),
                !ctx.session?.user
                  ? ancestorOrgsAreActive(region.id)
                  : undefined,
                eq(region.orgType, "region"),
                isNotNull(schema.locations.latitude),
                isNotNull(schema.locations.longitude),
                // Only regions with at least one child org, active or inactive.
                exists(
                  sql`(SELECT 1 FROM ${schema.orgs} WHERE ${schema.orgs.parentId} = ${region.id})`,
                ),
              ),
            )
            .orderBy(region.id, schema.locations.id);

          const regionsWithLocation = rows
            .map((rwl) =>
              typeof rwl.lat === "number" && typeof rwl.lon === "number"
                ? { ...rwl, lat: rwl.lat, lon: rwl.lon }
                : null,
            )
            .filter(isTruthy);
          return { regionsWithLocation };
        },
      ),
    ),

  workoutCount: publicReadProcedure
    .route({
      method: "GET",
      path: "/workout-count",
      tags: ["map.location"],
      summary: "Get workout count",
      description:
        "Get the total count of active workouts across all locations",
    })
    .output(
      z.object({
        count: z
          .number()
          .optional()
          .describe("Total number of active workouts"),
      }),
    )
    .handler(async ({ context: ctx }) => {
      if (!ctx.session?.user) void logIfOrgTreeExceedsMaxDepth(ctx.db);
      const [result] = await ctx.db
        .select({ count: count() })
        .from(schema.events)
        .where(
          and(
            isNotNull(schema.events.locationId),
            eq(schema.events.isActive, true),
            !ctx.session?.user
              ? orgAndAncestorsAreActive(schema.events.orgId)
              : undefined,
            // publicReadProcedure lets an anonymous caller reach this
            // endpoint — keep the public total consistent with the
            // map's own event listing, which excludes private events.
            eq(schema.events.isPrivate, false),
          ),
        );

      return { count: result?.count };
    }),
  regionCount: publicReadProcedure
    .route({
      method: "GET",
      path: "/region-count",
      tags: ["map.location"],
      summary: "Get region count",
      description:
        "Get the total count of active F3 regions. Unless the caller is signed in or uses an API key with a role, regions under an inactive parent organization are not counted",
    })
    .output(
      z.object({
        count: z
          .number()
          .optional()
          .describe("Total number of active F3 regions"),
      }),
    )
    .handler(async ({ context: ctx }) => {
      if (!ctx.session?.user) void logIfOrgTreeExceedsMaxDepth(ctx.db);
      const regionOrg = aliasedTable(schema.orgs, "region_org");
      const [result] = await ctx.db
        .select({ count: count() })
        .from(regionOrg)
        .where(
          and(
            eq(regionOrg.isActive, true),
            eq(regionOrg.orgType, "region"),
            !ctx.session?.user
              ? ancestorOrgsAreActive(regionOrg.id)
              : undefined,
          ),
        );

      return { count: result?.count };
    }),
  locationIdToRegionNameLookup: publicReadProcedure
    .route({
      method: "GET",
      path: "/location-id-to-region-name-lookup",
      tags: ["map"],
      summary: "Location to region lookup",
      description: "Get a mapping of location IDs to their region names",
    })
    .handler(async ({ context: ctx }) => {
      if (!ctx.session?.user) void logIfOrgTreeExceedsMaxDepth(ctx.db);
      const regionOrg = aliasedTable(schema.orgs, "region_org");
      const parentOrg = aliasedTable(schema.orgs, "parent_org");
      const result = await ctx.db
        .select({
          locationId: schema.locations.id,
          regionName: regionOrg.name,
        })
        .from(schema.locations)
        .leftJoin(parentOrg, eq(schema.locations.orgId, parentOrg.id))
        .leftJoin(
          regionOrg,
          or(
            and(
              eq(schema.locations.orgId, regionOrg.id),
              eq(regionOrg.orgType, "region"),
            ),
            and(
              eq(parentOrg.orgType, "ao"),
              eq(parentOrg.parentId, regionOrg.id),
              eq(regionOrg.orgType, "region"),
            ),
          ),
        )
        .where(
          !ctx.session?.user
            ? orgAndAncestorsAreActive(schema.locations.orgId)
            : undefined,
        )
        .groupBy(schema.locations.id, regionOrg.id);

      const lookup = result.reduce(
        (acc, curr) => {
          if (curr.regionName) {
            acc[curr.locationId] = curr.regionName;
          }
          return acc;
        },
        {} as Record<number, string>,
      );

      return { lookup };
    }),
  getAOsInRegion: publicReadProcedure
    .input(
      z.object({
        regionId: z.preprocess(
          (value) =>
            typeof value === "string" && /^\s*-?\d+(\.0+)?\s*$/.test(value)
              ? Number(value)
              : value,
          z.number().int().min(1).max(2_147_483_647),
        ),
      }),
    )
    .output(
      z.object({
        aos: z.array(
          z.object({
            id: z.number(),
            name: z.string(),
            workouts: z.array(z.string()),
            // Street and city of the AO's default location, so that two AOs
            // with the same name can be told apart. Null when there is none.
            address: z.string().nullable(),
          }),
        ),
      }),
    )
    .route({
      method: "GET",
      path: "/aos-in-region",
      tags: ["map.location"],
      summary: "Get AOs in region",
      description: "Get a list of AOs in a region",
    })
    .handler(async ({ context: ctx, input }) => {
      if (!ctx.session?.user) void logIfOrgTreeExceedsMaxDepth(ctx.db);
      // The outer query joins `events` for the workout names, so the address
      // check below needs its own name for the table.
      const addressEvents = aliasedTable(schema.events, "address_events");
      const rows = await ctx.db
        .select({
          id: schema.orgs.id,
          name: schema.orgs.name,
          workouts: sql<string[]>`COALESCE(
            ARRAY_AGG(DISTINCT ${schema.events.name})
            FILTER (WHERE ${schema.events.name} IS NOT NULL),
            ARRAY[]::text[]
          )`,
          addressStreet: schema.locations.addressStreet,
          addressCity: schema.locations.addressCity,
        })
        .from(schema.orgs)
        .leftJoin(
          schema.locations,
          and(
            eq(schema.locations.id, schema.orgs.defaultLocationId),
            eq(schema.locations.isActive, true),
            // A location can stay active while all its workouts are private,
            // inactive, or owned by retired org branches. As in
            // `location.all`, an anonymous caller gets its address only when
            // an eligible workout already shows it on the public map.
            !ctx.session?.user
              ? exists(
                  ctx.db
                    .select({ one: sql`1` })
                    .from(addressEvents)
                    .where(
                      and(
                        eq(addressEvents.locationId, schema.locations.id),
                        eq(addressEvents.isActive, true),
                        eq(addressEvents.isPrivate, false),
                        orgAndAncestorsAreActive(addressEvents.orgId),
                      ),
                    ),
                )
              : undefined,
          ),
        )
        .leftJoin(
          schema.events,
          and(
            eq(schema.events.orgId, schema.orgs.id),
            eq(schema.events.isActive, true),
            // publicReadProcedure lets an anonymous caller reach this
            // endpoint — a private event's name shouldn't surface in
            // an AO's public workout list.
            eq(schema.events.isPrivate, false),
          ),
        )
        .where(
          and(
            eq(schema.orgs.parentId, input.regionId),
            eq(schema.orgs.orgType, "ao"),
            eq(schema.orgs.isActive, true),
            !ctx.session?.user
              ? orgAndAncestorsAreActive(schema.orgs.id)
              : undefined,
          ),
        )
        .groupBy(schema.orgs.id, schema.locations.id);
      const aos = rows.map(({ addressStreet, addressCity, ...ao }) => ({
        ...ao,
        address:
          [addressStreet, addressCity]
            .map((part) => part?.trim())
            .filter(isTruthy)
            .join(", ") || null,
      }));
      return { aos };
    }),
});
