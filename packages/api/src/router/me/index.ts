import { lockHomeRegion } from "../../lib/lock-home-region";
import {
  preferenceInputSchema,
  preferencesSchema,
  readPreferences,
  savePreference,
} from "../../lib/preferences";
import { getPgError, storedTimestampText } from "../../lib/user";
import { logError } from "../../logger";
import {
  rejectStravaMetadata,
  stripStravaMetadata,
} from "../../lib/user-metadata";
import { ORPCError } from "@orpc/server";
import { z } from "zod";

import { and, asc, eq, ilike, schema, sql } from "@acme/db";
import type { AppDb } from "@acme/db/client";
import { ORG_TREE_MAX_DEPTH } from "@acme/shared/app/org-hierarchy";
import { UserRole } from "@acme/shared/app/enums";

import { personalUserProcedure, protectedProcedure } from "../../shared";
import {
  breakdownAsOf,
  breakdownInputSchema,
  breakdownSchema,
  fetchBreakdown,
} from "./breakdown";

/**
 * /me router — self-service endpoints for authenticated users.
 *
 * Unlike the /user router (which requires editor/admin roles and manages
 * other users), these endpoints let an authenticated user manage their own
 * profile, positions, and roles using a user session or Auth access token.
 * API keys may use the lookup endpoints, but cannot act as their owner here.
 */

const profileUpdateSchema = z
  .strictObject({
    f3Name: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe("The user's F3 name (alias)."),
    firstName: z
      .string()
      .max(200)
      .nullable()
      .optional()
      .describe("The user's legal first name."),
    lastName: z
      .string()
      .max(200)
      .optional()
      .describe("The user's legal last name."),
    phone: z
      .string()
      .max(50)
      .nullable()
      .optional()
      .describe("The user's phone number."),
    homeRegionId: z
      .number()
      .int()
      .min(1)
      .nullable()
      .optional()
      .describe("ID of the user's home region org."),
    avatarUrl: z
      .url()
      .nullable()
      .optional()
      .describe("URL of the user's avatar image."),
    emergencyContact: z
      .string()
      .max(200)
      .nullable()
      .optional()
      .describe("Name of emergency contact."),
    emergencyPhone: z
      .string()
      .max(50)
      .nullable()
      .optional()
      .describe("Phone number for emergency contact."),
    emergencyNotes: z
      .string()
      .max(1000)
      .nullable()
      .optional()
      .describe("Additional emergency notes (allergies, medical conditions)."),
    meta: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        "JSON meta fields to merge with existing meta (e.g. f3_name_origin, my_f3_why). Top-level strava_* keys are rejected with BAD_REQUEST.",
      ),
  })
  .describe("Whitelisted profile fields the user can update.");

const meRoleSchema = z.object({
  roleId: z.number().int().min(1),
  orgId: z.number().int().min(1),
  orgName: z.string(),
  roleName: z.enum(UserRole),
});

const mePositionSchema = z.object({
  positionId: z.number().int().min(1),
  orgId: z.number().int().min(1),
  positionName: z.string(),
  orgName: z.string(),
});

const meProfileSchema = z.object({
  id: z.number().int().min(1),
  f3Name: z.string().nullable(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  email: z.string(),
  emailVerified: z.string().nullable(),
  phone: z.string().nullable(),
  homeRegionId: z.number().int().min(1).nullable(),
  avatarUrl: z.string().nullable(),
  meta: z
    .record(z.string(), z.unknown())
    .nullable()
    .describe("Profile metadata excluding top-level strava_* keys."),
  emergencyContact: z.string().nullable(),
  emergencyPhone: z.string().nullable(),
  emergencyNotes: z.string().nullable(),
  status: z.enum(["active", "inactive"]),
  created: z.string(),
  updated: z.string(),
  roles: z.array(meRoleSchema),
  positions: z.array(mePositionSchema),
});

/** Hard cap on rows returned by me.users; a dropdown never needs more. */
export const MAX_USERS_RESULTS = 100;

const meUsersListItemSchema = z.object({
  id: z.number().int().min(1),
  f3Name: z.string().nullable(),
  homeRegionId: z.number().int().min(1).nullable(),
  homeRegionName: z.string().nullable(),
  status: z.enum(["active", "inactive"]),
});

/** Fetch the full profile (user + roles + positions) for the given userId. */
async function fetchFullProfile(db: AppDb, userId: number) {
  const [user] = await db
    .select({
      id: schema.users.id,
      f3Name: schema.users.f3Name,
      firstName: schema.users.firstName,
      lastName: schema.users.lastName,
      email: schema.users.email,
      emailVerified: schema.users.emailVerified,
      phone: schema.users.phone,
      homeRegionId: schema.users.homeRegionId,
      avatarUrl: schema.users.avatarUrl,
      meta: schema.users.meta,
      emergencyContact: schema.users.emergencyContact,
      emergencyPhone: schema.users.emergencyPhone,
      emergencyNotes: schema.users.emergencyNotes,
      status: schema.users.status,
      created: storedTimestampText(schema.users.created),
      updated: storedTimestampText(schema.users.updated),
    })
    .from(schema.users)
    .where(eq(schema.users.id, userId));

  if (!user) {
    throw new ORPCError("NOT_FOUND", { message: "User not found" });
  }

  const [roles, positions] = await Promise.all([
    db
      .select({
        roleId: schema.rolesXUsersXOrg.roleId,
        orgId: schema.rolesXUsersXOrg.orgId,
        orgName: schema.orgs.name,
        roleName: schema.roles.name,
      })
      .from(schema.rolesXUsersXOrg)
      .innerJoin(schema.orgs, eq(schema.orgs.id, schema.rolesXUsersXOrg.orgId))
      .innerJoin(
        schema.roles,
        eq(schema.roles.id, schema.rolesXUsersXOrg.roleId),
      )
      .where(eq(schema.rolesXUsersXOrg.userId, userId))
      .orderBy(asc(schema.orgs.name), asc(schema.roles.name)),
    db
      .select({
        positionId: schema.positionsXOrgsXUsers.positionId,
        orgId: schema.positionsXOrgsXUsers.orgId,
        positionName: schema.positions.name,
        orgName: schema.orgs.name,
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
        schema.orgs,
        eq(schema.orgs.id, schema.positionsXOrgsXUsers.orgId),
      )
      .where(eq(schema.positionsXOrgsXUsers.userId, userId))
      .orderBy(asc(schema.orgs.name), asc(schema.positions.name)),
  ]);

  return {
    ...user,
    meta: stripStravaMetadata(user.meta) ?? null,
    roles,
    positions,
  };
}

export const meRouter = {
  /**
   * Get the authenticated user's own profile with PII, roles, and positions.
   */
  profile: personalUserProcedure
    .route({
      method: "GET",
      path: "/profile",
      tags: ["Me"],
      summary: "Get own profile",
      description:
        "Return the authenticated user's full profile including PII, roles, and position assignments in a single call.",
    })
    .output(
      z.object({
        user: meProfileSchema,
      }),
    )
    .handler(async ({ context: ctx }) => {
      const user = await fetchFullProfile(ctx.db, ctx.session!.id);
      return { user };
    }),

  /**
   * The authenticated user's own year in review. There is no user id to
   * pass: a man can only ever read his own.
   */
  breakdown: personalUserProcedure
    .route({
      method: "GET",
      path: "/breakdown",
      tags: ["Me"],
      summary: "Get own Beatdown Breakdown",
      description:
        "Return the authenticated user's own year in review: posts, Qs, where and with whom, worked out from actual attendance in a single call. Pass `through` to get the year as it stood on an earlier date, for a like-for-like comparison with another year. Needs a user session or an Auth access token: API keys are refused, including a key acting for a user.",
    })
    .input(breakdownInputSchema)
    .output(
      z.object({
        breakdown: breakdownSchema.describe(
          "The authenticated user's Beatdown Breakdown for the year asked for.",
        ),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const breakdown = await fetchBreakdown(
        ctx.db,
        ctx.session!.id,
        input.year,
        breakdownAsOf(input.year, input.through),
      );
      return { breakdown };
    }),

  /**
   * Update the authenticated user's own profile.
   * Only whitelisted fields can be changed. Roles cannot be self-assigned.
   */
  updateProfile: personalUserProcedure
    .meta({ actsForUser: true })
    .input(profileUpdateSchema)
    .route({
      method: "PATCH",
      path: "/profile",
      tags: ["Me"],
      summary: "Update own profile",
      description:
        "Update the authenticated user's profile fields. Only whitelisted fields are accepted. Returns the full updated profile. " +
        "A changed, non-null homeRegionId must be an active region whose ancestors are all active: a missing org returns NOT_FOUND, " +
        "any other org returns BAD_REQUEST, and a hierarchy change during the save returns CONFLICT; the whole update is then rejected. " +
        "An unchanged homeRegionId is not re-checked. Accepts calls made on behalf of a user by an API key whose act-for-users grant is on F3 Nation.",
    })
    .output(
      z.object({
        user: meProfileSchema,
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const userId = ctx.session!.id;

      // Build the update set from provided fields
      const { meta: metaInput, ...directFields } = input;
      rejectStravaMetadata(metaInput);

      const updateSet: Record<string, unknown> = { ...directFields };

      // Merge meta atomically at the SQL layer to avoid lost-update races
      // between concurrent PATCH /profile calls (e.g. avatar upload + form
      // submit). Read-modify-write would let the second writer overwrite the
      // first writer's merge. Postgres `jsonb ||` is a single-statement
      // shallow merge that matches the JS `{ ...existing, ...input }`
      // semantics the tests assert on. `users.meta` is `jsonb`, so the
      // column needs no cast; the incoming text literal is cast to jsonb.
      if (metaInput !== undefined) {
        updateSet.meta = sql`(COALESCE(${schema.users.meta}, '{}'::jsonb) || ${JSON.stringify(metaInput)}::jsonb)`;
      }

      // Only update if there's something to set
      if (Object.keys(updateSet).length > 0) {
        try {
          await ctx.db.transaction(async (tx) => {
            const transactionDb = tx as unknown as AppDb;
            const [existing] = await transactionDb
              .select({ homeRegionId: schema.users.homeRegionId })
              .from(schema.users)
              .where(eq(schema.users.id, userId))
              .for("update");
            if (!existing) {
              throw new ORPCError("NOT_FOUND", { message: "User not found" });
            }
            // An unchanged region skips validation, so a member homed in a
            // region that has since gone inactive can still save the rest.
            const newHomeRegionId = directFields.homeRegionId;
            if (
              newHomeRegionId != null &&
              newHomeRegionId !== existing.homeRegionId
            ) {
              await lockHomeRegion(transactionDb, newHomeRegionId);
            }
            await transactionDb
              .update(schema.users)
              .set(updateSet)
              .where(eq(schema.users.id, userId));
          });
        } catch (error) {
          if (error instanceof ORPCError) throw error;
          if (["40P01", "55P03"].includes(getPgError(error)?.code ?? "")) {
            throw new ORPCError("CONFLICT", {
              message:
                "The profile or home region changed concurrently. Reload and try again.",
            });
          }
          // The raw error carries the bound profile values, so only its SQLSTATE is logged.
          logError("api.me.update_profile_tx_failed", {
            userId,
            code: getPgError(error)?.code,
          });
          throw new ORPCError("INTERNAL_SERVER_ERROR", {
            message: "Unable to save profile",
          });
        }
      }

      const user = await fetchFullProfile(ctx.db, userId);
      return { user };
    }),

  preferences: personalUserProcedure
    .meta({ actsForUser: true })
    .route({
      method: "GET",
      path: "/preferences",
      tags: ["Me"],
      summary: "Get own preferences",
      description:
        "Return the authenticated user's preferences, with the default for anything they never set. " +
        "Accepts calls made on behalf of a user by an API key whose act-for-users grant is on F3 Nation.",
    })
    .output(z.object({ preferences: preferencesSchema }))
    .handler(async ({ context: ctx }) => ({
      preferences: await readPreferences(ctx.db, ctx.session!.id),
    })),

  setPreference: personalUserProcedure
    .meta({ actsForUser: true })
    .input(preferenceInputSchema)
    .route({
      method: "PUT",
      path: "/preferences/{key}",
      tags: ["Me"],
      summary: "Set one of your own preferences",
      description:
        "Save one preference of the authenticated user and return them all. Repeating it changes nothing. A value of the wrong shape returns BAD_REQUEST. " +
        "Accepts calls made on behalf of a user by an API key whose act-for-users grant is on F3 Nation.",
    })
    .output(z.object({ preferences: preferencesSchema }))
    .handler(async ({ context: ctx, input }) => {
      await savePreference(ctx.db, ctx.session!.id, input);
      return { preferences: await readPreferences(ctx.db, ctx.session!.id) };
    }),

  /**
   * List every region, so a saved home region that can no longer be chosen
   * still has a name to show. Restrict new choices with isHomeRegionEligible,
   * not isActive: an active region under an inactive ancestor is refused on save.
   */
  regions: protectedProcedure
    .route({
      method: "GET",
      path: "/regions",
      tags: ["Me"],
      summary: "List regions",
      description:
        "Return all regions so a saved choice stays visible. Offer only eligible regions for a new home region.",
    })
    .output(
      z.object({
        orgs: z
          .array(
            z.object({
              id: z.number().int().min(1).describe("Region organization ID."),
              name: z.string().describe("Region name."),
              isActive: z
                .boolean()
                .describe("Whether the region itself is active."),
              isHomeRegionEligible: z
                .boolean()
                .describe(
                  "Whether the region has a complete, active path to a root within the home region depth limit.",
                ),
            }),
          )
          .describe(
            "Every region in name order, including ones not eligible as a new home region.",
          ),
      }),
    )
    .handler(async ({ context: ctx }) => {
      // Walk only region ancestry. A cycle or truncated path never reaches
      // a root, so it cannot qualify even if every visited row is active.
      const eligible = sql`(
        WITH RECURSIVE active_path(region_id, parent_id, depth) AS (
          SELECT id, parent_id, 0 FROM ${schema.orgs} WHERE org_type = 'region' AND is_active
          UNION ALL
          SELECT active_path.region_id, parent.parent_id, active_path.depth + 1
          FROM active_path JOIN ${schema.orgs} AS parent ON parent.id = active_path.parent_id
          WHERE parent.is_active AND active_path.depth < ${ORG_TREE_MAX_DEPTH}
        )
        SELECT region_id AS id FROM active_path WHERE parent_id IS NULL
      ) AS eligible`;
      const regions = await ctx.db
        .select({
          id: schema.orgs.id,
          name: schema.orgs.name,
          isActive: schema.orgs.isActive,
          isHomeRegionEligible: sql<boolean>`eligible.id IS NOT NULL`,
        })
        .from(schema.orgs)
        .leftJoin(eligible, sql`eligible.id = ${schema.orgs.id}`)
        .where(eq(schema.orgs.orgType, "region"))
        .orderBy(asc(schema.orgs.name));

      return { orgs: regions };
    }),

  /**
   * Remove the authenticated user from a specific position assignment.
   */
  deletePosition: personalUserProcedure
    .input(
      z
        .object({
          orgId: z
            .number()
            .int()
            .min(1)
            .describe("The org ID of the position assignment to remove."),
          positionId: z
            .number()
            .int()
            .min(1)
            .describe("The position ID to remove the user from."),
        })
        .describe("Identifies which position assignment to delete."),
    )
    .route({
      method: "DELETE",
      path: "/positions",
      tags: ["Me"],
      summary: "Remove own position assignment",
      description:
        "Remove the authenticated user from a specific position at a specific org.",
    })
    .output(
      z.object({
        success: z.boolean(),
        found: z.boolean(),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const userId = ctx.session!.id;

      const deleted = await ctx.db
        .delete(schema.positionsXOrgsXUsers)
        .where(
          and(
            eq(schema.positionsXOrgsXUsers.positionId, input.positionId),
            eq(schema.positionsXOrgsXUsers.orgId, input.orgId),
            eq(schema.positionsXOrgsXUsers.userId, userId),
          ),
        )
        .returning({
          positionId: schema.positionsXOrgsXUsers.positionId,
        });

      return { success: true, found: deleted.length > 0 };
    }),

  /**
   * Remove the authenticated user from a specific role at an org.
   */
  deleteRole: personalUserProcedure
    .input(
      z
        .object({
          orgId: z
            .number()
            .int()
            .min(1)
            .describe("The org ID of the role assignment to remove."),
          roleId: z
            .number()
            .int()
            .min(1)
            .describe("The role ID to remove the user from."),
        })
        .describe("Identifies which role assignment to delete."),
    )
    .route({
      method: "DELETE",
      path: "/roles",
      tags: ["Me"],
      summary: "Remove own role assignment",
      description:
        "Remove the authenticated user from a specific role at a specific org.",
    })
    .output(
      z.object({
        success: z.boolean(),
        found: z.boolean(),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const userId = ctx.session!.id;

      const deleted = await ctx.db
        .delete(schema.rolesXUsersXOrg)
        .where(
          and(
            eq(schema.rolesXUsersXOrg.userId, userId),
            eq(schema.rolesXUsersXOrg.orgId, input.orgId),
            eq(schema.rolesXUsersXOrg.roleId, input.roleId),
          ),
        )
        .returning({ userId: schema.rolesXUsersXOrg.userId });

      return { success: true, found: deleted.length > 0 };
    }),

  /**
   * List users for the "Who Brought You?" dropdown.
   * Requires either userId (to resolve a specific user) or searchTerm (≥2 characters); results are capped at MAX_USERS_RESULTS rows.
   */
  users: protectedProcedure
    .input(
      z
        .object({
          userId: z.coerce
            .number()
            .int()
            .min(1)
            .optional()
            .describe("When provided, returns only the matching user ID."),
          searchTerm: z
            .string()
            .min(2)
            .optional()
            .describe(
              "Search term for filtering users by f3Name. Case-insensitive partial match.",
            ),
        })
        .refine((v) => v.userId !== undefined || v.searchTerm !== undefined, {
          error: "Provide userId or searchTerm",
        }),
    )
    .route({
      method: "GET",
      path: "/users",
      tags: ["Me"],
      summary: "List users for dropdown",
      description:
        "Return a lightweight user list for the 'Who Brought You?' dropdown. " +
        "Requires userId to resolve a specific user, or searchTerm (≥2 characters) to search all users. " +
        `Results are capped at ${MAX_USERS_RESULTS} rows.`,
    })
    .output(
      z.object({
        users: z.array(meUsersListItemSchema),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const { userId, searchTerm } = input;

      const conditions = [];
      if (userId) {
        conditions.push(eq(schema.users.id, userId));
      }
      if (searchTerm) {
        conditions.push(ilike(schema.users.f3Name, `%${searchTerm}%`));
      }

      const rows = await ctx.db
        .select({
          id: schema.users.id,
          f3Name: schema.users.f3Name,
          homeRegionId: schema.users.homeRegionId,
          homeRegionName: sql<string | null>`${schema.orgs.name}`,
          status: schema.users.status,
        })
        .from(schema.users)
        .leftJoin(schema.orgs, eq(schema.orgs.id, schema.users.homeRegionId))
        .where(and(...conditions))
        .orderBy(asc(schema.users.f3Name), asc(schema.users.id))
        .limit(MAX_USERS_RESULTS);

      return { users: rows };
    }),
};
