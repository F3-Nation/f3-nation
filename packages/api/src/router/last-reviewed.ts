import { z } from "zod";

import type { AnyColumn, SQL } from "@acme/db";
import { aliasedTable, schema, sql } from "@acme/db";
import {
  deactivationDate,
  thresholdDate,
} from "@acme/shared/app/annual-review";
import { OrgType } from "@acme/shared/app/enums";
import { queryBooleanSchema } from "@acme/shared/app/functions";

import { getDescendantOrgIds } from "../get-descendant-org-ids";
import { inactiveOrgAndDescendantIds } from "../org-activity";
import { logIfOrgTreeExceedsMaxDepth } from "../org-tree";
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
  inInactiveBranch: z
    .boolean()
    .describe("True when the owning org or any org above it is inactive"),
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
  in_inactive_branch: boolean;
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
 * location: the event half of the rule location.all uses to hide a location
 * from anonymous callers. location.all's other half, the owning org's
 * branch, is the row's in_inactive_branch. Joins the query's `inactive` set,
 * so the check walks the org tree once per query rather than once per row.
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
 * Every active org, location and event due for review, one row each.
 * `scope`, when given, limits org rows to those ids and location and event
 * rows to those owned by one of them.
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
      ${inactive.id} IS NOT NULL AS in_inactive_branch,
      false AS is_private
    FROM ${schema.orgs} AS ${as("org")}
    LEFT JOIN ${schema.orgs} AS ${as("owner")} ON ${owner.id} = ${org.parentId}
    LEFT JOIN inactive ON ${inactive.id} = ${org.parentId}
    WHERE ${org.isActive} AND ${isDue(org.lastAnnualReview)} ${inScope(org.id)}

    UNION ALL

    SELECT
      'location',
      ${location.id},
      ${location.name},
      NULL,
      ${owner.id},
      ${owner.name},
      ${location.lastAnnualReview}::text,
      ${inactive.id} IS NOT NULL,
      ${locationIsPrivate}
    FROM ${schema.locations} AS ${as("location")}
    INNER JOIN ${schema.orgs} AS ${as("owner")} ON ${owner.id} = ${location.orgId}
    LEFT JOIN inactive ON ${inactive.id} = ${location.orgId}
    WHERE ${location.isActive} AND ${isDue(location.lastAnnualReview)} ${inScope(location.orgId)}

    UNION ALL

    SELECT
      'event',
      ${event.id},
      ${event.name},
      NULL,
      ${owner.id},
      ${owner.name},
      ${event.lastAnnualReview}::text,
      ${inactive.id} IS NOT NULL,
      ${event.isPrivate}
    FROM ${schema.events} AS ${as("event")}
    INNER JOIN ${schema.orgs} AS ${as("owner")} ON ${owner.id} = ${event.orgId}
    LEFT JOIN inactive ON ${inactive.id} = ${event.orgId}
    WHERE ${event.isActive} AND ${isDue(event.lastAnnualReview)} ${inScope(event.orgId)}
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

export const lastReviewedRouter = {
  all: publicReadProcedure
    .input(
      z.object({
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
        hideInactiveBranches: queryBooleanSchema
          .default(false)
          .describe(
            "Leave out rows whose owning org or any org above it is inactive",
          ),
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
        "Return the active orgs, locations and events not reviewed since the threshold date, with the review cycle's dates.",
    })
    .output(
      z.object({
        rows: z.array(rowSchema).describe("Active rows due for annual review"),
        total: z
          .number()
          .describe("Rows matching the filters, across all pages"),
        thresholdDate: z
          .string()
          .describe("Rows not reviewed since this date are due (YYYY-MM-DD)"),
        deactivationDate: z
          .string()
          .describe("Date rows still due are to be deactivated (YYYY-MM-DD)"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      void logIfOrgTreeExceedsMaxDepth(ctx.db);

      const scope =
        input.orgId === undefined
          ? null
          : input.includeDescendants
            ? await getDescendantOrgIds(ctx.db, [input.orgId])
            : [input.orgId];

      const filtered = sql`
        SELECT * FROM (${dueRows(scope)}) AS due
        ${input.hideInactiveBranches ? sql`WHERE NOT in_inactive_branch` : sql``}
      `;

      const [rows, total] = await Promise.all([
        ctx.db.execute<DueRow>(sql`
          ${filtered}
          ORDER BY ${orderBy(input.sortBy, input.sortDir)}
          LIMIT ${input.limit} OFFSET ${input.offset}
        `),
        ctx.db.$count(sql`(${filtered}) AS filtered`),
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
          inInactiveBranch: row.in_inactive_branch,
          isPrivate: row.is_private,
        })),
        total,
        thresholdDate,
        deactivationDate,
      };
    }),
};
