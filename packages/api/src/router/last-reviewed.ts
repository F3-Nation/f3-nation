import { z } from "zod";

import type { AppDb } from "@acme/db/client";
import type { AnyColumn, SQL } from "@acme/db";
import { aliasedTable, schema, sql } from "@acme/db";
import {
  campaignStart,
  deactivationDate,
  thresholdDate,
} from "@acme/shared/app/annual-review";
import { OrgType } from "@acme/shared/app/enums";
import { queryBooleanSchema } from "@acme/shared/app/functions";

import { logWarn } from "../logger";
import {
  descendantDepths,
  logDescendantDepthLimit,
  getDescendantOrgIds,
} from "../get-descendant-org-ids";
import { inactiveOrgAndDescendantIds } from "../org-activity";
import { logIfOrgTreeExceedsMaxDepth, ORG_TREE_MAX_DEPTH } from "../org-tree";
import { publicReadProcedure } from "../shared";

const EntityType = ["org", "location", "event"] as const;
const SortBy = ["name", "type", "owner", "lastReviewed"] as const;

const rowSchema = z.object({
  entityType: z.enum(EntityType).describe("Kind of row"),
  id: z.number().describe("ID of the org, location or event"),
  name: z.string().describe("Name of the org, location or event"),
  orgType: z
    .enum(OrgType)
    .nullable()
    .describe("Org type for an org row; null for locations and events"),
  ownerOrgId: z
    .number()
    .nullable()
    .describe(
      "Owning org: an org's parent, or a location's or event's org. Null for the nation",
    ),
  ownerOrgName: z.string().nullable().describe("Owning org's name"),
  lastAnnualReview: z
    .string()
    .nullable()
    .describe("Last annual review date (YYYY-MM-DD); null if never reviewed"),
  isPrivate: z
    .boolean()
    .describe(
      "True for a private event, or a location with no active public event in an active branch; always false for orgs",
    ),
});

interface DueRow extends Record<string, unknown> {
  entity_type: (typeof EntityType)[number];
  id: number;
  name: string;
  org_type: OrgType | null;
  owner_org_id: number | null;
  owner_org_name: string | null;
  last_annual_review: string | null;
  is_private: boolean;
}

const org = aliasedTable(schema.orgs, "org");
const location = aliasedTable(schema.locations, "location");
const event = aliasedTable(schema.events, "event");
const owner = aliasedTable(schema.orgs, "owner");
const as = (name: string) => sql.identifier(name);
const inactive = { id: sql`inactive.id` };
const pub = aliasedTable(schema.events, "pub");

/**
 * True when no active, non-private event in an active branch meets at the
 * location: the rule location.all uses to hide a location in an active branch
 * from anonymous callers. Joins the query's `inactive` set, so the check walks
 * the org tree once per query rather than once per row.
 */
const locationIsPrivate = sql`NOT EXISTS (
  SELECT 1 FROM ${schema.events} AS ${as("pub")}
  LEFT JOIN inactive AS ${as("pub_inactive")} ON ${sql.identifier("pub_inactive")}.id = ${pub.orgId}
  WHERE ${pub.locationId} = ${location.id}
    AND ${pub.isActive} AND NOT ${pub.isPrivate}
    AND ${sql.identifier("pub_inactive")}.id IS NULL
)`;

const isDue = (lastAnnualReview: AnyColumn) =>
  sql`(${lastAnnualReview} IS NULL OR ${lastAnnualReview} < ${thresholdDate})`;

/**
 * Every active org, location and event due for review whose owning orgs are
 * all active, one row each. `scope`, when given, limits org rows to those ids
 * and location and event rows to those owned by one of them.
 */
const dueRows = (scope: number[] | null) => {
  const inScope = (orgId: AnyColumn) =>
    scope ? sql`AND ${orgId} = ANY(${sql.param(scope)}::int[])` : sql``;

  return sql`
    WITH inactive AS (${inactiveOrgAndDescendantIds()})
    SELECT
      'org' AS entity_type,
      ${org.id} AS id,
      ${org.name} AS name,
      ${org.orgType}::text AS org_type,
      ${owner.id} AS owner_org_id,
      ${owner.name} AS owner_org_name,
      ${org.lastAnnualReview}::text AS last_annual_review,
      false AS is_private
    FROM ${schema.orgs} AS ${as("org")}
    LEFT JOIN ${schema.orgs} AS ${as("owner")} ON ${owner.id} = ${org.parentId}
    LEFT JOIN inactive ON ${inactive.id} = ${org.parentId}
    WHERE ${org.isActive} AND ${isDue(org.lastAnnualReview)}
      AND ${inactive.id} IS NULL ${inScope(org.id)}

    UNION ALL

    SELECT
      'location',
      ${location.id},
      ${location.name},
      NULL,
      ${owner.id},
      ${owner.name},
      ${location.lastAnnualReview}::text,
      ${locationIsPrivate}
    FROM ${schema.locations} AS ${as("location")}
    INNER JOIN ${schema.orgs} AS ${as("owner")} ON ${owner.id} = ${location.orgId}
    LEFT JOIN inactive ON ${inactive.id} = ${location.orgId}
    WHERE ${location.isActive} AND ${isDue(location.lastAnnualReview)}
      AND ${inactive.id} IS NULL ${inScope(location.orgId)}

    UNION ALL

    SELECT
      'event',
      ${event.id},
      ${event.name},
      NULL,
      ${owner.id},
      ${owner.name},
      ${event.lastAnnualReview}::text,
      ${event.isPrivate}
    FROM ${schema.events} AS ${as("event")}
    INNER JOIN ${schema.orgs} AS ${as("owner")} ON ${owner.id} = ${event.orgId}
    LEFT JOIN inactive ON ${inactive.id} = ${event.orgId}
    WHERE ${event.isActive} AND ${isDue(event.lastAnnualReview)}
      AND ${inactive.id} IS NULL ${inScope(event.orgId)}
  `;
};

/**
 * ORDER BY for the chosen sort. A null sorts first ascending and last
 * descending, so a never-reviewed row counts as the oldest. Ties break by
 * name, and every order ends with entity_type then id: a fixed result reads
 * in the same order every time, so consecutive pages over it never share or
 * skip a row. Rows that change between requests can still shift the pages.
 */
const orderBy = (
  sortBy: (typeof SortBy)[number],
  sortDir: "asc" | "desc",
): SQL => {
  const key = {
    name: sql`name`,
    type: sql`COALESCE('org.' || org_type, entity_type)`,
    owner: sql`owner_org_name`,
    lastReviewed: sql`last_annual_review`,
  }[sortBy];
  const direction =
    sortDir === "asc" ? sql`ASC NULLS FIRST` : sql`DESC NULLS LAST`;

  return sql`${key} ${direction}, name ASC, entity_type ASC, id ASC`;
};

const geography = z.object({
  orgId: z.coerce
    .number()
    .int()
    .min(1)
    .max(2_147_483_647)
    .optional()
    .describe("Limit to this org; omit for the whole nation"),
  includeDescendants: queryBooleanSchema
    .default(true)
    .describe("Also include every org below orgId and what they own"),
});
type Geography = z.infer<typeof geography>;

type Reader = Pick<AppDb, "execute">;

async function reviewScope(db: Reader, input: Geography) {
  if (input.orgId === undefined) return null;
  return input.includeDescendants
    ? getDescendantOrgIds(db, [input.orgId])
    : [input.orgId];
}

// Resolve membership inside the aggregate so a single timed statement
// sees one snapshot, even when an AO changes region during the request.
const activeOrgs = ({ orgId, includeDescendants }: Geography) => {
  const depths =
    orgId !== undefined && includeDescendants
      ? descendantDepths([orgId])
      : sql`SELECT NULL::integer AS id, 0 AS min_depth WHERE false`;
  const filter =
    orgId === undefined
      ? sql``
      : includeDescendants
        ? sql`AND ${org.id} IN (SELECT id FROM depths WHERE min_depth <= ${ORG_TREE_MAX_DEPTH})`
        : sql`AND ${org.id} = ${orgId}`;
  return sql`
  WITH depths AS (${depths}), inactive AS (${inactiveOrgAndDescendantIds()}), eligible AS (
  SELECT ${org.id}, ${org.orgType}, ${org.lastAnnualReview}
  FROM ${schema.orgs} AS ${as("org")}
  LEFT JOIN inactive ON ${inactive.id} = ${org.id}
  WHERE ${org.isActive} AND ${inactive.id} IS NULL
    ${filter}
  )`;
};

const truncated = sql`EXISTS (SELECT 1 FROM depths WHERE min_depth > ${ORG_TREE_MAX_DEPTH})`;

const groupSchema = z.object({
  type: z
    .enum(["ao", "region", "other", "location", "event"])
    .describe("Record type; other covers the remaining org types"),
  total: z.number().describe("Active records in this group"),
  qualifying: z.number().describe("Records meeting the review threshold"),
});
const cycleFields = {
  thresholdDate: z
    .string()
    .describe("Rows not reviewed since this date are due (YYYY-MM-DD)"),
  deactivationDate: z
    .string()
    .describe("Date rows still due are to be deactivated (YYYY-MM-DD)"),
};
const asOf = z.iso
  .datetime()
  .describe("UTC time the counts were computed; cached responses repeat it");

// Each panel has its own per-instance cache. Share concurrent requests, but
// bound memory even when callers send arbitrary org ids.
function cachedSummary<T>(
  load: (db: Reader, scope: Geography, asOf: string) => Promise<T>,
) {
  const entries = new Map<string, { expires: number; result: Promise<T> }>();
  return ({ context, input }: { context: { db: AppDb }; input: Geography }) => {
    const key = JSON.stringify([
      thresholdDate,
      deactivationDate,
      campaignStart,
      input.orgId,
      input.includeDescendants,
    ]);
    const now = Date.now();
    const hit = entries.get(key);
    if (hit && now < hit.expires) return hit.result;
    entries.delete(key);
    if (entries.size >= 512) entries.delete(entries.keys().next().value!);
    void logIfOrgTreeExceedsMaxDepth(context.db);
    const result = load(context.db, input, new Date(now).toISOString());
    entries.set(key, { expires: now + 300_000, result });
    void result.catch(() => {
      if (entries.get(key)?.result === result) entries.delete(key);
    });
    return result;
  };
}

const campaignSchema = z.object({
  qualifying: z
    .number()
    .describe("Distinct active records crossing the threshold since launch"),
  withEdits: z
    .number()
    .describe("Qualifying records edited in the same update"),
  emailAdded: z
    .number()
    .describe("Qualifying records gaining an email in that update"),
  logistics: z
    .number()
    .describe(
      "Qualifying records with location or schedule changes in that update",
    ),
});

export const lastReviewedRouter = {
  progress: publicReadProcedure
    .input(geography)
    .route({
      method: "GET",
      path: "/progress",
      tags: ["Last Reviewed"],
      summary:
        "Count active and qualifying records by type across the selected area",
    })
    .output(
      z.object({
        ...cycleFields,
        asOf,
        groups: z
          .array(groupSchema)
          .describe("Nonempty groups across all pages"),
      }),
    )
    .handler(
      cachedSummary(async (db, scope, asOf) => {
        const [result] = await db.execute<{
          groups: z.infer<typeof groupSchema>[];
          truncated: boolean;
        }>(sql`
        ${activeOrgs(scope)}, records AS (
          SELECT CASE WHEN org_type IN ('ao', 'region') THEN org_type::text ELSE 'other' END AS type,
                 last_annual_review FROM eligible
          UNION ALL
          SELECT 'location', ${location.lastAnnualReview}
          FROM ${schema.locations} AS ${as("location")}
          JOIN eligible ON eligible.id = ${location.orgId} WHERE ${location.isActive}
          UNION ALL
          SELECT 'event', ${event.lastAnnualReview}
          FROM ${schema.events} AS ${as("event")}
          JOIN eligible ON eligible.id = ${event.orgId} WHERE ${event.isActive}
        ), counts AS (
        SELECT type, count(*)::int AS total,
          (count(*) FILTER (WHERE last_annual_review >= ${thresholdDate}))::int AS qualifying
        FROM records GROUP BY type
        )
        SELECT ${truncated} AS truncated, coalesce(jsonb_agg(counts ORDER BY type), '[]'::jsonb) AS groups FROM counts
      `);
        if (result!.truncated) logDescendantDepthLimit(1);
        return {
          thresholdDate,
          deactivationDate,
          asOf,
          groups: result!.groups,
        };
      }),
    ),
  activity: publicReadProcedure
    .input(geography)
    .route({
      method: "GET",
      path: "/activity",
      tags: ["Last Reviewed"],
      summary: "Count review changes and weekly edits in the selected area",
    })
    .output(
      z.object({
        ...cycleFields,
        asOf,
        campaignStart: z.iso
          .datetime()
          .describe("Inclusive campaign launch instant"),
        campaign: campaignSchema
          .nullable()
          .describe(
            "Overlapping counts, or null without complete campaign history",
          ),
        weeks: z
          .array(z.number().nullable())
          .length(7)
          .describe(
            "Distinct records edited per trailing seven days, oldest first; null for incomplete periods",
          ),
      }),
    )
    .handler(
      cachedSummary(async (db, scope, asOf) => {
        // JSON preserves missing weeks; the driver's integer array parser
        // treats SQL NULL elements as numbers.
        const [counts] = await db.execute<{
          campaign: z.infer<typeof campaignSchema> | null;
          weeks: (number | null)[];
          capture_missing: boolean;
          truncated: boolean;
        }>(sql`
        ${activeOrgs(scope)}
        SELECT ${truncated} AS truncated, CASE WHEN qualifying IS NOT NULL THEN jsonb_build_object(
          'qualifying', qualifying, 'withEdits', with_edits,
          'emailAdded', email_added, 'logistics', logistics
        ) END AS campaign, to_jsonb(weeks) AS weeks, capture_missing
        FROM public.review_activity(
          ARRAY(SELECT id FROM eligible), ${thresholdDate}::date,
          ${campaignStart}::timestamptz, ${asOf}::timestamptz
        )
      `);
        if (counts!.truncated) logDescendantDepthLimit(1);
        if (counts!.capture_missing)
          logWarn("api.last_reviewed.activity_capture_missing", {});
        return {
          thresholdDate,
          deactivationDate,
          asOf,
          campaignStart,
          campaign: counts!.campaign,
          weeks: counts!.weeks,
        };
      }),
    ),
  all: publicReadProcedure
    .input(
      geography.extend({
        sortBy: z.enum(SortBy).default("lastReviewed").describe("Sort key"),
        sortDir: z
          .enum(["asc", "desc"])
          .default("asc")
          .describe("Sort direction"),
        limit: z.coerce
          .number()
          .int()
          .min(1)
          .max(100)
          .default(100)
          .describe("Rows per page"),
        offset: z.coerce
          .number()
          .int()
          .min(0)
          .default(0)
          .describe("Rows to skip"),
      }),
    )
    .route({
      method: "GET",
      path: "/",
      tags: ["Last Reviewed"],
      summary: "List rows due for annual review",
      description:
        "Return the active orgs, locations and events not reviewed since the threshold date, leaving out any whose owning org or an org above it is inactive, with the review cycle's dates.",
    })
    .output(
      z.object({
        rows: z
          .array(rowSchema)
          .describe("Active rows in active branches due for annual review"),
        total: z
          .number()
          .describe("Rows matching the filters, across all pages"),
        ...cycleFields,
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      void logIfOrgTreeExceedsMaxDepth(ctx.db);
      const due = dueRows(await reviewScope(ctx.db, input));

      const [rows, total] = await Promise.all([
        ctx.db.execute<DueRow>(sql`
          SELECT * FROM (${due}) AS due
          ORDER BY ${orderBy(input.sortBy, input.sortDir)}
          LIMIT ${input.limit} OFFSET ${input.offset}
        `),
        ctx.db.$count(sql`(${due}) AS due`),
      ]);

      return {
        rows: rows.map((row) => ({
          entityType: row.entity_type,
          id: row.id,
          name: row.name,
          orgType: row.org_type,
          ownerOrgId: row.owner_org_id,
          ownerOrgName: row.owner_org_name,
          lastAnnualReview: row.last_annual_review,
          isPrivate: row.is_private,
        })),
        total,
        thresholdDate,
        deactivationDate,
      };
    }),
};
