import { stripStravaMetadata } from "./user-metadata";
import type { Column, SQL } from "@acme/db";
import {
  aliasedTable,
  and,
  asc,
  count,
  eq,
  getTableColumns,
  ilike,
  inArray,
  isNull,
  ne,
  or,
  schema,
  sql,
} from "@acme/db";
import { UserRole, UserStatus } from "@acme/shared/app/enums";
import { arrayOrSingle, parseSorting } from "@acme/shared/app/functions";
import { normalizeEmail } from "@acme/shared/common/functions";
import { UserSelectSchema } from "@acme/validators";
import type { UserSelectType } from "@acme/validators";
import { z } from "zod";

import { checkHasRoleOnAnyOrg } from "../check-has-role-on-org";
import { getSortingColumns } from "../get-sorting-columns";
import type { Context } from "../shared";
import { withPagination } from "../with-pagination";
import { paginationFields, resolvePagination } from "./pagination";

interface HomeRegionSummary {
  homeRegionId: number;
  homeRegionName: string | null;
}

interface BuildUserSelectParams {
  includePii: boolean;
  includeEmail?: boolean;
  includeListFields?: boolean;
  homeRegionOrg?: typeof schema.orgs;
}

interface HomeRegionSummary {
  homeRegionId: number;
  homeRegionName: string | null;
}

/** User columns only returned to callers with PII access. */
const userPiiColumns = {
  email: schema.users.email,
  emailVerified: schema.users.emailVerified,
  phone: schema.users.phone,
  emergencyContact: schema.users.emergencyContact,
  emergencyPhone: schema.users.emergencyPhone,
  emergencyNotes: schema.users.emergencyNotes,
};

/** Strips PII columns from a full user row unless the caller may see them. */
export const shapeUserPii = <T extends Partial<UserSelectType>>(
  user: T,
  includePii: boolean,
): T | Omit<T, keyof typeof userPiiColumns> => {
  const publicUser = { ...user };
  if ("meta" in publicUser)
    publicUser.meta = stripStravaMetadata(publicUser.meta);
  if (includePii) return publicUser;
  for (const column of Object.keys(userPiiColumns)) {
    delete publicUser[column as keyof typeof userPiiColumns];
  }
  return publicUser;
};

/**
 * A timestamp column as Postgres prints it (e.g. `2026-01-02 03:04:05.678901`),
 * which is what the API has always returned for `users.created` and
 * `users.updated`. Those columns are in Drizzle's Date mode because Better
 * Auth writes Date objects to them; selecting the raw value keeps the response
 * strings unchanged, microseconds included.
 */
export const storedTimestampText = (column: Column) => sql<string>`${column}`;

/**
 * Every `users` column the API returns for a full row, with `created` and
 * `updated` as stored text (see storedTimestampText). `is_email_verified`
 * belongs to the sign-in provider and is not part of the API's user shape.
 */
export const apiUserColumns = () => {
  const { isEmailVerified: _isEmailVerified, ...columns } = getTableColumns(
    schema.users,
  );
  return {
    ...columns,
    created: storedTimestampText(schema.users.created),
    updated: storedTimestampText(schema.users.updated),
  };
};

/**
 * Writes caller-supplied `created` / `updated` strings the way they were
 * always written: Postgres parses the text, as it did when the columns were in
 * Drizzle's string mode.
 */
export const withTimestampWrites = <
  T extends { created?: string; updated?: string },
>({
  created,
  updated,
  ...row
}: T) => ({
  ...row,
  ...(created !== undefined && { created: sql`${created}::timestamp` }),
  ...(updated !== undefined && { updated: sql`${updated}::timestamp` }),
});

/** A full `users` row as the API returns it (see apiUserColumns). */
export type ApiUserRow = Omit<
  typeof schema.users.$inferSelect,
  "created" | "updated" | "isEmailVerified"
> & { created: string; updated: string };

// Shared function to build user select fields
const buildUserSelect = ({
  includePii,
  includeEmail = false,
  includeListFields = false,
  homeRegionOrg,
}: BuildUserSelectParams) => {
  const _columns = getTableColumns(schema.users);
  type Columns = typeof _columns;

  // Base select fields (non-PII)
  let select: Pick<Columns, "id" | "status"> & {
    created: SQL<string>;
    updated?: SQL<string>;
    roles: SQL<{ orgId: number; orgName: string; roleName: UserRole }[]>;
    homeRegion?: SQL<HomeRegionSummary | null>;
  } & Partial<Omit<Columns, "created" | "updated">> = {
    id: schema.users.id,
    f3Name: schema.users.f3Name,
    firstName: schema.users.firstName,
    lastName: schema.users.lastName,
    status: schema.users.status,
    roles: sql<
      { orgId: number; orgName: string; roleName: UserRole }[]
    >`COALESCE(
      json_agg(
        json_build_object(
          'orgId', ${schema.orgs.id}, 
          'orgName', ${schema.orgs.name}, 
          'roleName', ${schema.roles.name}
        )
      ) 
      FILTER (
        WHERE ${schema.orgs.id} IS NOT NULL
      ), 
      '[]'
    )`,
    created: storedTimestampText(schema.users.created),
    ...(includeListFields
      ? {
          ...(homeRegionOrg
            ? {
                homeRegion: sql<HomeRegionSummary | null>`CASE
                  WHEN ${schema.users.homeRegionId} IS NULL THEN NULL
                  ELSE json_build_object(
                    'homeRegionId', ${schema.users.homeRegionId},
                    'homeRegionName', ${homeRegionOrg.name}
                  )
                END`,
              }
            : {}),
          homeRegionId: schema.users.homeRegionId,
          avatarUrl: schema.users.avatarUrl,
          meta: schema.users.meta,
          updated: storedTimestampText(schema.users.updated),
        }
      : {}),
  };

  // Add PII fields if requested
  if (includePii) {
    select = { ...select, ...userPiiColumns };
  } else if (includeEmail) {
    // The email alone, which a byEmail caller already knows; the rest of the
    // PII, emailVerified included, stays hidden.
    select = { ...select, email: schema.users.email };
  }

  return select;
};

// Helper to check if error is a duplicate email constraint violation
export const isDuplicateEmailError = (error: unknown): boolean => {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "23505" &&
    "constraint_name" in error &&
    (error as { constraint_name?: string }).constraint_name ===
      "users_email_key"
  );
};

interface PgErrorFields {
  code: string;
  constraint_name?: string;
}

const hasPgCode = (value: unknown): value is PgErrorFields =>
  typeof value === "object" &&
  value !== null &&
  "code" in value &&
  typeof (value as { code?: unknown }).code === "string";

// Returns the Postgres error carried by `error`. The postgres-js/drizzle driver
// can wrap the real PostgresError in `.cause`, so check both levels.
export const getPgError = (error: unknown): PgErrorFields | undefined => {
  if (hasPgCode(error)) return error;
  if (error instanceof Error && hasPgCode(error.cause)) return error.cause;
  return undefined;
};

// Helper to check if error is a foreign-key violation (Postgres 23503).
export const isForeignKeyViolationError = (error: unknown): boolean =>
  getPgError(error)?.code === "23503";

// Base input schema object (before optional)
export const userListInputSchema = z.object({
  roles: arrayOrSingle(z.enum(UserRole))
    .optional()
    .describe(
      "Filter users by role(s). Matches users with ANY of the given roles (user, editor, admin, password_manager, password_reader).",
    ),
  searchTerm: z
    .string()
    .optional()
    .describe(
      "Search users by name, email, phone, or emergency contact information. Case-insensitive partial matching.",
    ),
  ...paginationFields("users"),
  sorting: parseSorting().describe(
    "Sort results by field(s). Format: [{ id: 'fieldName', desc: true/false }]. Available fields: id, f3Name, email, roles, status, created.",
  ),
  statuses: arrayOrSingle(z.enum(UserStatus))
    .optional()
    .describe(
      "Filter users by status(es). Matches users with ANY of the given statuses (active, inactive).",
    ),
  orgIds: arrayOrSingle(z.coerce.number())
    .optional()
    .describe(
      "Filter users by organization ID(s). Returns users with roles in ANY of the specified organizations.",
    ),
  homeRegionIds: arrayOrSingle(z.coerce.number())
    .optional()
    .describe(
      "Filter users by home region ID(s). Returns users whose home region matches ANY of the specified regions.",
    ),
  includePii: z.coerce
    .boolean()
    .optional()
    .default(false)
    .describe(
      "Include personally identifiable information (email, phone, emergency contacts). Only available if requester is an F3 Nation admin.",
    ),
});

export const userListUserOutputSchema = UserSelectSchema.partial()
  .required({ id: true, status: true, created: true })
  .extend({
    roles: z
      .array(
        z.object({
          orgId: z.number().describe("Organization ID"),
          orgName: z.string().describe("Organization name"),
          roleName: z.enum(UserRole).describe("Role name"),
        }),
      )
      .describe("User roles"),
    name: z.string().describe("Full name (firstName + lastName)"),
    meta: z
      .record(z.string(), z.unknown())
      .nullable()
      .optional()
      .describe("User metadata excluding top-level strava_* keys"),
    homeRegion: z
      .object({
        homeRegionId: z.number().describe("Home region ID"),
        homeRegionName: z
          .string()
          .nullable()
          .describe("Home region display name"),
      })
      .nullable()
      .optional()
      .describe("User's home region when set"),
    piiVisible: z
      .boolean()
      .describe(
        "Whether this user's PII fields (email, phone, emergency contacts) are included",
      ),
  });

/** User shape for `byId`, `byEmail`, etc. (matches `buildSingleUserQuery`). */
export const userDetailOutputSchema = UserSelectSchema.partial()
  .required({ id: true })
  .extend({
    roles: z
      .array(
        z.object({
          orgId: z.number().describe("Organization ID"),
          orgName: z.string().describe("Organization name"),
          roleName: z.enum(UserRole).describe("Role name"),
        }),
      )
      .describe("User roles"),
    meta: z
      .record(z.string(), z.unknown())
      .nullable()
      .optional()
      .describe("User metadata excluding top-level strava_* keys"),
    homeRegion: z
      .object({
        homeRegionId: z.number().describe("Home region ID"),
        homeRegionName: z
          .string()
          .nullable()
          .describe("Home region display name"),
      })
      .nullable()
      .optional()
      .describe("User's home region when set"),
    positions: z
      .array(
        z.object({
          positionId: z.number().describe("Position ID"),
          positionName: z.string().describe("Position name"),
          orgId: z.number().describe("Organization ID"),
          orgName: z.string().nullable().describe("Organization name"),
        }),
      )
      .describe("Positions held by the user"),
  });

export const userByIdOutputSchema = userDetailOutputSchema.extend({
  slackUsers: z
    .array(
      z.object({
        slackTeamId: z.string().describe("Slack workspace ID"),
        slackUserId: z.string().describe("Slack member ID in this workspace"),
      }),
    )
    .optional()
    .describe(
      "Linked Slack accounts excluding bots and USLACKBOT, ordered by workspace ID then member ID. Omitted unless includeSlackIds is true. Empty if none qualify.",
    ),
});

/**
 * Shared query logic for list queries. With `includePii`, PII is returned for
 * every row, or only for users homed in `piiHomeRegionIds` when that is given.
 * Partial email search and sorting by email or phone apply to those rows only,
 * so neither reveals a value the caller is not shown.
 */
export const buildUserListQuery = async ({
  ctx,
  input,
  includePii,
  piiHomeRegionIds,
}: {
  ctx: Context;
  input: z.infer<typeof userListInputSchema>;
  includePii: boolean;
  piiHomeRegionIds?: number[];
}) => {
  const piiVisible = !includePii
    ? sql<boolean>`false`
    : !piiHomeRegionIds
      ? sql<boolean>`true`
      : piiHomeRegionIds.length === 0
        ? sql<boolean>`false`
        : sql<boolean>`COALESCE(${inArray(schema.users.homeRegionId, piiHomeRegionIds)}, false)`;

  const { limit, offset, usePagination } = resolvePagination({
    pageSize: input.pageSize,
    pageIndex: input.pageIndex,
    defaultPageSize: 10,
  });
  const selectedRoles = input.roles ?? [];
  // Role-less users have no roles row (LEFT JOIN -> NULL name), so selecting
  // "user" also matches them. OR the two branches so mixed selections match both.
  const roleFilter = (() => {
    if (selectedRoles.length === 0) return undefined;
    const conditions: SQL[] = [inArray(schema.roles.name, selectedRoles)];
    if (selectedRoles.includes("user"))
      conditions.push(isNull(schema.roles.name));
    return conditions.length === 1 ? conditions[0] : or(...conditions);
  })();

  const where = and(
    !input.statuses?.length || input.statuses.length === UserStatus.length
      ? undefined
      : input.statuses.includes("active")
        ? eq(schema.users.status, "active")
        : eq(schema.users.status, "inactive"),
    roleFilter,
    input.searchTerm
      ? or(
          ilike(schema.users.f3Name, `%${input.searchTerm}%`),
          ilike(schema.users.firstName, `%${input.searchTerm}%`),
          ilike(schema.users.lastName, `%${input.searchTerm}%`),
          and(piiVisible, ilike(schema.users.email, `%${input.searchTerm}%`)),
          // A caller who already knows the whole address may find its user.
          eq(
            schema.users.email,
            input.searchTerm.includes("@")
              ? normalizeEmail(input.searchTerm)
              : input.searchTerm,
          ),
        )
      : undefined,
    input.orgIds?.length
      ? or(
          inArray(schema.rolesXUsersXOrg.orgId, input.orgIds),
          and(
            isNull(schema.rolesXUsersXOrg.orgId),
            inArray(schema.users.homeRegionId, input.orgIds),
          ),
        )
      : undefined,
    input.homeRegionIds?.length
      ? inArray(schema.users.homeRegionId, input.homeRegionIds)
      : undefined,
  );

  const homeRegion = aliasedTable(schema.orgs, "homeRegion");

  // Match the whitespace removed by the displayed name's JavaScript trim().
  const fullNameTrimCharacters =
    "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";

  const sortedColumns = [
    ...getSortingColumns(
      input.sorting,
      {
        id: schema.users.id,
        name: sql`btrim(concat_ws(' ', ${schema.users.firstName}, ${schema.users.lastName}), ${fullNameTrimCharacters})`,
        f3Name: schema.users.f3Name,
        roles: sql`MIN(${schema.roles.name})`,
        status: schema.users.status,
        homeRegion: homeRegion.name,
        email: sql`CASE WHEN ${piiVisible} THEN ${schema.users.email} END`,
        phone: sql`CASE WHEN ${piiVisible} THEN NULLIF(${schema.users.phone}, '') END`,
        regions: sql`MIN(${schema.orgs.name})`,
        created: schema.users.created,
      },
      "id",
      new Set(["homeRegion", "regions", "roles"] as const),
    ),
    // Always add id as a tiebreaker to ensure stable pagination order
    asc(schema.users.id),
  ];

  const userIdsQuery = ctx.db
    .selectDistinct({ id: schema.users.id })
    .from(schema.users)
    .leftJoin(
      schema.rolesXUsersXOrg,
      eq(schema.users.id, schema.rolesXUsersXOrg.userId),
    )
    .leftJoin(schema.orgs, eq(schema.orgs.id, schema.rolesXUsersXOrg.orgId))
    .leftJoin(schema.roles, eq(schema.roles.id, schema.rolesXUsersXOrg.roleId))
    .where(where);

  const countResult = await ctx.db
    .select({ count: count() })
    .from(userIdsQuery.as("distinct_users"));

  const userCount = countResult[0];
  const select = buildUserSelect({
    includePii,
    includeListFields: true, // Include list-specific fields
    homeRegionOrg: homeRegion,
  });

  const query = ctx.db
    .select({ ...select, piiVisible })
    .from(schema.users)
    .leftJoin(
      schema.rolesXUsersXOrg,
      eq(schema.users.id, schema.rolesXUsersXOrg.userId),
    )
    .leftJoin(schema.orgs, eq(schema.orgs.id, schema.rolesXUsersXOrg.orgId))
    .leftJoin(schema.roles, eq(schema.roles.id, schema.rolesXUsersXOrg.roleId))
    .leftJoin(homeRegion, eq(homeRegion.id, schema.users.homeRegionId))
    .where(where)
    .groupBy(schema.users.id, homeRegion.id, homeRegion.name);

  const users = usePagination
    ? await withPagination(query.$dynamic(), sortedColumns, offset, limit)
    : await query.orderBy(...sortedColumns).limit(limit);

  return {
    users: users.map((user: (typeof users)[number]) => ({
      ...shapeUserPii(user, user.piiVisible),
      meta: stripStravaMetadata(user.meta),
      name: [user.firstName, user.lastName].join(" ").trim(),
      homeRegion: user.homeRegion ?? null,
    })),
    totalCount: userCount?.count ?? 0,
    includePii,
  };
};

// Shared query logic for single user queries (byId, byEmail)
interface BuildSingleUserQueryParams {
  ctx: Context;
  whereCondition: ReturnType<typeof eq>;
  includePii: boolean;
  includeEmail?: boolean;
  includeListFields?: boolean;
  includeSlackIds?: boolean;
}
export const buildSingleUserQuery = async (
  params: BuildSingleUserQueryParams,
): Promise<{
  user:
    | (Pick<UserSelectType, "id"> & {
        roles: { orgId: number; orgName: string; roleName: UserRole }[];
        homeRegion?: HomeRegionSummary | null;
        positions: {
          positionId: number;
          positionName: string;
          orgId: number;
          orgName: string | null;
        }[];
        slackUsers?: { slackTeamId: string; slackUserId: string }[];
      } & Partial<UserSelectType>)
    | null;
  includePii: boolean;
}> => {
  const {
    ctx,
    whereCondition,
    includePii,
    includeEmail = false,
    includeListFields = false,
    includeSlackIds = false,
  } = params;
  const homeRegion = aliasedTable(schema.orgs, "homeRegion");
  const select = buildUserSelect({
    includePii,
    includeEmail,
    includeListFields,
    homeRegionOrg: homeRegion,
  });

  const [user] = await ctx.db
    .select(select)
    .from(schema.users)
    .leftJoin(
      schema.rolesXUsersXOrg,
      eq(schema.users.id, schema.rolesXUsersXOrg.userId),
    )
    .leftJoin(schema.orgs, eq(schema.orgs.id, schema.rolesXUsersXOrg.orgId))
    .leftJoin(schema.roles, eq(schema.roles.id, schema.rolesXUsersXOrg.roleId))
    .leftJoin(homeRegion, eq(homeRegion.id, schema.users.homeRegionId))
    .where(whereCondition)
    .groupBy(schema.users.id, homeRegion.id, homeRegion.name);

  if (!user) {
    return { user: null, includePii };
  }

  const positionOrgs = aliasedTable(schema.orgs, "positionOrgs");
  const positions = await ctx.db
    .select({
      positionId: schema.positions.id,
      positionName: schema.positions.name,
      orgId: schema.positionsXOrgsXUsers.orgId,
      orgName: positionOrgs.name,
    })
    .from(schema.positionsXOrgsXUsers)
    .innerJoin(
      schema.positions,
      eq(schema.positions.id, schema.positionsXOrgsXUsers.positionId),
    )
    .leftJoin(
      positionOrgs,
      eq(positionOrgs.id, schema.positionsXOrgsXUsers.orgId),
    )
    .where(eq(schema.positionsXOrgsXUsers.userId, user.id));

  const slackUsers = includeSlackIds
    ? await ctx.db
        .select({
          slackTeamId: schema.slackUsers.slackTeamId,
          slackUserId: schema.slackUsers.slackId,
        })
        .from(schema.slackUsers)
        .where(
          and(
            eq(schema.slackUsers.userId, user.id),
            eq(schema.slackUsers.isBot, false),
            ne(schema.slackUsers.slackId, "USLACKBOT"),
          ),
        )
        .orderBy(
          asc(schema.slackUsers.slackTeamId),
          asc(schema.slackUsers.slackId),
        )
    : undefined;

  return {
    user: {
      ...user,
      meta: stripStravaMetadata(user.meta),
      homeRegion: user.homeRegion ?? null,
      positions,
      ...(slackUsers ? { slackUsers } : {}),
    },
    includePii,
  };
};

/**
 * `checkHasRoleOnAnyOrg` for the caller in `ctx`: one hierarchy query per chunk
 * of up to 10,000 unresolved orgs; a matching direct role avoids queries.
 */
export const hasRoleOnAny = (
  ctx: Context,
  orgIds: number[],
  roleName: "editor" | "admin",
): Promise<boolean> =>
  checkHasRoleOnAnyOrg({
    session: ctx.session,
    db: ctx.db,
    orgIds,
    roleName,
  });

/**
 * Orgs whose editors may edit a user's profile and read their PII: the home
 * region, else the nation. The home region is the only link, because an org
 * admin can grant any user a role on their org and so could otherwise give
 * themselves this access.
 */
export const getProfileScopeOrgIds = async (
  ctx: Context,
  homeRegionId: number | null,
): Promise<number[]> => {
  if (homeRegionId) return [homeRegionId];
  const nations = await ctx.db
    .select({ id: schema.orgs.id })
    .from(schema.orgs)
    .where(eq(schema.orgs.orgType, "nation"));
  return nations.map(({ id }) => id);
};

/**
 * The one rule for editing another user's profile and reading their PII: the
 * caller is an editor or admin of the user's profile-scope orgs
 * (checkHasRoleOnOrg walks up the org tree).
 */
export const isProfileEditorOf = async (
  ctx: Context,
  user: { homeRegionId: number | null },
): Promise<boolean> =>
  hasRoleOnAny(
    ctx,
    await getProfileScopeOrgIds(ctx, user.homeRegionId),
    "editor",
  );

/** PII access for an existing user; user.crupdate applies the same rule. */
export const checkUserPiiAccess = async ({
  ctx,
  userId,
}: {
  ctx: Context;
  userId: number;
}): Promise<boolean> => {
  const [user] = await ctx.db
    .select({ homeRegionId: schema.users.homeRegionId })
    .from(schema.users)
    .where(eq(schema.users.id, userId));
  if (!user) return false;

  return isProfileEditorOf(ctx, user);
};
