import { ORPCError } from "@orpc/server";
import type { SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { z } from "zod";
import { reviewOffset, validateReviewInput } from "./review-date";

import {
  aliasedTable,
  and,
  asc,
  count,
  countDistinct,
  eq,
  ilike,
  inArray,
  or,
  schema,
  sql,
} from "@acme/db";
import type { AppDb } from "@acme/db/client";
import { F3_NATION_ORG_ID } from "@acme/shared/app/constants";
import { IsActiveStatus, OrgType } from "@acme/shared/app/enums";
import {
  arrayOrSingle,
  parseSorting,
  queryBooleanSchema,
} from "@acme/shared/app/functions";
import { orgTypeDisplay } from "@acme/shared/app/org-hierarchy";
import { ORG_ALL_SORT_IDS } from "@acme/shared/app/org-sorting";
import type { OrgAllSortId } from "@acme/shared/app/org-sorting";
import { Permission } from "@acme/shared/app/permissions";
import { OrgInsertSchema } from "@acme/validators";

import { assertValidParentType } from "../assert-valid-parent-type";
import { checkHasRoleOnOrg } from "../check-has-role-on-org";
import { getDescendantOrgIds } from "../get-descendant-org-ids";
import { getEditableOrgIdsForUser } from "../get-editable-org-ids";
import { getSessionRoles } from "../get-session-roles";
import { getSortingColumns } from "../get-sorting-columns";
import { logError } from "../logger";
import {
  assertDefaultLocationIsActive,
  moveAOLocsToNewRegion,
} from "../lib/move-ao-locs-to-new-region";
import { paginationFields, resolvePagination } from "../lib/pagination";
import {
  claimFirstAdmin,
  regionDetailsInputSchema,
  regionIdSchema,
  saveRegionDetails,
} from "../lib/region-details";
import { notifyMapDataChange } from "../lib/webhook-events";
import { orgAndAncestorsAreActive } from "../org-activity";
import { orgAncestorName } from "../org-ancestor-name";
import { logIfOrgTreeExceedsMaxDepth } from "../org-tree";
import type { Context } from "../shared";
import {
  adminProcedure,
  editorProcedure,
  permissionProcedure,
  protectedProcedure,
  publicReadProcedure,
} from "../shared";
import { withPagination } from "../with-pagination";

const DEFAULT_ORG_TYPES = ["region"] as const satisfies readonly OrgType[];

// Shared filter schema for orgs (used by both `all` and `count` endpoints)
const orgFilterSchema = z.object({
  orgTypes: arrayOrSingle(z.enum(OrgType))
    .refine((val) => val.length >= 1, {
      error: "At least one orgType is required",
    })
    .default([...DEFAULT_ORG_TYPES])
    .describe(
      `Filter organizations by type. Returns orgs matching ANY of the given types (${OrgType.join(", ")}). Defaults to [${DEFAULT_ORG_TYPES.join(", ")}].`,
    ),
  searchTerm: z
    .string()
    .optional()
    .describe(
      "Search organizations by name or description. Case-insensitive partial matching.",
    ),
  statuses: arrayOrSingle(z.enum(IsActiveStatus))
    .optional()
    .describe(
      `Filter organizations by status. Matches orgs with ANY of the given statuses (${IsActiveStatus.join(", ")}).`,
    ),
  activeAncestorsOnly: queryBooleanSchema
    .optional()
    .describe(
      "If true, also require the organization and every ancestor to be active. This narrows the status filter rather than replacing it. Omitted or false preserves signed-in status filtering; anonymous reads always apply this check.",
    ),
  parentOrgIds: arrayOrSingle(z.coerce.number())
    .optional()
    .describe(
      "Filter organizations by parent ID(s). Returns orgs with ANY of the specified parents.",
    ),
  onlyMine: z.coerce
    .boolean()
    .optional()
    .describe(
      "If true, only return organizations where the requester has editor or admin role.",
    ),
});

type OrgFilterInput = z.infer<typeof orgFilterSchema>;

// Extended schema with pagination and sorting for the `all` endpoint
const orgAllInputSchema = orgFilterSchema.extend({
  ...paginationFields("organizations"),
  sorting: parseSorting().describe(
    `Sort results by field(s). Format: [{ id: 'fieldName', desc: true/false }]. Available fields: ${ORG_ALL_SORT_IDS.join(", ")}. sectorName and territoryName require orgTypes to be exactly ["area"].`,
  ),
});

// Schema for the `accessible` endpoint with pagination and sorting
const orgAccessibleInputSchema = z.object({
  orgTypes: arrayOrSingle(z.enum(OrgType)).optional(),
  ...paginationFields("organizations"),
  sorting: parseSorting(),
});

// Aliased tables used across org queries
const org = aliasedTable(schema.orgs, "org");
const parentOrg = aliasedTable(schema.orgs, "parent_org");

/**
 * Resolves editable org IDs for "onlyMine" filter
 * Returns null if user has no access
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

// publicReadProcedure lets signed-out callers reach `all` and `byId`, so both
// hide private org details from them. Review freshness is public, so
// lastAnnualReview isn't masked.
const SENSITIVE_ORG_FIELD_MASK = {
  email: null,
  phone: null,
  meta: null,
} as const;

/**
 * Builds the WHERE clause for org queries based on filter input
 */
function buildOrgWhereClause(params: {
  input: OrgFilterInput;
  editableOrgIds: number[];
  isNationAdmin: boolean;
  isAnonymous: boolean;
}): SQL | undefined {
  const { input, editableOrgIds, isNationAdmin, isAnonymous } = params;

  // `all` is public; `count` stays protected. For anonymous list callers,
  // clamp to active-only regardless of what `statuses` they pass, since
  // inactive orgs were never meant to be public. Authenticated behavior
  // (including an explicit request for inactive/both) is unchanged.
  const effectiveStatuses = isAnonymous
    ? (["active"] as NonNullable<OrgFilterInput["statuses"]>)
    : input.statuses;

  return and(
    inArray(org.orgType, input.orgTypes),
    isAnonymous || input.activeAncestorsOnly
      ? orgAndAncestorsAreActive(org.id)
      : undefined,
    !effectiveStatuses
      ? eq(org.isActive, true)
      : !effectiveStatuses.length ||
          effectiveStatuses.length === IsActiveStatus.length
        ? undefined
        : effectiveStatuses.includes("active")
          ? eq(org.isActive, true)
          : eq(org.isActive, false),
    input.searchTerm
      ? or(
          ilike(org.name, `%${input.searchTerm}%`),
          ilike(org.description, `%${input.searchTerm}%`),
        )
      : undefined,
    input.parentOrgIds?.length
      ? inArray(org.parentId, input.parentOrgIds)
      : undefined,
    // Filter by editable org IDs if onlyMine is true and not a nation admin
    input.onlyMine && !isNationAdmin && editableOrgIds.length > 0
      ? inArray(org.id, editableOrgIds)
      : undefined,
  );
}

/**
 * Gets the count of orgs matching the given WHERE clause
 */
async function getOrgCount(params: {
  db: AppDb;
  where: SQL | undefined;
}): Promise<number> {
  const { db, where } = params;

  // TS6.0: aliasedTable complex conditional types require explicit annotation
  const [result] = (await db
    .select({ count: countDistinct(org.id) })
    .from(org)
    .leftJoin(parentOrg, eq(org.parentId, parentOrg.id))
    .where(where)) as { count: number }[];

  return result?.count ?? 0;
}

export const orgRouter = {
  all: publicReadProcedure
    .input(orgAllInputSchema)
    .route({
      method: "GET",
      path: "/",
      tags: ["org"],
      summary: "List all organizations",
      description:
        "Get a paginated list of organizations (regions, areas, AOs, etc.) filtered by type, status, and other criteria. Supports searching, sorting, and pagination. Organizations are organized hierarchically.",
    })
    .output(
      z.object({
        orgs: z.array(
          z.object({
            id: z.number().describe("Organization ID"),
            parentId: z.number().nullable().describe("Parent organization ID"),
            name: z.string().describe("Organization name"),
            orgType: z.enum(OrgType).describe("Organization type"),
            defaultLocationId: z
              .number()
              .nullable()
              .describe("Default location ID"),
            description: z
              .string()
              .nullable()
              .describe("Organization description"),
            isActive: z
              .boolean()
              .describe("Whether the organization is active"),
            logoUrl: z.string().nullable().describe("Organization logo URL"),
            website: z.string().nullable().describe("Organization website"),
            email: z.string().nullable().describe("Organization email"),
            phone: z.string().nullable().describe("Organization phone number"),
            twitter: z
              .string()
              .nullable()
              .describe("Organization Twitter handle"),
            facebook: z
              .string()
              .nullable()
              .describe("Organization Facebook page"),
            instagram: z
              .string()
              .nullable()
              .describe("Organization Instagram handle"),
            lastAnnualReview: z
              .string()
              .nullable()
              .describe("Last annual review date"),
            meta: z
              .record(z.string(), z.unknown())
              .nullable()
              .describe("Organization metadata"),
            created: z.string().describe("Organization creation date"),
            parentOrgName: z
              .string()
              .nullable()
              .describe("Parent organization name"),
            parentOrgType: z
              .enum(OrgType)
              .nullable()
              .describe("Parent organization type"),
            aoCount: z
              .number()
              .nullable()
              .describe("Number of AOs under this organization"),
          }),
        ),
        total: z.number().describe("Total number of organizations"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      // Correlated ancestor sorting is bounded to the Area table, not AO listings.
      if (
        input.sorting?.some(({ id }) =>
          ["sectorName", "territoryName"].includes(id),
        ) &&
        (input.orgTypes.length !== 1 || input.orgTypes[0] !== "area")
      ) {
        throw new ORPCError("BAD_REQUEST", {
          message: 'Ancestor sorting requires orgTypes to be exactly ["area"].',
        });
      }

      // orgAllInputSchema is a required object (not `.optional()`), same as
      // the unguarded `input.onlyMine` below — no `?.` needed here.
      // resolvePagination already bounds the "omit both params"
      // branch to a single default-sized page for every caller, so an
      // anonymous caller reaching this endpoint can no longer scrape
      // the whole table in one request — no anonymous-specific override
      // needed here (unlike isActive/email/meta/etc, which still is below).
      const { limit, offset, usePagination } = resolvePagination({
        pageSize: input.pageSize,
        pageIndex: input.pageIndex,
        defaultPageSize: 10,
      });

      // Resolve editable org IDs for "onlyMine" filter
      const editableResult = await resolveEditableOrgIds({
        ctx,
        onlyMine: input.onlyMine,
      });

      // If user has no access, return empty result
      if (editableResult === null) {
        return { orgs: [], total: 0 };
      }

      const { editableOrgIds, isNationAdmin } = editableResult;

      if (!ctx.session?.user || input.activeAncestorsOnly)
        void logIfOrgTreeExceedsMaxDepth(ctx.db);
      const where = buildOrgWhereClause({
        input,
        editableOrgIds,
        isNationAdmin,
        isAnonymous: !ctx.session?.user,
      });

      // asc(id) is appended as a final tiebreaker -- a caller-supplied
      // custom sort isn't guaranteed unique, so without one, offset
      // pagination across separate requests (e.g. useFetchAllPages) could
      // return the same org on two pages or skip one entirely.
      const sortedColumns = getSortingColumns(
        input.sorting,
        {
          id: org.id,
          name: org.name,
          parentOrgName: parentOrg.name,
          sectorName: orgAncestorName(org.id, "sector"),
          territoryName: orgAncestorName(org.id, "territory"),
          aoCount: org.aoCount,
          lastAnnualReview: org.lastAnnualReview,
          status: org.isActive,
          created: org.created,
        } satisfies Record<OrgAllSortId, PgColumn | SQL>,
        "id",
        new Set([
          "parentOrgName",
          "lastAnnualReview",
          "sectorName",
          "territoryName",
        ] as const),
      ).concat(asc(org.id));

      const total = await getOrgCount({ db: ctx.db, where });

      const select = {
        id: org.id,
        parentId: org.parentId,
        name: org.name,
        orgType: org.orgType,
        defaultLocationId: org.defaultLocationId,
        description: org.description,
        isActive: org.isActive,
        logoUrl: org.logoUrl,
        website: org.website,
        email: org.email,
        phone: org.phone,
        twitter: org.twitter,
        facebook: org.facebook,
        instagram: org.instagram,
        lastAnnualReview: org.lastAnnualReview,
        meta: org.meta,
        created: org.created,
        parentOrgName: parentOrg.name,
        parentOrgType: parentOrg.orgType,
        aoCount: org.aoCount,
      };

      const query = ctx.db
        .select(select)
        .from(org)
        .leftJoin(parentOrg, eq(org.parentId, parentOrg.id))
        .where(where);

      const orgs_untyped = usePagination
        ? await withPagination(query.$dynamic(), sortedColumns, offset, limit)
        : await query.orderBy(...sortedColumns).limit(limit);

      const isAnonymousAll = !ctx.session?.user;
      const orgs = isAnonymousAll
        ? orgs_untyped.map((o) =>
            Object.assign({}, o, SENSITIVE_ORG_FIELD_MASK),
          )
        : orgs_untyped;

      // Something is broken with org to org types
      return { orgs, total };
    }),

  count: protectedProcedure
    .input(orgFilterSchema)
    .route({
      method: "GET",
      path: "/count",
      tags: ["org"],
      summary: "Count organizations",
      description:
        "Get the total count of organizations matching the specified filters. Useful for determining pagination requirements.",
    })
    .output(
      z.object({
        count: z.number().describe("Total number of matching organizations"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      // Resolve editable org IDs for "onlyMine" filter
      const editableResult = await resolveEditableOrgIds({
        ctx,
        onlyMine: input.onlyMine,
      });

      // If user has no access, return 0
      if (editableResult === null) {
        return { count: 0 };
      }

      const { editableOrgIds, isNationAdmin } = editableResult;

      if (input.activeAncestorsOnly) void logIfOrgTreeExceedsMaxDepth(ctx.db);
      const where = buildOrgWhereClause({
        input,
        editableOrgIds,
        isNationAdmin,
        isAnonymous: false,
      });

      const count = await getOrgCount({ db: ctx.db, where });

      return { count };
    }),

  accessible: protectedProcedure
    .input(orgAccessibleInputSchema.optional())
    .route({
      method: "GET",
      path: "/accessible",
      tags: ["org"],
      summary: "Get accessible organizations",
      description:
        "Get all organizations that the current user has access to. If user has orgId=1 (F3 Nation), returns all orgs. Otherwise returns only assigned orgs. Supports pagination and sorting.",
    })
    .output(
      z.object({
        orgs: z
          .array(
            z.object({
              id: z.number().describe("Organization ID"),
              name: z.string().describe("Organization name"),
              orgType: z.enum(OrgType).describe("Organization type"),
              parentId: z
                .number()
                .nullable()
                .describe("Parent organization ID"),
              roles: z
                .array(z.string())
                .describe("Roles the user has on this organization"),
            }),
          )
          .describe("List of accessible organizations"),
        total: z.number().describe("Total number of accessible organizations"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      if (!ctx.session?.id) {
        throw new ORPCError("UNAUTHORIZED", {
          message: "You are not authorized to get your orgs",
        });
      }

      const { limit, offset, usePagination } = resolvePagination({
        pageSize: input?.pageSize,
        pageIndex: input?.pageIndex,
        defaultPageSize: 10,
      });

      const sessionRoles = await getSessionRoles(ctx);

      // If user has F3 Nation role, return all orgs with pagination and sorting
      if (sessionRoles.some((role) => role.orgId === F3_NATION_ORG_ID)) {
        // asc(id) is appended as a final tiebreaker -- neither the default
        // sort (by name, not unique) nor a caller-supplied custom sort is
        // guaranteed unique, so without one, offset pagination across
        // separate requests (e.g. useFetchAllPages) could return the same
        // org on two pages or skip one entirely.
        const sortedColumns = getSortingColumns(
          input?.sorting,
          {
            id: schema.orgs.id,
            name: schema.orgs.name,
            orgType: schema.orgs.orgType,
            parentId: schema.orgs.parentId,
          },
          "name",
        ).concat(asc(schema.orgs.id));

        const baseQuery = ctx.db
          .select({
            id: schema.orgs.id,
            name: schema.orgs.name,
            orgType: schema.orgs.orgType,
            parentId: schema.orgs.parentId,
          })
          .from(schema.orgs)
          .where(
            input?.orgTypes?.length
              ? inArray(schema.orgs.orgType, input.orgTypes)
              : undefined,
          );

        const totalQuery = ctx.db
          .select({ count: count(schema.orgs.id) })
          .from(schema.orgs)
          .where(
            input?.orgTypes?.length
              ? inArray(schema.orgs.orgType, input.orgTypes)
              : undefined,
          );

        const [totalResult] = await totalQuery;
        const total = totalResult?.count ?? 0;

        const allOrgs = usePagination
          ? await withPagination(
              baseQuery.$dynamic(),
              sortedColumns,
              offset,
              limit,
            )
          : await baseQuery.orderBy(...sortedColumns).limit(limit);

        return {
          orgs: allOrgs.map((org) => ({
            id: org.id,
            name: org.name,
            orgType: org.orgType,
            parentId: org.parentId,
            roles: [], // No roles when returning all orgs
          })),
          total,
        };
      }

      // Build a map of orgId -> role names for the user's direct assignments
      const directRolesMap = new Map<string, string[]>();
      for (const role of sessionRoles) {
        const key = String(role.orgId);
        directRolesMap.set(key, [
          ...(directRolesMap.get(key) ?? []),
          role.roleName,
        ]);
      }

      // Get direct editable roots, then expand their descendants once.
      const { editableRootOrgIds } = await getEditableOrgIdsForUser(ctx);

      const editableOrgIds =
        editableRootOrgIds.length > 0
          ? await getDescendantOrgIds(ctx.db, editableRootOrgIds)
          : [];

      const editableOrgsWhere = and(
        inArray(schema.orgs.id, editableOrgIds),
        input?.orgTypes?.length
          ? inArray(schema.orgs.orgType, input.orgTypes)
          : undefined,
      );

      // asc(id) is appended as a final tiebreaker, same reasoning as the F3
      // Nation branch above -- without one, offset pagination across
      // separate requests (e.g. useFetchAllPages) could return the same org
      // on two pages or skip one entirely. Falls back to ordering by id
      // alone (ascending) when the caller supplies no sorting, matching
      // this endpoint's longstanding default.
      const sortedColumns =
        input?.sorting && input.sorting.length > 0
          ? getSortingColumns(
              input.sorting,
              {
                id: schema.orgs.id,
                name: schema.orgs.name,
                orgType: schema.orgs.orgType,
                parentId: schema.orgs.parentId,
              },
              "id",
            ).concat(asc(schema.orgs.id))
          : [asc(schema.orgs.id)];

      const editableOrgsQuery = ctx.db
        .select({
          id: schema.orgs.id,
          name: schema.orgs.name,
          orgType: schema.orgs.orgType,
          parentId: schema.orgs.parentId,
        })
        .from(schema.orgs)
        .where(editableOrgsWhere);

      const totalQuery = ctx.db
        .select({ count: count(schema.orgs.id) })
        .from(schema.orgs)
        .where(editableOrgsWhere);

      const [totalResult] = await totalQuery;
      const total = totalResult?.count ?? 0;

      // Sort/offset/limit pushed into SQL rather than loading every
      // editable org into memory and slicing -- useFetchAllPages (the
      // caller this endpoint's pagination exists for) requests one page at
      // a time, so an in-memory sort-then-slice here re-fetched and
      // re-sorted the entire dataset on every single page request.
      const editableOrgsData = usePagination
        ? await withPagination(
            editableOrgsQuery.$dynamic(),
            sortedColumns,
            offset,
            limit,
          )
        : await editableOrgsQuery.orderBy(...sortedColumns).limit(limit);

      const paginatedOrgs = editableOrgsData.map((org) => ({
        id: org.id,
        name: org.name,
        orgType: org.orgType,
        parentId: org.parentId,
        roles: directRolesMap.get(String(org.id)) ?? [],
      }));

      // Sorting and pagination are pushed into the SQL query above
      // (editableOrgsQuery/withPagination) rather than done here in
      // memory; `paginatedOrgs` and `total` are already final. No anonymous
      // masking needed here: `protectedProcedure` already requires
      // `ctx.session.user`, so an anonymous caller never reaches this
      // handler at all (unlike `all`/`byId`, which run on
      // `publicReadProcedure`).
      return { orgs: paginatedOrgs, total };
    }),

  byId: publicReadProcedure
    .input(
      z.object({
        id: z.coerce
          .number()
          .describe("The unique identifier of the organization"),
        orgType: z
          .enum(OrgType)
          .optional()
          .describe("Hint for the organization type to optimize queries"),
      }),
    )
    .route({
      method: "GET",
      path: "/id/{id}",
      tags: ["org"],
      summary: "Get organization by ID",
      description:
        "Retrieve detailed information about a specific organization including its structure, metadata, and parent/child relationships",
    })
    .output(
      z.object({
        org: z
          .object({
            id: z.number().describe("Organization ID"),
            parentId: z.number().nullable().describe("Parent organization ID"),
            name: z.string().describe("Organization name"),
            orgType: z.enum(OrgType).describe("Organization type"),
            defaultLocationId: z
              .number()
              .nullable()
              .describe("Default location ID"),
            description: z
              .string()
              .nullable()
              .describe("Organization description"),
            isActive: z
              .boolean()
              .describe("Whether the organization is active"),
            logoUrl: z.string().nullable().describe("Organization logo URL"),
            website: z.string().nullable().describe("Organization website"),
            email: z.string().nullable().describe("Organization email"),
            phone: z.string().nullable().describe("Organization phone number"),
            twitter: z
              .string()
              .nullable()
              .describe("Organization Twitter handle"),
            facebook: z
              .string()
              .nullable()
              .describe("Organization Facebook page"),
            instagram: z
              .string()
              .nullable()
              .describe("Organization Instagram handle"),
            lastAnnualReview: z
              .string()
              .nullable()
              .describe("Last annual review date"),
            meta: z
              .record(z.string(), z.unknown())
              .nullable()
              .describe("Organization metadata"),
            created: z.string().describe("Organization creation date"),
            updated: z.string().describe("Organization last updated date"),
            aoCount: z
              .number()
              .nullable()
              .describe("Number of AOs under this organization"),
          })
          .nullable()
          .describe("The organization"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const isAnonymous = !ctx.session?.user;
      if (isAnonymous) void logIfOrgTreeExceedsMaxDepth(ctx.db);
      const [org] = await ctx.db
        .select()
        .from(schema.orgs)
        .where(
          and(
            eq(schema.orgs.id, input.id),
            input.orgType ? eq(schema.orgs.orgType, input.orgType) : undefined,
            isAnonymous ? orgAndAncestorsAreActive(schema.orgs.id) : undefined,
          ),
        );
      return {
        org: org
          ? isAnonymous
            ? { ...org, ...SENSITIVE_ORG_FIELD_MASK }
            : org
          : null,
      };
    }),

  crupdate: editorProcedure
    .input(
      OrgInsertSchema.partial({
        id: true,
        parentId: true,
        phone: true,
        website: true,
        twitter: true,
        facebook: true,
        instagram: true,
      }).safeExtend(reviewOffset),
    )
    .route({
      method: "POST",
      path: "/",
      tags: ["org"],
      summary: "Create or update organization",
      description: `Create a new organization or update an existing one. Requires editor role for the organization or its parent. Organizations follow a hierarchical structure (${[
        ...OrgType,
      ]
        .reverse()
        .map((t) => orgTypeDisplay[t].label.toLowerCase())
        .join(
          " → ",
        )}). Deactivating an active AO requires resource-scoped admin permission and deactivates its event series and future instances.`,
    })
    .output(
      z.object({
        org: z
          .object({
            id: z.number().describe("Organization ID"),
            parentId: z.number().nullable().describe("Parent organization ID"),
            name: z.string().describe("Organization name"),
            orgType: z.enum(OrgType).describe("Organization type"),
            defaultLocationId: z
              .number()
              .nullable()
              .describe("Default location ID"),
            description: z
              .string()
              .nullable()
              .describe("Organization description"),
            isActive: z
              .boolean()
              .describe("Whether the organization is active"),
            logoUrl: z.string().nullable().describe("Organization logo URL"),
            website: z.string().nullable().describe("Organization website"),
            email: z.string().nullable().describe("Organization email"),
            phone: z.string().nullable().describe("Organization phone number"),
            twitter: z
              .string()
              .nullable()
              .describe("Organization Twitter handle"),
            facebook: z
              .string()
              .nullable()
              .describe("Organization Facebook page"),
            instagram: z
              .string()
              .nullable()
              .describe("Organization Instagram handle"),
            lastAnnualReview: z
              .string()
              .nullable()
              .describe("Last annual review date"),
            meta: z
              .record(z.string(), z.unknown())
              .nullable()
              .describe("Organization metadata"),
            created: z.string().describe("Organization creation date"),
            updated: z.string().describe("Organization last updated date"),
            aoCount: z
              .number()
              .nullable()
              .describe("Number of AOs under this organization"),
          })
          .nullable()
          .describe("The created or updated organization"),
      }),
    )
    .handler(async ({ context: ctx, input: request }) => {
      const input = validateReviewInput(request);
      const orgIdToCheck = input.id ?? input.parentId;
      if (!orgIdToCheck) {
        throw new ORPCError("BAD_REQUEST", {
          message: "Parent ID or ID is required",
        });
      }
      // The vault sync treats only a literal true as enabled, so a string or
      // number here would turn the vault off while looking like a yes. Null,
      // like a missing key, means off.
      if (
        input.meta &&
        Object.hasOwn(input.meta, "password_vault_enabled") &&
        input.meta.password_vault_enabled !== null &&
        typeof input.meta.password_vault_enabled !== "boolean"
      ) {
        throw new ORPCError("BAD_REQUEST", {
          message: "meta.password_vault_enabled must be true, false or null",
        });
      }

      // Verify a create's parent exists before authorization: checkHasRoleOnOrg
      // returns the same UNAUTHORIZED for a nonexistent org as for an existing
      // but forbidden one, so without this check "Parent org not found" is
      // unreachable.
      if (!input.id && input.parentId != null) {
        const [existingParentOrg] = await ctx.db
          .select({ id: schema.orgs.id })
          .from(schema.orgs)
          .where(eq(schema.orgs.id, input.parentId));
        if (!existingParentOrg) {
          throw new ORPCError("NOT_FOUND", { message: "Parent org not found" });
        }
      }

      const roleCheckResult = await checkHasRoleOnOrg({
        orgId: orgIdToCheck,
        session: ctx.session,
        db: ctx.db,
        roleName: "editor",
      });
      if (!roleCheckResult.success) {
        throw new ORPCError("UNAUTHORIZED", {
          message: "You are not authorized to update this org",
        });
      }

      // CASE 1: Create new org
      if (!input.id) {
        if (input.parentId != null) {
          await assertValidParentType(ctx.db, input.parentId, input.orgType);
        }

        const insertMeta =
          input.orgType === "region" && input.meta != null
            ? Object.fromEntries(
                Object.entries(input.meta).filter(
                  ([key]) => key !== "firstEventNotificationSent",
                ),
              )
            : input.meta;

        const [result] = await ctx.db
          .insert(schema.orgs)
          .values({
            ...input,
            meta: insertMeta as Record<string, string> | null | undefined,
          })
          .returning();

        // Notify webhooks about the org creation
        if (result) {
          notifyMapDataChange({ type: "org.created", orgId: result.id });
        }

        return { org: result ?? null };
      }

      // CASE 2: Update existing org
      const [existingOrg] = await ctx.db
        .select()
        .from(schema.orgs)
        .where(eq(schema.orgs.id, input.id));

      if (!existingOrg) {
        throw new ORPCError("NOT_FOUND", {
          message: "Org not found",
        });
      }

      if (existingOrg.orgType !== input.orgType) {
        throw new ORPCError("BAD_REQUEST", {
          message: `org to edit is not a ${input.orgType}`,
        });
      }

      const isChangingParent =
        input.parentId !== undefined && input.parentId !== existingOrg.parentId;

      let destinationParentOrgId: number | null = null;

      if (isChangingParent) {
        if (input.parentId == null) {
          throw new ORPCError("BAD_REQUEST", {
            message: "Parent ID is required to move this org",
          });
        }

        destinationParentOrgId = input.parentId;

        // Same reasoning as the create path above: verify the destination
        // parent exists before authorization, since checkHasRoleOnOrg can't
        // distinguish a nonexistent org from an existing but forbidden one.
        const [destinationParentOrg] = await ctx.db
          .select({ id: schema.orgs.id })
          .from(schema.orgs)
          .where(eq(schema.orgs.id, destinationParentOrgId));
        if (!destinationParentOrg) {
          throw new ORPCError("NOT_FOUND", { message: "Parent org not found" });
        }

        const destinationRoleCheckResult = await checkHasRoleOnOrg({
          orgId: destinationParentOrgId,
          session: ctx.session,
          db: ctx.db,
          roleName: "editor",
        });

        if (!destinationRoleCheckResult.success) {
          throw new ORPCError("UNAUTHORIZED", {
            message:
              "You are not authorized to move this org to the destination parent organization",
          });
        }

        await assertValidParentType(
          ctx.db,
          destinationParentOrgId,
          input.orgType,
        );
      }

      // 2. Update the org with the new values

      const orgToCrupdate: typeof schema.orgs.$inferInsert = {
        ...input,
        meta: input.meta,
      };
      let orgUpdateSet: Record<string, unknown> = { ...orgToCrupdate };

      // This marker is server-owned. Merge incoming metadata against the
      // current row inside the upsert so a concurrent notification claim is
      // not lost to the earlier `existingOrg` read.
      if (input.orgType === "region" && input.meta !== undefined) {
        const inputMetaJson =
          input.meta === null ? null : JSON.stringify(input.meta);
        orgUpdateSet = {
          ...orgUpdateSet,
          // Never accept the notification marker from client-supplied metadata:
          // an old editor form must not restore a claim released after failed mail.
          meta: sql`(
            (CASE WHEN ${inputMetaJson}::jsonb IS NULL
              THEN '{}'::jsonb
              ELSE ${inputMetaJson}::jsonb END - 'firstEventNotificationSent')
            || (CASE WHEN ${schema.orgs.meta}->'firstEventNotificationSent' = 'true'::jsonb
              THEN '{"firstEventNotificationSent":true}'::jsonb ELSE '{}'::jsonb END)
          )`,
        };
      }

      const result = await ctx.db.transaction(async (tx) => {
        const [lockedOrg] = await tx
          .select()
          .from(schema.orgs)
          .where(eq(schema.orgs.id, input.id!))
          .for("update");

        if (!lockedOrg) {
          throw new ORPCError("NOT_FOUND", { message: "Org not found" });
        }

        const lockedRoleCheckResult = await checkHasRoleOnOrg({
          orgId: lockedOrg.id,
          session: ctx.session,
          db: tx,
          roleName: "editor",
        });
        if (!lockedRoleCheckResult.success) {
          throw new ORPCError("UNAUTHORIZED", {
            message: "You are not authorized to update this org",
          });
        }

        if (
          lockedOrg.parentId !== existingOrg.parentId ||
          lockedOrg.orgType !== existingOrg.orgType
        ) {
          throw new ORPCError("CONFLICT", {
            message:
              "Organization hierarchy changed while this update was being prepared. Reload and retry.",
          });
        }

        const deactivatingAo =
          lockedOrg.orgType === "ao" &&
          lockedOrg.isActive &&
          input.isActive === false;

        if (deactivatingAo) {
          const adminRoleCheck = await checkHasRoleOnOrg({
            orgId: lockedOrg.id,
            session: ctx.session,
            db: tx,
            roleName: "admin",
          });
          if (!adminRoleCheck.success) {
            throw new ORPCError("UNAUTHORIZED", {
              message: "You are not authorized to deactivate this AO",
            });
          }
        }

        const isChangingLockedParent =
          input.parentId !== undefined && input.parentId !== lockedOrg.parentId;

        if (
          isChangingLockedParent &&
          lockedOrg.orgType === "ao" &&
          destinationParentOrgId !== null &&
          lockedOrg.parentId !== null
        ) {
          const { copiedLocationIds } = await moveAOLocsToNewRegion(
            { ...ctx, db: tx as unknown as AppDb },
            {
              oldRegionId: lockedOrg.parentId,
              newRegionId: destinationParentOrgId,
              aoId: lockedOrg.id,
              alsoLockLocationIds:
                input.defaultLocationId != null
                  ? [input.defaultLocationId]
                  : [],
              // A different or cleared default is written by the upsert
              // below; only an omitted or echoed one follows the AO.
              keepDefaultLocation:
                input.defaultLocationId === undefined ||
                input.defaultLocationId === lockedOrg.defaultLocationId,
            },
          );
          // The move already pointed the AO's default location at its copy.
          // The Admin edit form sends the old default back with the new
          // parent, so swap it for the copy rather than undo the move.
          const copiedDefaultLocationId =
            input.defaultLocationId != null
              ? copiedLocationIds.get(input.defaultLocationId)
              : undefined;
          if (copiedDefaultLocationId !== undefined) {
            orgToCrupdate.defaultLocationId = copiedDefaultLocationId;
            orgUpdateSet = {
              ...orgUpdateSet,
              defaultLocationId: copiedDefaultLocationId,
            };
          }
        }

        // An echoed current default is the same choice after it is remapped
        // to its copy, including when that copy stays inactive. A different
        // id is a new selection and still has to be an active venue.
        const echoedStoredDefault =
          input.defaultLocationId != null &&
          input.defaultLocationId === lockedOrg.defaultLocationId;
        const nextDefaultLocationId = orgToCrupdate.defaultLocationId;
        if (
          typeof nextDefaultLocationId === "number" &&
          nextDefaultLocationId !== lockedOrg.defaultLocationId &&
          !echoedStoredDefault
        ) {
          await assertDefaultLocationIsActive({
            ctx: { ...ctx, db: tx as unknown as AppDb },
            locationId: nextDefaultLocationId,
          });
        }

        const [updatedOrg] = await tx
          .insert(schema.orgs)
          .values(orgToCrupdate)
          .onConflictDoUpdate({
            target: [schema.orgs.id],
            set: orgUpdateSet,
          })
          .returning();

        if (deactivatingAo) {
          const { softDeleteSeriesForOrg, softDeleteFutureInstancesForOrg } =
            await import("../lib/cascade-service");

          await softDeleteSeriesForOrg(tx as unknown as AppDb, existingOrg.id);
          await softDeleteFutureInstancesForOrg(
            tx as unknown as AppDb,
            existingOrg.id,
          );
        }

        return updatedOrg;
      });

      // Notify webhooks about the org update
      if (result) {
        notifyMapDataChange({ type: "org.updated", orgId: result.id });
      }

      if (
        result &&
        isChangingParent &&
        input.orgType === "ao" &&
        destinationParentOrgId !== null
      ) {
        void import("../lib/first-event-service")
          .then(({ maybeNotifyRegionInABox }) =>
            maybeNotifyRegionInABox(ctx.db, destinationParentOrgId),
          )
          .catch((error: unknown) => {
            logError(
              "api.org.region_in_a_box_notify_failed",
              { orgId: result.id, destinationParentOrgId },
              error,
            );
          });
      }

      return { org: result ?? null };
    }),
  saveRegionDetails: permissionProcedure(
    Permission.EntitiesManage,
    Permission.SecurityManage,
  )
    .meta({ actsForUser: true })
    .input(regionDetailsInputSchema)
    .route({
      method: "PATCH",
      path: "/region/{id}",
      tags: ["org"],
      summary: "Save region details and admins",
      description:
        "Update a region's details and, with `admins`, who holds the admin role on it, in one transaction: either everything is saved or nothing is. " +
        "Fields left out keep their stored value. An org that isn't a region, or a new admin whose account doesn't exist or isn't active, returns BAD_REQUEST. " +
        "The list may end up with no admin. Requires a person: accepts calls made on behalf of a user by an API key that may act for users, and refuses a key acting as itself.",
    })
    .output(
      z.object({
        org: z
          .object({
            id: z.number().describe("Organization ID"),
            name: z.string().describe("Region name"),
            description: z.string().nullable().describe("Region description"),
            website: z.string().nullable().describe("Region website"),
            email: z.string().nullable().describe("Region email"),
            twitter: z.string().nullable().describe("Region Twitter"),
            facebook: z.string().nullable().describe("Region Facebook"),
            instagram: z.string().nullable().describe("Region Instagram"),
            logoUrl: z.string().nullable().describe("Region logo URL"),
            meta: z
              .record(z.string(), z.unknown())
              .nullable()
              .describe("Region metadata"),
          })
          .describe("The region as saved"),
        adminUserIds: z
          .array(z.number())
          .describe("Every user with the admin role on the region itself"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const saved = await saveRegionDetails(ctx, input);
      notifyMapDataChange({ type: "org.updated", orgId: saved.org.id });
      return saved;
    }),
  claimFirstAdmin: protectedProcedure
    .meta({ actsForUser: true })
    .input(z.object({ id: regionIdSchema }))
    .route({
      method: "POST",
      path: "/region/{id}/first-admin",
      tags: ["org"],
      summary: "Become a region's first admin",
      description:
        "Give the acting user the admin role on a region that has no admin of its own. The user needs no role, but must have a linked Slack account in a workspace connected to the region. " +
        "Admins of an org above the region don't count as its own. If someone else is already its admin, returns CONFLICT and changes nothing; if the acting user already is, succeeds and changes nothing. " +
        "Accepts only calls made on behalf of a user by an API key that may act for users.",
    })
    .output(
      z.object({
        adminUserIds: z
          .array(z.number())
          .describe("Every user with the admin role on the region itself"),
      }),
    )
    .handler(({ context: ctx, input }) => claimFirstAdmin(ctx, input.id)),
  mine: protectedProcedure
    .route({
      method: "GET",
      path: "/mine",
      tags: ["org"],
      summary: "Get my organizations",
      description: "Get all organizations where the current user has roles",
    })
    .output(
      z.object({
        orgs: z
          .array(
            z.object({
              id: z.number().describe("Organization ID"),
              name: z.string().describe("Organization name"),
              orgType: z.enum(OrgType).describe("Organization type"),
              parentId: z
                .number()
                .nullable()
                .describe("Parent organization ID"),
              roles: z
                .array(z.string())
                .describe("Roles the user has on this organization"),
            }),
          )
          .describe("List of user's organizations"),
      }),
    )
    .handler(async ({ context: ctx }) => {
      if (!ctx.session?.id) {
        throw new ORPCError("UNAUTHORIZED", {
          message: "You are not authorized to get your orgs",
        });
      }

      const sessionRoles = await getSessionRoles(ctx);
      if (sessionRoles.length === 0) return { orgs: [] };

      const orgs = await ctx.db
        .select({
          id: schema.orgs.id,
          name: schema.orgs.name,
          orgType: schema.orgs.orgType,
          parentId: schema.orgs.parentId,
        })
        .from(schema.orgs)
        .where(
          inArray(
            schema.orgs.id,
            sessionRoles.map((role) => role.orgId),
          ),
        );

      return {
        orgs: orgs.map((org) => ({
          ...org,
          roles: sessionRoles
            .filter((role) => role.orgId === org.id)
            .map((role) => role.roleName),
        })),
      };
    }),
  delete: adminProcedure
    .input(
      z.object({
        id: z.coerce.number().describe("The ID of the organization to delete"),
        orgType: z
          .enum(OrgType)
          .optional()
          .describe("The type of the organization to delete"),
      }),
    )
    .route({
      method: "DELETE",
      path: "/delete/{id}",
      tags: ["org"],
      summary: "Delete organization",
      description:
        "Soft delete an organization by marking it as inactive. This will also soft delete all associated event series and instances if the org is an AO.",
    })
    .output(
      z.object({
        orgId: z.number().describe("The ID of the deleted organization"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const roleCheckResult = await checkHasRoleOnOrg({
        orgId: input.id,
        session: ctx.session,
        db: ctx.db,
        roleName: "admin",
      });
      if (!roleCheckResult.success) {
        throw new ORPCError("UNAUTHORIZED", {
          message: "You are not authorized to delete this org",
        });
      }

      // Get the org first to validate it exists and matches the provided type
      const [org] = await ctx.db
        .select({
          orgType: schema.orgs.orgType,
          isActive: schema.orgs.isActive,
        })
        .from(schema.orgs)
        .where(eq(schema.orgs.id, input.id));

      if (!org) {
        throw new ORPCError("NOT_FOUND", {
          message: "Organization not found",
        });
      }

      if (input.orgType && org.orgType !== input.orgType) {
        throw new ORPCError("CONFLICT", {
          message: `Organization type mismatch: expected ${input.orgType}, got ${org.orgType}`,
        });
      }

      if (!org.isActive) {
        throw new ORPCError("CONFLICT", {
          message: "Organization is already inactive",
        });
      }

      // Perform the soft delete with .returning() to confirm success
      const [deletedOrg] = await ctx.db
        .update(schema.orgs)
        .set({ isActive: false })
        .where(eq(schema.orgs.id, input.id))
        .returning();

      if (!deletedOrg) {
        throw new ORPCError("NOT_FOUND", {
          message: "Organization not found",
        });
      }

      // If this is an AO, cascade soft-delete to series and event instances
      if (org.orgType === "ao") {
        const { softDeleteSeriesForOrg, softDeleteFutureInstancesForOrg } =
          await import("../lib/cascade-service");

        await softDeleteSeriesForOrg(ctx.db, input.id);
        await softDeleteFutureInstancesForOrg(ctx.db, input.id);
      }

      // Notify webhooks about the org deletion
      notifyMapDataChange({ type: "org.deleted", orgId: input.id });

      return { orgId: input.id };
    }),
};
