import { ORPCError } from "@orpc/server";
import { z } from "zod";

import {
  aliasedTable,
  and,
  asc,
  countDistinct,
  desc,
  eq,
  exists,
  ilike,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  schema,
  sql,
} from "@acme/db";
import type { SQL } from "@acme/db";
import { OrgType } from "@acme/shared/app/enums";

import {
  ancestorOrgsAreActive,
  orgAndAncestorsAreActive,
} from "../../org-activity";
import { logIfOrgTreeExceedsMaxDepth } from "../../org-tree";
import type { Context } from "../../shared";
import { publicReadProcedure } from "../../shared";

/** Roles the directory lists: who to contact, not access grants. */
const LEADERSHIP_ROLE_NAMES = ["admin", "editor"] as const;

interface OrgRow {
  id: number;
  name: string | null;
  parentId: number | null;
  orgType: OrgType;
  isActive: boolean;
}

interface PositionRow {
  positionId: number;
  title: string;
  userId: number;
  f3Name: string | null;
  avatarUrl: string | null;
}

interface RoleRow {
  roleId: number;
  title: string;
  userId: number;
  f3Name: string | null;
  avatarUrl: string | null;
}

/** Most regions one `leadershipAos` request may name. */
const MAX_LEADERSHIP_REGIONS = 1000;

const leadershipOutput = z.object({
  orgs: z.array(
    z.object({
      id: z.number().describe("Organization ID"),
      name: z.string().nullable().describe("Organization name"),
      orgType: z.enum(OrgType).describe("Organization type"),
      parentId: z.number().nullable().describe("Parent organization ID"),
    }),
  ),
  positions: z
    .array(
      z.object({
        id: z.number().describe("Position ID"),
        name: z.string().describe("Position name"),
        orgType: z
          .enum(OrgType)
          .nullable()
          .describe("Org level the position belongs to; null for any level"),
        orgId: z
          .number()
          .nullable()
          .describe(
            "Org that owns this position; null when every org at its level can hold it",
          ),
      }),
    )
    .describe(
      "Active positions the listed orgs can hold, filled or not (unfilled ones are open positions)",
    ),
  leaders: z.array(
    z.object({
      orgId: z.number().describe("Organization ID"),
      kind: z
        .enum(["position", "role"])
        .describe("Whether this is a leadership position or a role"),
      id: z.number().describe("Position or role ID"),
      title: z.string().describe("Position or role title"),
      userId: z.number().describe("User ID"),
      f3Name: z.string().nullable().describe("User F3 name"),
      avatarUrl: z.string().nullable().describe("User avatar URL"),
      homeRegionName: z
        .string()
        .nullable()
        .describe("Name of the user's home region, when active"),
    }),
  ),
});

const leadershipOrgColumns = {
  id: schema.orgs.id,
  name: schema.orgs.name,
  orgType: schema.orgs.orgType,
  parentId: schema.orgs.parentId,
};

const leadershipPositionColumns = {
  id: schema.positions.id,
  name: schema.positions.name,
  orgType: schema.positions.orgType,
  orgId: schema.positions.orgId,
};

/**
 * Every active user holding an active position, or an admin/editor role, at an
 * active org (with active ancestors) that `orgCondition` picks, with their
 * home region's name when that region is active.
 */
async function leadersAt(db: Context["db"], orgCondition: SQL | undefined) {
  const orgFilter = and(
    eq(schema.orgs.isActive, true),
    orgCondition,
    ancestorOrgsAreActive(schema.orgs.id),
  );

  const positionRows = await db
    .select({
      orgId: schema.positionsXOrgsXUsers.orgId,
      id: schema.positions.id,
      title: schema.positions.name,
      userId: schema.users.id,
      f3Name: schema.users.f3Name,
      avatarUrl: schema.users.avatarUrl,
      homeRegionId: schema.users.homeRegionId,
    })
    .from(schema.positionsXOrgsXUsers)
    .innerJoin(
      schema.orgs,
      and(eq(schema.orgs.id, schema.positionsXOrgsXUsers.orgId), orgFilter),
    )
    .innerJoin(
      schema.positions,
      and(
        eq(schema.positions.id, schema.positionsXOrgsXUsers.positionId),
        eq(schema.positions.isActive, true),
      ),
    )
    .innerJoin(
      schema.users,
      and(
        eq(schema.users.id, schema.positionsXOrgsXUsers.userId),
        eq(schema.users.status, "active"),
      ),
    );

  const roleRows = await db
    .select({
      orgId: schema.rolesXUsersXOrg.orgId,
      id: schema.roles.id,
      title: schema.roles.name,
      userId: schema.users.id,
      f3Name: schema.users.f3Name,
      avatarUrl: schema.users.avatarUrl,
      homeRegionId: schema.users.homeRegionId,
    })
    .from(schema.rolesXUsersXOrg)
    .innerJoin(
      schema.orgs,
      and(eq(schema.orgs.id, schema.rolesXUsersXOrg.orgId), orgFilter),
    )
    .innerJoin(
      schema.roles,
      and(
        eq(schema.roles.id, schema.rolesXUsersXOrg.roleId),
        // Only the contact roles the directory shows; other roles are
        // access grants and stay out of this bulk listing.
        inArray(schema.roles.name, LEADERSHIP_ROLE_NAMES),
      ),
    )
    .innerJoin(
      schema.users,
      and(
        eq(schema.users.id, schema.rolesXUsersXOrg.userId),
        eq(schema.users.status, "active"),
      ),
    );

  const homeRegionIds = [
    ...new Set(
      [...positionRows, ...roleRows].flatMap((row) =>
        row.homeRegionId == null ? [] : [row.homeRegionId],
      ),
    ),
  ];
  const homeRegions = homeRegionIds.length
    ? await db
        .select({ id: schema.orgs.id, name: schema.orgs.name })
        .from(schema.orgs)
        .where(
          and(
            inArray(schema.orgs.id, homeRegionIds),
            eq(schema.orgs.isActive, true),
            ancestorOrgsAreActive(schema.orgs.id),
          ),
        )
    : [];
  const regionName = new Map(homeRegions.map((r) => [r.id, r.name]));
  const withRegion = <T extends { homeRegionId: number | null }>({
    homeRegionId,
    ...row
  }: T) => ({
    ...row,
    homeRegionName:
      homeRegionId == null ? null : (regionName.get(homeRegionId) ?? null),
  });

  return [
    ...positionRows.map((row) => ({
      ...withRegion(row),
      kind: "position" as const,
    })),
    ...roleRows.map((row) => ({ ...withRegion(row), kind: "role" as const })),
  ];
}

export const orgChartRouter = {
  all: publicReadProcedure
    .route({
      method: "GET",
      path: "/",
      tags: ["Org Chart"],
      summary: "List org chart orgs",
      description:
        "Return active orgs and their hierarchy for the org chart, along with active location summaries.",
    })
    .output(
      z.object({
        orgs: z.array(
          z
            .object({
              orgId: z.number().describe("Organization ID"),
              name: z.string().nullable().describe("Organization name"),
              orgType: z.enum(OrgType).describe("Organization type"),
              hierarchy: z
                .array(
                  z.tuple([
                    z.number().describe("Ancestor org ID"),
                    z.string().nullable().describe("Ancestor org name"),
                    z.enum(OrgType).describe("Ancestor org type"),
                  ]),
                )
                .describe(
                  "Parent chain from immediate parent to root (each entry is [id, name, orgType])",
                ),
              activeLocations: z
                .array(
                  z.object({
                    locationId: z.number().describe("Location ID"),
                    latitude: z.number().describe("Location latitude"),
                    longitude: z.number().describe("Location longitude"),
                    eventCount: z
                      .number()
                      .describe("Number of active events at this location"),
                    aoCount: z
                      .number()
                      .describe("Number of distinct AOs at this location"),
                  }),
                )
                .describe("Active locations with event/AO counts"),
            })
            .nullable(),
        ),
      }),
    )
    .handler(async ({ context: ctx }) => {
      void logIfOrgTreeExceedsMaxDepth(ctx.db);
      const orgsPromise = ctx.db
        .select({
          id: schema.orgs.id,
          name: schema.orgs.name,
          parentId: schema.orgs.parentId,
          orgType: schema.orgs.orgType,
          isActive: schema.orgs.isActive,
        })
        .from(schema.orgs)
        .where(eq(schema.orgs.isActive, true));

      const aoCountsPromise = ctx.db
        .select({
          locationId: schema.events.locationId,
          aoCount: countDistinct(schema.events.orgId),
        })
        .from(schema.events)
        .innerJoin(
          schema.orgs,
          and(
            eq(schema.orgs.id, schema.events.orgId),
            eq(schema.orgs.orgType, "ao"),
            eq(schema.orgs.isActive, true),
          ),
        )
        .where(
          and(
            eq(schema.events.isActive, true),
            eq(schema.events.isPrivate, false),
            orgAndAncestorsAreActive(schema.events.orgId),
          ),
        )
        .groupBy(schema.events.locationId);

      const locationSummariesPromise = ctx.db
        .select({
          locationId: schema.locations.id,
          orgId: schema.locations.orgId,
          latitude: schema.locations.latitude,
          longitude: schema.locations.longitude,
          eventCount: countDistinct(schema.events.id),
        })
        .from(schema.locations)
        .innerJoin(
          schema.events,
          and(
            eq(schema.events.locationId, schema.locations.id),
            eq(schema.events.isActive, true),
            eq(schema.events.isPrivate, false),
            orgAndAncestorsAreActive(schema.events.orgId),
          ),
        )
        .innerJoin(
          schema.orgs,
          and(
            eq(schema.orgs.id, schema.events.orgId),
            eq(schema.orgs.orgType, "ao"),
            eq(schema.orgs.isActive, true),
          ),
        )
        .where(
          and(
            isNotNull(schema.locations.latitude),
            isNotNull(schema.locations.longitude),
            eq(schema.locations.isActive, true),
          ),
        )
        .groupBy(
          schema.locations.id,
          schema.locations.orgId,
          schema.locations.latitude,
          schema.locations.longitude,
        );

      const [orgsForChart, aoCountsByLocation, locationSummaries] =
        await Promise.all([
          orgsPromise,
          aoCountsPromise,
          locationSummariesPromise,
        ]);

      if (!orgsForChart.length) {
        return { orgs: [] };
      }

      const orgMap = new Map<number, OrgRow>(
        orgsForChart.map((org) => [org.id, org]),
      );

      const ancestorCache = new Map<
        number,
        [number, string | null, OrgType][] | null
      >();

      const buildParentChain = (
        orgId: number,
      ): [number, string | null, OrgType][] | null => {
        const cached = ancestorCache.get(orgId);
        if (cached !== undefined) {
          return cached;
        }

        const chain: [number, string | null, OrgType][] = [];
        const visited = new Set<number>();
        let current = orgMap.get(orgId)?.parentId ?? null;

        while (current !== null) {
          if (visited.has(current)) {
            ancestorCache.set(orgId, null);
            return null;
          }
          visited.add(current);
          const parent = orgMap.get(current);
          if (!parent) {
            ancestorCache.set(orgId, null);
            return null;
          }
          chain.push([parent.id, parent.name, parent.orgType]);
          current = parent.parentId ?? null;
        }

        ancestorCache.set(orgId, chain);
        return chain;
      };

      const aoCountMap = new Map(
        aoCountsByLocation.map((row) => [row.locationId, Number(row.aoCount)]),
      );

      const activeLocationsByOrg = new Map<
        number,
        {
          locationId: number;
          latitude: number;
          longitude: number;
          eventCount: number;
          aoCount: number;
        }[]
      >();

      for (const summary of locationSummaries) {
        if (summary.latitude === null || summary.longitude === null) {
          continue;
        }

        const eventCount = Number(summary.eventCount);
        const aoCount = aoCountMap.get(summary.locationId) ?? 0;

        const existing = activeLocationsByOrg.get(summary.orgId) ?? [];
        existing.push({
          locationId: summary.locationId,
          latitude: summary.latitude,
          longitude: summary.longitude,
          eventCount,
          aoCount,
        });
        activeLocationsByOrg.set(summary.orgId, existing);
      }

      const orgSummaries = orgsForChart
        .map((org) => {
          const hierarchy = buildParentChain(org.id);
          if (!hierarchy) {
            return null;
          }

          return {
            orgId: org.id,
            name: org.name,
            orgType: org.orgType,
            hierarchy,
            activeLocations: activeLocationsByOrg.get(org.id) ?? [],
          };
        })
        .filter((org) => org && org.activeLocations.length > 0);

      return { orgs: orgSummaries };
    }),

  byId: publicReadProcedure
    .input(
      z.object({
        orgId: z.coerce
          .number()
          .int()
          .min(1)
          .max(2_147_483_647)
          .describe("The unique identifier of the organization"),
      }),
    )
    .route({
      method: "GET",
      path: "/{orgId}",
      tags: ["Org Chart"],
      summary: "Get org chart org",
      description:
        "Return org chart details and leadership positions for the specified organization.",
    })
    .output(
      z.object({
        id: z.number().describe("Organization ID"),
        name: z.string().nullable().describe("Organization name"),
        orgType: z.enum(OrgType).describe("Organization type"),
        parentId: z
          .number()
          .nullable()
          .describe(
            "ID of the parent organization (for an AO, its region); null for the top of the tree",
          ),
        email: z.string().nullable().describe("Organization email"),
        phone: z.string().nullable().describe("Organization phone number"),
        website: z.string().nullable().describe("Organization website"),
        twitter: z.string().nullable().describe("Organization Twitter handle"),
        facebook: z.string().nullable().describe("Organization Facebook page"),
        instagram: z
          .string()
          .nullable()
          .describe("Organization Instagram handle"),
        positions: z
          .array(
            z.object({
              positionId: z.number().describe("Position ID"),
              title: z.string().describe("Position title"),
              userId: z.number().describe("User ID"),
              f3Name: z.string().nullable().describe("User F3 name"),
              avatarUrl: z.string().nullable().describe("User avatar URL"),
            }),
          )
          .describe("Leadership positions for this organization"),
        roles: z
          .array(
            z.object({
              roleId: z.number().describe("Role ID"),
              title: z.string().describe("Role title"),
              userId: z.number().describe("User ID"),
              f3Name: z.string().nullable().describe("User F3 name"),
              avatarUrl: z.string().nullable().describe("User avatar URL"),
            }),
          )
          .describe("Leadership roles for this organization"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      void logIfOrgTreeExceedsMaxDepth(ctx.db);
      const [org] = await ctx.db
        .select({
          id: schema.orgs.id,
          name: schema.orgs.name,
          orgType: schema.orgs.orgType,
          parentId: schema.orgs.parentId,
          email: schema.orgs.email,
          phone: schema.orgs.phone,
          website: schema.orgs.website,
          twitter: schema.orgs.twitter,
          facebook: schema.orgs.facebook,
          instagram: schema.orgs.instagram,
        })
        .from(schema.orgs)
        // The chart lists only active orgs, so a retired one is not found.
        .where(
          and(
            eq(schema.orgs.id, input.orgId),
            orgAndAncestorsAreActive(schema.orgs.id),
          ),
        );

      if (!org) {
        throw new ORPCError("NOT_FOUND", {
          message: "Organization not found",
        });
      }

      const orgPositions: PositionRow[] = await ctx.db
        .select({
          positionId: schema.positions.id,
          title: schema.positions.name,
          userId: schema.users.id,
          f3Name: schema.users.f3Name,
          avatarUrl: schema.users.avatarUrl,
        })
        .from(schema.positionsXOrgsXUsers)
        .innerJoin(
          schema.positions,
          and(
            eq(schema.positions.id, schema.positionsXOrgsXUsers.positionId),
            eq(schema.positions.isActive, true),
          ),
        )
        .innerJoin(
          schema.users,
          and(
            eq(schema.users.id, schema.positionsXOrgsXUsers.userId),
            eq(schema.users.status, "active"),
          ),
        )
        .where(eq(schema.positionsXOrgsXUsers.orgId, input.orgId))
        .orderBy(asc(schema.positions.name), asc(schema.users.f3Name));

      // Get roles for this org, similar to positions
      const orgRoles: RoleRow[] = await ctx.db
        .select({
          roleId: schema.roles.id,
          title: schema.roles.name,
          userId: schema.users.id,
          f3Name: schema.users.f3Name,
          avatarUrl: schema.users.avatarUrl,
        })
        .from(schema.rolesXUsersXOrg)
        // Only the contact roles: other grants (password access, plain user)
        // are access rights, not directory contacts.
        .innerJoin(
          schema.roles,
          and(
            eq(schema.roles.id, schema.rolesXUsersXOrg.roleId),
            inArray(schema.roles.name, LEADERSHIP_ROLE_NAMES),
          ),
        )
        .innerJoin(
          schema.users,
          and(
            eq(schema.users.id, schema.rolesXUsersXOrg.userId),
            eq(schema.users.status, "active"),
          ),
        )
        .where(eq(schema.rolesXUsersXOrg.orgId, input.orgId))
        .orderBy(asc(schema.roles.name), asc(schema.users.f3Name));

      return {
        id: org.id,
        name: org.name,
        orgType: org.orgType,
        parentId: org.parentId,
        email: org.email,
        phone: org.phone,
        website: org.website,
        twitter: org.twitter,
        facebook: org.facebook,
        instagram: org.instagram,
        positions: orgPositions.map((position) => ({
          positionId: position.positionId,
          title: position.title,
          userId: position.userId,
          f3Name: position.f3Name,
          avatarUrl: position.avatarUrl,
        })),
        roles: orgRoles.map((role) => ({
          roleId: role.roleId,
          title: role.title,
          userId: role.userId,
          f3Name: role.f3Name,
          avatarUrl: role.avatarUrl,
        })),
      };
    }),

  leadership: publicReadProcedure
    .route({
      method: "GET",
      path: "/leadership",
      tags: ["Org Chart"],
      summary: "List org chart leadership",
      description:
        "Return every active non-AO org whose ancestors are all active (Nation included), every active position those orgs can hold (none at AO level), and every position holder and admin/editor role holder at those orgs, in one response, for the directory's Table view. Unlike the org chart, orgs are listed whether or not they have active locations. AOs come from /org-chart/leadership/aos, per region.",
    })
    .output(leadershipOutput)
    .handler(async ({ context: ctx }) => {
      void logIfOrgTreeExceedsMaxDepth(ctx.db);
      const notAo = ne(schema.orgs.orgType, "ao");
      const orgs = await ctx.db
        .select(leadershipOrgColumns)
        .from(schema.orgs)
        .where(and(notAo, orgAndAncestorsAreActive(schema.orgs.id)));
      const orgIds = new Set(orgs.map((o) => o.id));

      // Every position these orgs can hold, filled or not, for the Position
      // filter and open-position rows. AO-level positions come with the AOs;
      // an org-owned position is dropped with its org.
      const positions = (
        await ctx.db
          .select(leadershipPositionColumns)
          .from(schema.positions)
          .where(
            and(
              eq(schema.positions.isActive, true),
              or(
                isNull(schema.positions.orgType),
                ne(schema.positions.orgType, "ao"),
              ),
            ),
          )
      ).filter((p) => p.orgId == null || orgIds.has(p.orgId));

      return {
        orgs,
        positions,
        leaders: await leadersAt(ctx.db, notAo),
      };
    }),

  leadershipAos: publicReadProcedure
    .input(
      z.object({
        // One id or several. The bounds sit on the array itself (not after a
        // pipe) so the OpenAPI spec shows them.
        regionIds: z
          .preprocess(
            (v: unknown): unknown[] => (Array.isArray(v) ? v : [v]),
            z
              .array(z.coerce.number().int().min(1).max(2_147_483_647))
              .min(1)
              .max(MAX_LEADERSHIP_REGIONS),
          )
          .describe(
            `Regions whose AOs to list (1 to ${MAX_LEADERSHIP_REGIONS})`,
          ),
      }),
    )
    .route({
      method: "GET",
      path: "/leadership/aos",
      tags: ["Org Chart"],
      summary: "List AO leadership for regions",
      description:
        "Return the active AOs of the given active regions, the AO-level positions they can hold (shared ones, and those owned by the regions or AOs) and the no-level positions those AOs own, and every position holder and admin/editor role holder at those AOs, for the directory's Table view once regions are picked.",
    })
    .output(leadershipOutput)
    .handler(async ({ context: ctx, input }) => {
      void logIfOrgTreeExceedsMaxDepth(ctx.db);
      const inRegions = and(
        eq(schema.orgs.orgType, "ao"),
        inArray(schema.orgs.parentId, input.regionIds),
      );
      const orgs = await ctx.db
        .select(leadershipOrgColumns)
        .from(schema.orgs)
        .where(and(inRegions, orgAndAncestorsAreActive(schema.orgs.id)));
      if (orgs.length === 0) return { orgs, positions: [], leaders: [] };
      // Owners come from the active AOs and their regions (active, since an
      // AO is only listed when all its ancestors are), never from the raw
      // input: an inactive region's positions must not leak.
      const owners = new Set(
        orgs.flatMap((o) => (o.parentId == null ? [o.id] : [o.id, o.parentId])),
      );

      const aoIds = new Set(orgs.map((o) => o.id));

      // AO-level positions (shared, or owned by these AOs or their regions),
      // and any-level ones owned by these AOs: /leadership drops those, as
      // their owner isn't one of its orgs.
      const positions = (
        await ctx.db
          .select(leadershipPositionColumns)
          .from(schema.positions)
          .where(
            and(
              eq(schema.positions.isActive, true),
              or(
                eq(schema.positions.orgType, "ao"),
                isNull(schema.positions.orgType),
              ),
            ),
          )
      ).filter((p) =>
        p.orgType == null
          ? p.orgId != null && aoIds.has(p.orgId)
          : p.orgId == null || owners.has(p.orgId),
      );

      return {
        orgs,
        positions,
        leaders: await leadersAt(ctx.db, inRegions),
      };
    }),

  byLocation: publicReadProcedure
    .input(
      z.object({
        locationId: z.coerce
          .number()
          .describe("The location ID to look up AOs for"),
      }),
    )
    .route({
      method: "GET",
      path: "/location/{locationId}",
      tags: ["Org Chart"],
      summary: "Get AOs at a location",
      description:
        "Return all AOs with active events at the given location, along with their leadership positions.",
    })
    .output(
      z.object({
        locationId: z.number(),
        locationName: z.string().nullable(),
        latitude: z.number().nullable(),
        longitude: z.number().nullable(),
        aos: z.array(
          z.object({
            id: z.number().describe("AO org ID"),
            name: z.string().nullable(),
            email: z.string().nullable(),
            website: z.string().nullable(),
            twitter: z.string().nullable(),
            facebook: z.string().nullable(),
            instagram: z.string().nullable(),
            logoUrl: z.string().nullable(),
            eventCount: z.number().describe("Active events at this location"),
            positions: z.array(
              z.object({
                positionId: z.number(),
                title: z.string(),
                userId: z.number(),
                f3Name: z.string().nullable(),
                avatarUrl: z.string().nullable(),
              }),
            ),
          }),
        ),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      void logIfOrgTreeExceedsMaxDepth(ctx.db);
      const [location] = await ctx.db
        .select({
          id: schema.locations.id,
          name: schema.locations.name,
          latitude: schema.locations.latitude,
          longitude: schema.locations.longitude,
        })
        .from(schema.locations)
        .where(
          and(
            eq(schema.locations.id, input.locationId),
            eq(schema.locations.isActive, true),
            orgAndAncestorsAreActive(schema.locations.orgId),
            // A location is public only while it hosts a public workout, so a
            // venue whose workouts are all private or retired stays hidden.
            exists(
              ctx.db
                .select({ one: sql`1` })
                .from(schema.events)
                .where(
                  and(
                    eq(schema.events.locationId, schema.locations.id),
                    eq(schema.events.isActive, true),
                    eq(schema.events.isPrivate, false),
                    orgAndAncestorsAreActive(schema.events.orgId),
                  ),
                ),
            ),
          ),
        );

      if (!location) {
        throw new ORPCError("NOT_FOUND", { message: "Location not found" });
      }

      const aoOrg = aliasedTable(schema.orgs, "ao_org");
      const aoRows = await ctx.db
        .select({
          id: aoOrg.id,
          name: aoOrg.name,
          email: aoOrg.email,
          website: aoOrg.website,
          twitter: aoOrg.twitter,
          facebook: aoOrg.facebook,
          instagram: aoOrg.instagram,
          logoUrl: aoOrg.logoUrl,
          eventCount: countDistinct(schema.events.id),
        })
        .from(schema.events)
        .innerJoin(
          aoOrg,
          and(
            eq(aoOrg.id, schema.events.orgId),
            eq(aoOrg.orgType, "ao"),
            eq(aoOrg.isActive, true),
          ),
        )
        .where(
          and(
            eq(schema.events.locationId, input.locationId),
            eq(schema.events.isActive, true),
            eq(schema.events.isPrivate, false),
            orgAndAncestorsAreActive(schema.events.orgId),
          ),
        )
        .groupBy(
          aoOrg.id,
          aoOrg.name,
          aoOrg.email,
          aoOrg.website,
          aoOrg.twitter,
          aoOrg.facebook,
          aoOrg.instagram,
          aoOrg.logoUrl,
        )
        .orderBy(asc(aoOrg.name));

      if (aoRows.length === 0) {
        return {
          locationId: location.id,
          locationName: location.name,
          latitude: location.latitude,
          longitude: location.longitude,
          aos: [],
        };
      }

      const aoIds = aoRows.map((ao) => ao.id);
      const positionRows = await ctx.db
        .select({
          orgId: schema.positionsXOrgsXUsers.orgId,
          positionId: schema.positions.id,
          title: schema.positions.name,
          userId: schema.users.id,
          f3Name: schema.users.f3Name,
          avatarUrl: schema.users.avatarUrl,
        })
        .from(schema.positionsXOrgsXUsers)
        .innerJoin(
          schema.positions,
          and(
            eq(schema.positions.id, schema.positionsXOrgsXUsers.positionId),
            eq(schema.positions.isActive, true),
          ),
        )
        .innerJoin(
          schema.users,
          and(
            eq(schema.users.id, schema.positionsXOrgsXUsers.userId),
            eq(schema.users.status, "active"),
          ),
        )
        .where(inArray(schema.positionsXOrgsXUsers.orgId, aoIds))
        .orderBy(asc(schema.positions.name), asc(schema.users.f3Name));

      const positionsByOrgId = new Map<number, typeof positionRows>();
      for (const row of positionRows) {
        const list = positionsByOrgId.get(row.orgId) ?? [];
        list.push(row);
        positionsByOrgId.set(row.orgId, list);
      }

      return {
        locationId: location.id,
        locationName: location.name,
        latitude: location.latitude,
        longitude: location.longitude,
        aos: aoRows.map((ao) => ({
          id: ao.id,
          name: ao.name,
          email: ao.email,
          website: ao.website,
          twitter: ao.twitter,
          facebook: ao.facebook,
          instagram: ao.instagram,
          logoUrl: ao.logoUrl,
          eventCount: Number(ao.eventCount),
          positions: (positionsByOrgId.get(ao.id) ?? []).map((p) => ({
            positionId: p.positionId,
            title: p.title,
            userId: p.userId,
            f3Name: p.f3Name,
            avatarUrl: p.avatarUrl,
          })),
        })),
      };
    }),

  aos: publicReadProcedure
    .input(
      z.object({
        searchTerm: z
          .string()
          .min(2)
          .describe("AO name search term (minimum 2 characters)"),
      }),
    )
    .route({
      method: "GET",
      path: "/aos",
      tags: ["Org Chart"],
      summary: "Search AOs by name",
      description:
        "Return active AOs whose name matches the query, each with its region and busiest active location so the map can navigate to it.",
    })
    .output(
      z.object({
        aos: z.array(
          z.object({
            id: z.number().describe("AO org ID"),
            name: z.string().nullable().describe("AO name"),
            regionId: z.number().describe("Parent region org ID"),
            regionName: z.string().nullable().describe("Parent region name"),
            locationId: z.number().describe("Busiest active location ID"),
            latitude: z.number().describe("Location latitude"),
            longitude: z.number().describe("Location longitude"),
            eventCount: z
              .number()
              .describe("Active events for this AO at that location"),
          }),
        ),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      void logIfOrgTreeExceedsMaxDepth(ctx.db);
      const aoOrg = aliasedTable(schema.orgs, "ao_org");
      const regionOrg = aliasedTable(schema.orgs, "region_org");

      // Rank exact and prefix matches ahead of substring matches so an exact
      // name match isn't excluded by the 12-result cap in favor of unrelated
      // substring hits that sort earlier alphabetically.
      const matchRank = sql<number>`
        case
          when lower(${aoOrg.name}) = lower(${input.searchTerm}) then 0
          when ${aoOrg.name} ilike ${`${input.searchTerm}%`} then 1
          else 2
        end
      `;

      // One row per (AO, location); ordered so the busiest location leads each
      // AO, then reduced to that single location below.
      const rows = await ctx.db
        .select({
          id: aoOrg.id,
          name: aoOrg.name,
          regionId: regionOrg.id,
          regionName: regionOrg.name,
          locationId: schema.locations.id,
          latitude: schema.locations.latitude,
          longitude: schema.locations.longitude,
          eventCount: countDistinct(schema.events.id),
        })
        .from(schema.events)
        .innerJoin(
          aoOrg,
          and(
            eq(aoOrg.id, schema.events.orgId),
            eq(aoOrg.orgType, "ao"),
            eq(aoOrg.isActive, true),
          ),
        )
        .innerJoin(
          regionOrg,
          and(
            eq(regionOrg.id, aoOrg.parentId),
            eq(regionOrg.orgType, "region"),
            eq(regionOrg.isActive, true),
          ),
        )
        .innerJoin(
          schema.locations,
          and(
            eq(schema.locations.id, schema.events.locationId),
            eq(schema.locations.isActive, true),
            isNotNull(schema.locations.latitude),
            isNotNull(schema.locations.longitude),
          ),
        )
        .where(
          and(
            eq(schema.events.isActive, true),
            eq(schema.events.isPrivate, false),
            orgAndAncestorsAreActive(schema.events.orgId),
            orgAndAncestorsAreActive(schema.locations.orgId),
            ilike(aoOrg.name, `%${input.searchTerm}%`),
          ),
        )
        .groupBy(
          aoOrg.id,
          aoOrg.name,
          regionOrg.id,
          regionOrg.name,
          schema.locations.id,
          schema.locations.latitude,
          schema.locations.longitude,
        )
        .orderBy(
          asc(matchRank),
          asc(aoOrg.name),
          desc(countDistinct(schema.events.id)),
        )
        .limit(200);

      // Keep only the busiest location per AO (first row wins), cap results.
      interface AoSearchHit {
        id: number;
        name: string | null;
        regionId: number;
        regionName: string | null;
        locationId: number;
        latitude: number;
        longitude: number;
        eventCount: number;
      }
      const seen = new Set<number>();
      const aos: AoSearchHit[] = [];
      for (const row of rows) {
        if (seen.has(row.id)) continue;
        if (row.latitude === null || row.longitude === null) continue;
        seen.add(row.id);
        aos.push({
          id: row.id,
          name: row.name,
          regionId: row.regionId,
          regionName: row.regionName,
          locationId: row.locationId,
          latitude: row.latitude,
          longitude: row.longitude,
          eventCount: Number(row.eventCount),
        });
        if (aos.length >= 12) break;
      }

      return { aos };
    }),
};
