import {
  backfillHomeRegions,
  HOME_REGION_BACKFILL_MAX_FALLBACKS,
  HOME_REGION_BACKFILL_MAX_USERS,
  HOME_REGION_SOURCES,
} from "../lib/home-region-backfill";
import {
  FIND_OR_CREATE_MAX_USERS,
  findOrCreateUsers,
} from "../lib/find-or-create-users";
import { lockHomeRegion } from "../lib/lock-home-region";
import { rejectStravaMetadata } from "../lib/user-metadata";
import chunk from "lodash/chunk";
import { and, asc, eq, inArray, schema, sql } from "@acme/db";
import type { AppDb } from "@acme/db/client";
import { ERRORS } from "@acme/shared/app/errors";
import { isValidEmail, queryBooleanSchema } from "@acme/shared/app/functions";
import {
  Permission,
  ROLE_ORG_TYPES,
  isServiceRole,
  roleAllowedOnOrgType,
} from "@acme/shared/app/permissions";
import { isNationAdminFromSession } from "@acme/shared/app/role-checks";
import type { OrgType } from "@acme/shared/app/enums";
import { normalizeEmail } from "@acme/shared/common/functions";
import { CrupdateUserSchema, UserSelectSchema } from "@acme/validators";
import { ORPCError } from "@orpc/server";
import { z } from "zod";

import {
  checkHasRoleOnAllOrgs,
  checkHasRoleOnOrg,
} from "../check-has-role-on-org";
import { ACT_FOR_USERS_ROLE } from "../acting-user";
import { orgAndAncestorsAreActive } from "../org-activity";
import { logIfOrgTreeExceedsMaxDepth } from "../org-tree";
import { getDescendantOrgIds } from "../get-descendant-org-ids";
import { logDebug, logError, logInfo, logWarn } from "../logger";
import {
  apiUserColumns,
  buildSingleUserQuery,
  buildUserListQuery,
  checkUserPiiAccess,
  getPgError,
  getProfileScopeOrgIds,
  hasRoleOnAny,
  isDuplicateEmailError,
  isForeignKeyViolationError,
  isProfileEditorOf,
  shapeUserPii,
  userByIdOutputSchema,
  userDetailOutputSchema,
  userListInputSchema,
  userListUserOutputSchema,
  withTimestampWrites,
} from "../lib/user";
import type { ApiUserRow } from "../lib/user";
import {
  adminProcedure,
  editorProcedure,
  permissionProcedure,
} from "../shared";

const dbIdSchema = z.number().int().min(1).max(2147483647);

const newUserSchema = z.object({
  email: z
    .string()
    .trim()
    // The HTML standard's pattern: Zod's default refuses valid mailbox
    // characters such as "&" and "/".
    .pipe(
      z.email({ pattern: z.regexes.html5Email, error: "Invalid email format" }),
    )
    .describe("Email that identifies the user, compared without letter case"),
  f3Name: z.string().nullish().describe("F3 name"),
  firstName: z.string().nullish().describe("First name"),
  lastName: z.string().nullish().describe("Last name"),
  phone: z.string().nullish().describe("Phone number"),
  avatarUrl: z.string().nullish().describe("Profile picture URL"),
  homeRegionId: dbIdSchema
    .nullish()
    .describe(
      "Home region org ID. Stored only if it is an active region with active ancestors.",
    ),
  meta: z
    .record(z.string(), z.unknown())
    .nullish()
    .describe(
      "User metadata. Top-level strava_* keys are rejected with BAD_REQUEST.",
    ),
});

const foundOrCreatedSchema = z.object({
  userId: z.number().describe("F3 user ID"),
  created: z
    .boolean()
    .describe("True if this entry created the user, false if they existed"),
});

/** For permissions checked on F3 Nation because no one org owns the action. */
const getNationId = async (db: AppDb) => {
  const [nation] = await db
    .select({ id: schema.orgs.id })
    .from(schema.orgs)
    .where(eq(schema.orgs.orgType, "nation"))
    .orderBy(asc(schema.orgs.id))
    .limit(1);
  if (!nation) {
    throw new ORPCError("INTERNAL_SERVER_ERROR", {
      message: "F3 Nation is not set up",
    });
  }
  return nation.id;
};

const PII_FIELDS = new Set([
  "email",
  "phone",
  "emergencyContact",
  "emergencyPhone",
  "emergencyNotes",
]);

// Sorts keys at every depth so nested meta compares by content.
const sortedJson = (value: object) =>
  JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : item,
  );

// Forms send "" for an empty text field that is stored as null.
const isSameProfileValue = (submitted: unknown, stored: unknown) => {
  const a = submitted === "" ? null : submitted;
  const b = stored === "" ? null : stored;
  if (a == null || b == null) return a == null && b == null;
  if (typeof a === "object" && typeof b === "object") {
    return sortedJson(a) === sortedJson(b);
  }
  return a === b;
};

export const userRouter = {
  all: editorProcedure
    .input(userListInputSchema)
    .route({
      method: "GET",
      path: "/",
      tags: ["user"],
      summary: "List all users",
      description:
        "Get a paginated list of users with optional filtering by role, status, and organization. Includes PII fields (email, phone, emergency contacts) if includePii is true and the user is an F3 Nation admin.",
    })
    .output(
      z.object({
        users: z.array(userListUserOutputSchema),
        totalCount: z.number().describe("Total number of users"),
        includePii: z.boolean().describe("Whether PII fields are included"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      // Always set to false by default
      let includePii = false;

      if (input.includePii) {
        const [nation] = await ctx.db
          .select({ id: schema.orgs.id })
          .from(schema.orgs)
          .where(eq(schema.orgs.orgType, "nation"));

        if (!nation) {
          throw new ORPCError("NOT_FOUND", {
            message: "Nation not found",
          });
        }

        const { success } = await checkHasRoleOnOrg({
          orgId: nation.id,
          session: ctx.session,
          db: ctx.db,
          roleName: "admin",
        });
        if (!success) {
          throw new ORPCError("UNAUTHORIZED", {
            message: "You do not have permission to view PII",
          });
        }
        includePii = true;
      }

      return buildUserListQuery({ ctx, input, includePii });
    }),
  byOrgs: editorProcedure
    .input(userListInputSchema)
    .route({
      method: "GET",
      path: "/orgs",
      tags: ["user"],
      summary: "List users by organization",
      description:
        "Get a paginated list of users associated with the specified organizations and all their descendant organizations through their roles. PII fields (email, phone, emergency contacts) are only included if the requester is an admin for all of the specified organizations, and only for users whose home region is one of those organizations or below one, or for every user when the nation is one of them; each user's piiVisible says which.",
    })
    .output(
      z.object({
        users: z.array(userListUserOutputSchema),
        totalCount: z.number().describe("Total number of users"),
        includePii: z
          .boolean()
          .optional()
          .describe("Whether PII fields are included"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      if (!input.orgIds || input.orgIds.length === 0) {
        throw new ORPCError("BAD_REQUEST", {
          message: "At least one orgId is required",
        });
      }

      // Get all descendant org IDs (including the requested orgs themselves)
      const allOrgIds = await getDescendantOrgIds(ctx.db, input.orgIds);

      if (allOrgIds.length === 0) {
        return {
          users: [],
          totalCount: 0,
        };
      }

      // Always set to false by default
      let includePii = false;

      if (input.includePii) {
        // Check if user is an admin for all of the specified parent orgs
        // (not all descendants, just the ones they requested)
        includePii = await checkHasRoleOnAllOrgs({
          session: ctx.session,
          db: ctx.db,
          orgIds: input.orgIds,
          roleName: "admin",
        });
      }

      // Update input to use all descendant org IDs
      const inputWithDescendants = {
        ...input,
        orgIds: allOrgIds,
      };

      // An admin of the requested orgs is a profile editor of the users homed
      // in them or below them, and of every user when one of them is the
      // nation. Users matched only through a role keep their PII hidden.
      const coversNation =
        includePii &&
        (await getProfileScopeOrgIds(ctx, null)).some((nationId) =>
          allOrgIds.includes(nationId),
        );

      return buildUserListQuery({
        ctx,
        input: inputWithDescendants,
        includePii,
        piiHomeRegionIds: coversNation ? undefined : allOrgIds,
      });
    }),
  byId: editorProcedure
    .input(
      z.object({
        id: z.coerce.number().describe("The unique identifier of the user"),
        includePii: z.coerce
          .boolean()
          .optional()
          .default(false)
          .describe(
            "Include personally identifiable information (email, phone, emergency contacts). Only available if requester is an editor or admin of the user's home region (the nation, for a user with none) or an org above it.",
          ),
        includeSlackIds: queryBooleanSchema
          .default(false)
          .describe(
            "Include linked Slack workspace and member IDs across regions, independently of PII access.",
          ),
      }),
    )
    .route({
      method: "GET",
      path: "/id/{id}",
      tags: ["user"],
      summary: "Get user by ID",
      description:
        "Retrieve detailed information about a specific user including their roles, status, and organization assignments. PII fields (email, phone) are only included if the requester is an editor or admin of the user's home region (the nation, for a user with none) or an org above it.",
    })
    .output(
      z.object({
        user: userByIdOutputSchema
          .nullable()
          .describe("The requested user, or null if the ID does not exist"),
        includePii: z.boolean().describe("Whether PII fields are included"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const includePii = input.includePii
        ? await checkUserPiiAccess({ ctx, userId: input.id })
        : false;

      return buildSingleUserQuery({
        ctx,
        whereCondition: eq(schema.users.id, input.id),
        includePii,
        includeListFields: true,
        includeSlackIds: input.includeSlackIds,
      });
    }),
  byEmail: editorProcedure
    .input(
      z.object({
        email: z.email().describe("The email address of the user to retrieve"),
        includePii: z.coerce
          .boolean()
          .optional()
          .default(false)
          .describe(
            "Include personally identifiable information (email, phone, emergency contacts). Only available if requester is an editor or admin of the user's home region (the nation, for a user with none) or an org above it.",
          ),
      }),
    )
    .route({
      method: "GET",
      path: "/email/{email}",
      tags: ["user"],
      summary: "Get user by email",
      description:
        "Retrieve a user's detailed information and role assignments by email address. PII fields are only included if requester is an editor or admin of the user's home region (the nation, for a user with none) or an org above it.",
    })
    .output(
      z.object({
        user: userDetailOutputSchema.nullable(),
        includePii: z.boolean().describe("Whether PII fields are included"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const normalizedEmail = normalizeEmail(input.email);
      let includePii = false;
      if (input.includePii) {
        // First, get the user to check their orgs
        const [user] = await ctx.db
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(eq(schema.users.email, normalizedEmail));

        if (user) {
          includePii = await checkUserPiiAccess({
            ctx,
            userId: user.id,
          });
        }
      }

      return buildSingleUserQuery({
        ctx,
        whereCondition: eq(schema.users.email, normalizedEmail),
        includePii,
        includeEmail: true, // Always include email when searching by email
        includeListFields: true,
      });
    }),
  byF3Name: editorProcedure
    .input(
      z.object({
        f3Name: z
          .string()
          .describe(
            "Partial F3 name to search for. Case-insensitive partial matching.",
          ),
        pageIndex: z.coerce
          .number()
          .int()
          .min(0)
          .optional()
          .default(0)
          .describe("Zero-based page index for pagination. Defaults to 0."),
        pageSize: z.coerce
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .default(10)
          .describe("Number of users per page. Defaults to 10."),
      }),
    )
    .route({
      method: "GET",
      path: "/f3name/{f3Name}",
      tags: ["user"],
      summary: "Search users by F3 name",
      description:
        "Search for users whose F3 name partially matches the input. Supports pagination and includes home region info.",
    })
    .output(
      z.object({
        users: z.array(userListUserOutputSchema),
        totalCount: z.number().describe("Total number of users"),
        includePii: z.boolean().describe("Whether PII fields are included"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      return buildUserListQuery({
        ctx,
        input: {
          searchTerm: input.f3Name,
          pageIndex: input.pageIndex,
          pageSize: input.pageSize,
          sorting: [{ id: "f3Name", desc: false }],
          includePii: false,
        },
        includePii: false,
      });
    }),
  crupdate: editorProcedure
    .input(CrupdateUserSchema)
    .route({
      method: "POST",
      path: "/",
      tags: ["user"],
      summary: "Create or update user",
      description:
        "Create a new user or update an existing one, including role assignments for organizations. Administrators of an existing member's current home region may correct it to another active region without destination editing rights; API keys use only their own roles. Changed non-null home regions must be active regions with active ancestors. Administrator corrections send no member notifications. A source-administrator correction returns CONFLICT if the member row changes or is deleted during the request. Requires admin role for organizations where roles are being assigned. PII fields (email, phone, emergency contacts) of an existing user can only be changed, and are only returned, if requester is an editor or admin of the user's home region (the nation, for a user with none) or an org above it. Changing an existing user's email, including the requester's own, requires the F3 Nation admin role and marks the new email unverified until its owner next signs in through F3 Auth.",
    })
    .output(
      UserSelectSchema.partial({
        email: true,
        emailVerified: true,
        phone: true,
        emergencyContact: true,
        emergencyPhone: true,
        emergencyNotes: true,
      }).extend({
        roles: z
          .array(
            z.object({
              orgId: z.number().describe("Organization ID"),
              orgName: z.string().nullable().describe("Organization name"),
              roleName: z.string().nullable().describe("Role name"),
            }),
          )
          .describe("User roles"),
        meta: z
          .record(z.string(), z.unknown())
          .nullable()
          .optional()
          .describe(
            "User metadata. Top-level strava_* keys are rejected with BAD_REQUEST.",
          ),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      if (!ctx.session) throw new ORPCError("UNAUTHORIZED");
      rejectStravaMetadata(input.meta);
      // emailVerified is set by the sign-in flow, never by callers.
      const { roles, emailVerified: _emailVerified, ...rest } = input;

      const [existingUser] = input.id
        ? await ctx.db
            .select({
              ...apiUserColumns(),
              // Request-local row version detects intervening updates, even A → B → A.
              rowVersion: sql<string>`${schema.users}.xmin::text`,
            })
            .from(schema.users)
            .where(eq(schema.users.id, input.id))
        : [];
      if (input.id && !existingUser) {
        throw new ORPCError("NOT_FOUND", { message: "User not found" });
      }
      const existingRoles = input.id
        ? await ctx.db
            .select()
            .from(schema.rolesXUsersXOrg)
            .where(eq(schema.rolesXUsersXOrg.userId, input.id))
        : [];

      // An API key is not a person, so it never edits "itself".
      const isSelf =
        !ctx.session.apiKey &&
        input.id !== undefined &&
        ctx.session.id === input.id;

      const isProfileEditor =
        !!existingUser && (await isProfileEditorOf(ctx, existingUser));
      const canEditProfile = isSelf || !existingUser || isProfileEditor;

      // PII access: for an existing user, the checkUserPiiAccess rule (profile
      // editor); for a new user, admin on any org being assigned.
      const hasPiiAccess = existingUser
        ? isProfileEditor
        : await hasRoleOnAny(
            ctx,
            roles.map((role) => role.orgId),
            "admin",
          );

      // Clients resend the whole form, so only reject fields that change. A
      // PII field sent as "" was hidden by the form and is never written.
      const changedKeys = existingUser
        ? Object.entries(rest)
            .filter(([key, value]) => {
              // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Object.entries drops undefined from optional props
              if (key === "id" || value === undefined) return false;
              if (PII_FIELDS.has(key) && value === "") return false;
              if (key === "email" && typeof value === "string") {
                return (
                  normalizeEmail(value) !== normalizeEmail(existingUser.email)
                );
              }
              const stored = existingUser[key as keyof typeof existingUser];
              return !isSameProfileValue(value, stored);
            })
            .map(([key]) => key)
        : [];
      // Sign-in is by emailed code, so whoever sets a user's email controls
      // the account. Only nation admins may change one, their own included.
      const isEmailChange = changedKeys.includes("email");
      if (isEmailChange && !isNationAdminFromSession(ctx.session)) {
        throw new ORPCError("UNAUTHORIZED", {
          message: ERRORS.MUST_BE_NATION_ADMIN_TO_CHANGE_EMAIL,
        });
      }
      if (!hasPiiAccess && changedKeys.some((key) => PII_FIELDS.has(key))) {
        throw new ORPCError("UNAUTHORIZED", {
          message: "You are not authorized to change this user's PII",
        });
      }
      if (!canEditProfile && changedKeys.length > 0) {
        throw new ORPCError("UNAUTHORIZED", {
          message: "You are not authorized to edit this user's profile",
        });
      }

      const newHomeRegionId = rest.homeRegionId;
      const homeRegionChanged =
        newHomeRegionId != null &&
        newHomeRegionId !== existingUser?.homeRegionId;
      let sourceAdminCorrection = false;
      if (homeRegionChanged) {
        void logIfOrgTreeExceedsMaxDepth(ctx.db);
        const [destination] = await ctx.db
          .select({
            orgType: schema.orgs.orgType,
            isActive: orgAndAncestorsAreActive(schema.orgs.id),
          })
          .from(schema.orgs)
          .where(eq(schema.orgs.id, newHomeRegionId));
        if (!destination) {
          throw new ORPCError("NOT_FOUND", {
            message: "Home region not found",
          });
        }
        if (destination.orgType !== "region" || !destination.isActive) {
          throw new ORPCError("BAD_REQUEST", {
            message:
              "Home region must be an active region with active ancestors",
          });
        }
        // Administrators can correct members currently homed in their region.
        // API-key sessions carry only the key's grants; owner roles never count.
        sourceAdminCorrection =
          !isSelf &&
          existingUser?.homeRegionId != null &&
          (await hasRoleOnAny(ctx, [existingUser.homeRegionId], "admin"));
        if (
          !isSelf &&
          canEditProfile &&
          !sourceAdminCorrection &&
          !(await hasRoleOnAny(ctx, [newHomeRegionId], "editor"))
        ) {
          throw new ORPCError("UNAUTHORIZED", {
            message: "You are not authorized to set this home region",
          });
        }
      }

      const dbRoles = await ctx.db.select().from(schema.roles);
      const roleNameToId = dbRoles.reduce(
        (acc, role) => {
          acc[role.name] = role.id;
          return acc;
        },
        {} as Record<string, number>,
      );

      const newRolesToInsert = roles.filter(
        (role) =>
          !existingRoles.some(
            (existingRole) =>
              existingRole.roleId === roleNameToId[role.roleName] &&
              existingRole.orgId === role.orgId,
          ),
      );
      logDebug("api.user.new_roles_to_insert", { newRolesToInsert });

      const rolesToDelete = existingRoles.filter(
        (existingRole) =>
          !roles.some(
            (role) =>
              roleNameToId[role.roleName] === existingRole.roleId &&
              role.orgId === existingRole.orgId,
          ),
      );
      logDebug("api.user.roles_to_delete", { rolesToDelete });

      // Acting for users is granted only to API keys, by a nation admin
      // through apiKey.grantActForUsers, never to a person.
      if (
        newRolesToInsert.some((role) => role.roleName === ACT_FOR_USERS_ROLE)
      ) {
        throw new ORPCError("BAD_REQUEST", {
          message: `The ${ACT_FOR_USERS_ROLE} role can only be given to an API key`,
        });
      }
      const serviceRole = newRolesToInsert.find((role) =>
        isServiceRole(role.roleName),
      );
      if (serviceRole) {
        throw new ORPCError("BAD_REQUEST", {
          message: `The ${serviceRole.roleName} role can only be given to an API key`,
        });
      }

      const requireAdminOn = async (orgIds: number[], message: string) => {
        if (
          !(await checkHasRoleOnAllOrgs({
            session: ctx.session,
            db: ctx.db,
            orgIds,
            roleName: "admin",
          }))
        ) {
          throw new ORPCError("UNAUTHORIZED", { message });
        }
      };
      await requireAdminOn(
        newRolesToInsert.map((role) => role.orgId),
        ERRORS.MUST_BE_ADMIN_TO_GRANT_ROLES,
      );
      await requireAdminOn(
        rolesToDelete.map((role) => role.orgId),
        ERRORS.MUST_BE_ADMIN_TO_REMOVE_ROLES,
      );

      // Some roles can be given only on certain org types. Only new grants
      // are checked, so saving a user who already holds an assignment from
      // before a restriction existed isn't refused.
      const restrictedInserts = newRolesToInsert.filter((role) =>
        Object.hasOwn(ROLE_ORG_TYPES, role.roleName),
      );
      if (restrictedInserts.length > 0) {
        const orgTypeById = new Map<number, OrgType>();
        // Postgres caps a statement's bind parameters, so long lists are split.
        for (const ids of chunk(
          [...new Set(restrictedInserts.map((role) => role.orgId))],
          10_000,
        )) {
          const rows = await ctx.db
            .select({ id: schema.orgs.id, orgType: schema.orgs.orgType })
            .from(schema.orgs)
            .where(inArray(schema.orgs.id, ids));
          for (const row of rows) orgTypeById.set(row.id, row.orgType);
        }
        const refused = restrictedInserts.find((role) => {
          const orgType = orgTypeById.get(role.orgId);
          return (
            orgType !== undefined &&
            !roleAllowedOnOrgType(role.roleName, orgType)
          );
        });
        if (refused) {
          const allowedOn = (ROLE_ORG_TYPES[refused.roleName] ?? []).join(
            " or ",
          );
          throw new ORPCError("BAD_REQUEST", {
            message: `The ${refused.roleName} role can only be given on a ${allowedOn}`,
          });
        }
      }

      // Prepare update data - only include PII if user has access
      const {
        email: _email,
        phone: _phone,
        emergencyContact: _emergencyContact,
        emergencyPhone: _emergencyPhone,
        emergencyNotes: _emergencyNotes,
        ...nonPiiData
      } = rest;

      // Build updateSet based on access and whether values are provided
      let updateSet: typeof rest;
      if (input.id && !hasPiiAccess) {
        // Exclude PII fields for updates without access
        updateSet = nonPiiData;
      } else if (input.id) {
        // For updates with PII access, only include PII fields that are actually provided
        updateSet = {
          ...nonPiiData,
          ...(_email !== undefined &&
            _email !== "" && { email: normalizeEmail(_email) }),
          ...(_phone !== undefined && _phone !== "" && { phone: _phone }),
          ...(_emergencyContact !== undefined &&
            _emergencyContact !== "" && {
              emergencyContact: _emergencyContact,
            }),
          ...(_emergencyPhone !== undefined &&
            _emergencyPhone !== "" && { emergencyPhone: _emergencyPhone }),
          ...(_emergencyNotes !== undefined &&
            _emergencyNotes !== "" && { emergencyNotes: _emergencyNotes }),
        };
      } else {
        // For new users, include all fields
        updateSet = rest;
      }

      // The new address is unproven until its owner signs in with it.
      const saveSet = isEmailChange
        ? { ...updateSet, emailVerified: null, isEmailVerified: false }
        : updateSet;

      if (!input.id && !_email) {
        throw new ORPCError("BAD_REQUEST", {
          message: "Email is required for new users",
        });
      }

      // Only validate email format if email is provided (required for new users, optional for updates)
      if (_email && !isValidEmail(_email)) {
        throw new ORPCError("BAD_REQUEST", {
          message: "Invalid email format",
        });
      }

      // Normalize email for case-insensitive storage and lookup
      const normalizedEmail = _email ? normalizeEmail(_email) : _email;

      logDebug("api.user.update_set", { updateFields: Object.keys(updateSet) });

      let user: ApiUserRow;
      try {
        user = await ctx.db.transaction(async (tx) => {
          const transactionDb = tx as unknown as AppDb;
          if (homeRegionChanged)
            await lockHomeRegion(transactionDb, newHomeRegionId);
          let user: ApiUserRow;

          if (input.id && !canEditProfile) {
            // Cannot edit profile data but can still manage roles.
            // Just fetch the existing user without modifying profile fields.
            const [existing] = await transactionDb
              .select(apiUserColumns())
              .from(schema.users)
              .where(eq(schema.users.id, input.id));
            if (!existing) {
              throw new ORPCError("NOT_FOUND", {
                message: "User not found",
              });
            }
            user = existing;
          } else {
            try {
              const result =
                sourceAdminCorrection && existingUser?.homeRegionId != null
                  ? await transactionDb
                      .update(schema.users)
                      .set(withTimestampWrites(saveSet))
                      .where(
                        and(
                          eq(schema.users.id, existingUser.id),
                          eq(
                            schema.users.homeRegionId,
                            existingUser.homeRegionId,
                          ),
                          sql`${schema.users}.xmin::text = ${existingUser.rowVersion}`,
                        ),
                      )
                      .returning(apiUserColumns())
                  : await transactionDb
                      .insert(schema.users)
                      .values(
                        withTimestampWrites({
                          ...rest,
                          email: normalizedEmail ?? "",
                        }),
                      )
                      .onConflictDoUpdate({
                        target: [schema.users.id],
                        set: withTimestampWrites(saveSet),
                      })
                      .returning(apiUserColumns());

              const insertedUser = result[0];
              if (!insertedUser) {
                if (sourceAdminCorrection) {
                  throw new ORPCError("CONFLICT", {
                    message:
                      "The user changed or was deleted. Reload the profile and try again.",
                  });
                }
                throw new ORPCError("INTERNAL_SERVER_ERROR", {
                  message: "Failed to save user",
                });
              }
              user = insertedUser;
            } catch (error) {
              if (isDuplicateEmailError(error)) {
                throw new ORPCError("BAD_REQUEST", {
                  message: `A user with the email address "${_email ?? ""}" already exists. Please use a different email address.`,
                });
              }
              if (["40P01", "55P03"].includes(getPgError(error)?.code ?? "")) {
                throw new ORPCError("CONFLICT", {
                  message:
                    "The profile or home region changed concurrently. Reload and try again.",
                });
              }
              // The empty-result ORPCError thrown just above is already typed and
              // client-safe, so it passes through untouched.
              if (error instanceof ORPCError) throw error;
              // Anything else is an unexpected DB/driver fault. Rethrowing it raw
              // lets oRPC mask it as an opaque 500 and lose the cause, so log it
              // and surface a generic message that leaks no internals. The raw
              // error is not logged: this query binds profile values (email,
              // phone, emergency contact), so only the id and SQLSTATE are.
              logError("api.user.insert_failed", {
                userId: input.id,
                code: getPgError(error)?.code,
              });
              throw new ORPCError("INTERNAL_SERVER_ERROR", {
                message: "Unable to save user",
              });
            }
          }

          logDebug("api.user.resolved_user", { userId: user.id });

          for (const role of rolesToDelete) {
            await transactionDb
              .delete(schema.rolesXUsersXOrg)
              .where(
                and(
                  eq(schema.rolesXUsersXOrg.userId, user.id),
                  eq(schema.rolesXUsersXOrg.orgId, role.orgId),
                  eq(schema.rolesXUsersXOrg.roleId, role.roleId),
                ),
              );
          }

          if (newRolesToInsert.length > 0) {
            await transactionDb.insert(schema.rolesXUsersXOrg).values(
              newRolesToInsert.map((role) => {
                const roleId = roleNameToId[role.roleName];
                if (roleId === undefined) {
                  // roleName is schema-constrained to UserRole, so this only
                  // fires if the roles table has no row for that role — a
                  // server data-integrity problem, not a client error.
                  throw new ORPCError("INTERNAL_SERVER_ERROR", {
                    message: `Role ${role.roleName} not found`,
                  });
                }
                return {
                  userId: user.id,
                  roleId,
                  orgId: role.orgId,
                };
              }),
            );
          }

          return user;
        });
      } catch (error) {
        if (error instanceof ORPCError) throw error;
        if (["40P01", "55P03"].includes(getPgError(error)?.code ?? "")) {
          throw new ORPCError("CONFLICT", {
            message:
              "The profile or home region changed concurrently. Reload and try again.",
          });
        }
        // Not the raw error: the transaction's queries bind profile values, so
        // only the id and SQLSTATE are logged.
        logError("api.user.crupdate_tx_failed", {
          userId: input.id,
          code: getPgError(error)?.code,
        });
        throw new ORPCError("INTERNAL_SERVER_ERROR", {
          message: "Unable to save user",
        });
      }

      if (sourceAdminCorrection) {
        logInfo("api.user.home_region_corrected", {
          actorId: ctx.session.id,
          apiKeyId: ctx.session.apiKey?.id,
          userId: user.id,
          fromOrgId: existingUser?.homeRegionId,
          toOrgId: newHomeRegionId,
        });
      }

      const updatedRoles = await ctx.db
        .select({
          orgId: schema.rolesXUsersXOrg.orgId,
          orgName: schema.orgs.name,
          roleName: schema.roles.name,
        })
        .from(schema.rolesXUsersXOrg)
        .leftJoin(schema.orgs, eq(schema.orgs.id, schema.rolesXUsersXOrg.orgId))
        .leftJoin(
          schema.roles,
          eq(schema.roles.id, schema.rolesXUsersXOrg.roleId),
        )
        .where(eq(schema.rolesXUsersXOrg.userId, user.id));

      return {
        ...shapeUserPii(user, hasPiiAccess),
        roles: updatedRoles,
      };
    }),

  backfillHomeRegions: permissionProcedure(Permission.EntitiesManage)
    .input(
      z.object({
        users: z
          .array(
            z.object({
              userId: dbIdSchema.describe("F3 user ID"),
              fallbackRegionIds: z
                .array(dbIdSchema)
                .max(HOME_REGION_BACKFILL_MAX_FALLBACKS)
                .optional()
                .describe(
                  "Regions to try, in order, when the user's attendance names none, for example the regions of their Slack workspaces",
                ),
            }),
          )
          .refine(
            (users) =>
              new Set(users.map(({ userId }) => userId)).size === users.length,
            "Each user may be listed only once",
          )
          .describe(
            `Users to give a home region, at most ${HOME_REGION_BACKFILL_MAX_USERS}`,
          ),
      }),
    )
    .route({
      method: "POST",
      path: "/home-region/backfill",
      tags: ["user"],
      summary: "Fill in missing home regions",
      description: `Give a home region to each listed user who has none. The region is that of the user's earliest event, planned or attended: the event's own org when it is a region, else the nearest region above it, active or not. Events held above the region level are ignored. A user with no such event gets the first of \`fallbackRegionIds\` that is an active region with active ancestors, and keeps no home region if none is. Only a region where the caller has the permission is given: a fallback elsewhere is passed over, and a user whose attendance names a region elsewhere is left unchanged. Users who already have a home region, and unknown user IDs, are left unchanged. All of a request's changes are saved together or not at all. More than ${HOME_REGION_BACKFILL_MAX_USERS} users returns PAYLOAD_TOO_LARGE. The permission is checked on F3 Nation.`,
    })
    .output(
      z.object({
        assigned: z
          .array(
            z.object({
              userId: z.number().describe("F3 user ID"),
              homeRegionId: z.number().describe("Home region now stored"),
              source: z
                .enum(HOME_REGION_SOURCES)
                .describe(
                  "Whether attendance or the fallback chose the region",
                ),
            }),
          )
          .describe("Users this request gave a home region"),
        ineligibleFallbackUserIds: z
          .array(z.number())
          .describe(
            "Users left without a home region because no fallback was usable: each is not an active region with active ancestors, is one the caller has no permission on, or moved in the org tree during the request",
          ),
        unauthorizedRegionUserIds: z
          .array(z.number())
          .describe(
            "Users left without a home region because their attendance names a region the caller has no permission on, or one that moved in the org tree during the request",
          ),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      await ctx.assertPermissionsOnOrg(await getNationId(ctx.db));

      if (input.users.length > HOME_REGION_BACKFILL_MAX_USERS) {
        throw new ORPCError("PAYLOAD_TOO_LARGE", {
          message: `At most ${HOME_REGION_BACKFILL_MAX_USERS} users per request`,
        });
      }

      return backfillHomeRegions(ctx.db, input.users, ctx.session);
    }),

  findOrCreate: permissionProcedure(Permission.EntitiesManage)
    .input(newUserSchema)
    .route({
      method: "POST",
      path: "/find-or-create",
      tags: ["user"],
      summary: "Find or create a user by email",
      description:
        "Return the user with this email, creating them from the other fields if there is none. An existing user is never changed. Concurrent calls for one email create one user. A home region that is inactive, isn't a region or has an inactive ancestor is stored as null; creating a user with one that doesn't exist returns NOT_FOUND. Creating a user with an email merged into another account returns BAD_REQUEST, unless the email was released for reuse. CONFLICT means another change got in the way and the call can be repeated. The permission is checked on F3 Nation.",
    })
    .output(foundOrCreatedSchema)
    .handler(async ({ context: ctx, input }) => {
      await ctx.assertPermissionsOnOrg(await getNationId(ctx.db));
      const [user] = await findOrCreateUsers(ctx.db, [input]);
      return user!;
    }),

  findOrCreateMany: permissionProcedure(Permission.EntitiesManage)
    .input(
      z.object({
        users: z
          .array(newUserSchema)
          .describe(
            `Users to find or create, at most ${FIND_OR_CREATE_MAX_USERS}. If an email is listed more than once, its first entry supplies the details.`,
          ),
      }),
    )
    .route({
      method: "POST",
      path: "/find-or-create/bulk",
      tags: ["user"],
      summary: "Find or create users by email",
      description: `Return the user with each email, creating those that don't exist from their other fields. Existing users are never changed. All of a request's new users are saved together or not at all. A home region that is inactive, isn't a region or has an inactive ancestor is stored as null; creating a user with one that doesn't exist returns NOT_FOUND. Creating a user with an email merged into another account returns BAD_REQUEST, unless the email was released for reuse. CONFLICT means another change got in the way and the call can be repeated. More than ${FIND_OR_CREATE_MAX_USERS} users returns PAYLOAD_TOO_LARGE. The permission is checked on F3 Nation.`,
    })
    .output(
      z.object({
        users: z
          .array(foundOrCreatedSchema)
          .describe("One result per submitted user, in the same order"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      await ctx.assertPermissionsOnOrg(await getNationId(ctx.db));
      if (input.users.length > FIND_OR_CREATE_MAX_USERS) {
        throw new ORPCError("PAYLOAD_TOO_LARGE", {
          message: `At most ${FIND_OR_CREATE_MAX_USERS} users per request`,
        });
      }
      return { users: await findOrCreateUsers(ctx.db, input.users) };
    }),

  delete: adminProcedure
    .input(
      z.object({
        // Only plain digits are converted. Number() rounds or reinterprets other
        // text ("1.0000000000000001", "0x1" and "" become 1, 1 and 0), so
        // coercing it could delete a user the caller didn't name.
        id: z
          .preprocess(
            (value) =>
              typeof value === "string" && /^\d+$/.test(value)
                ? Number(value)
                : value,
            z.number().int().min(1).max(2147483647),
          )
          .describe("The unique identifier of the user to delete"),
      }),
    )
    .route({
      method: "DELETE",
      path: "/delete/{id}",
      tags: ["user"],
      summary: "Delete user",
      description:
        "Permanently delete a user and all their role assignments. Requires F3 Nation admin role and cannot be undone. An ID that is not a whole number from 1 to 2147483647 returns 400, and one that matches no user returns 404.",
    })
    .output(
      z.object({
        userId: z
          .number()
          .describe("The unique identifier of the deleted user"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const [f3nationOrg] = await ctx.db
        .select()
        .from(schema.orgs)
        .where(
          and(
            eq(schema.orgs.orgType, "nation"),
            eq(schema.orgs.name, "F3 Nation"),
          ),
        )
        .limit(1);

      if (!f3nationOrg) {
        throw new ORPCError("NOT_FOUND", {
          message: "No F3 Nation record is found.",
        });
      }

      const roleCheckResult = await checkHasRoleOnOrg({
        orgId: f3nationOrg.id,
        session: ctx.session,
        db: ctx.db,
        roleName: "admin",
      });

      if (!roleCheckResult.success) {
        throw new ORPCError("UNAUTHORIZED", {
          message: "You must be an F3 Nation admin to delete users.",
        });
      }

      let userExisted: boolean;
      try {
        userExisted = await ctx.db.transaction(async (tx) => {
          await tx
            .delete(schema.rolesXUsersXOrg)
            .where(eq(schema.rolesXUsersXOrg.userId, input.id));

          const deleted = await tx
            .delete(schema.users)
            .where(eq(schema.users.id, input.id))
            .returning({ id: schema.users.id });
          return deleted.length > 0;
        });
      } catch (error) {
        // Attendance, positions, linked accounts, API keys and similar records
        // reference users without ON DELETE CASCADE. The transaction has
        // already rolled back the roles delete, so the user keeps their roles.
        // Log the blocking constraint (a schema identifier, not PII) so the
        // cause is traceable; no email or other PII (docs/LOGGING.md).
        if (isForeignKeyViolationError(error)) {
          logWarn("api.user.delete_blocked", {
            userId: input.id,
            constraint: getPgError(error)?.constraint_name,
          });
          throw new ORPCError("CONFLICT", {
            message:
              "This user has history (such as attendance or achievements) and can't be deleted.",
          });
        }
        // Anything else is an unexpected DB/driver fault. Log the original and
        // surface a generic message that leaks no internals.
        logError("api.user.delete_failed", { userId: input.id }, error);
        throw new ORPCError("INTERNAL_SERVER_ERROR", {
          message: "Unable to delete user",
        });
      }

      if (!userExisted) {
        throw new ORPCError("NOT_FOUND", { message: "User not found" });
      }

      return { userId: input.id };
    }),
};
