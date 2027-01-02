import { ORPCError } from "@orpc/server";
import { z } from "zod";

import { and, asc, eq, inArray, schema, sql } from "@acme/db";
import type { OrgType } from "@acme/shared/app/enums";
import { websiteUrlSchema } from "@acme/validators";

import { isOrgInDelegationScope } from "../acting-user";
import { logError } from "../logger";
import type { Context } from "../shared";
import { getPgError } from "./user";

const MAX_ID = 2_147_483_647;

const idSchema = z.number().int().min(1).max(MAX_ID);

/** Coerced because it comes from the URL as text. */
export const regionIdSchema = z.coerce
  .number()
  .int()
  .min(1)
  .max(MAX_ID)
  .describe("The region's organization ID");

/** Keeps the lists far below Postgres' limit on bind parameters. */
const MAX_LISTED_USERS = 1000;

const userIdsSchema = z.array(idSchema).max(MAX_LISTED_USERS);

const optionalText = (description: string) =>
  z
    .string()
    .trim()
    .transform((value) => value || null)
    .nullable()
    .optional()
    .describe(`${description} Null or blank clears it; omit it to keep it.`);

export const regionDetailsInputSchema = z.object({
  id: regionIdSchema,
  name: z.string().trim().min(1).optional().describe("Region name"),
  description: optionalText("Region description."),
  website: websiteUrlSchema
    .nullable()
    .optional()
    .describe(
      "Region website, an http or https URL. Null or blank clears it; omit it to keep it.",
    ),
  email: z
    .string()
    .trim()
    .transform((value) => value || null)
    .pipe(z.email().nullable())
    .nullable()
    .optional()
    .describe(
      "Region email address. Null or blank clears it; omit it to keep it.",
    ),
  twitter: optionalText("Region Twitter link or handle, as typed."),
  facebook: optionalText("Region Facebook link or name, as typed."),
  instagram: optionalText("Region Instagram link or handle, as typed."),
  logoUrl: z
    .url({ protocol: /^https?$/ })
    .optional()
    .describe("URL of an already uploaded logo. Omit it to keep the logo."),
  meta: z
    .strictObject({
      region_default_pv_filters: z
        .string()
        .min(1)
        .describe("Query string of the region's default PAX Vault filters"),
    })
    .optional()
    .describe(
      "Region metadata to set. Other stored keys stay as they are, and any other key is refused.",
    ),
  admins: z
    .object({
      managedUserIds: userIdsSchema.describe(
        "User IDs whose admin role this call decides. Everyone else's is left alone.",
      ),
      adminUserIds: userIdsSchema.describe(
        "Which of managedUserIds should be admins of the region; the rest stop being admins of it",
      ),
    })
    .refine(
      ({ managedUserIds, adminUserIds }) => {
        const managed = new Set(managedUserIds);
        return adminUserIds.every((id) => managed.has(id));
      },
      {
        path: ["adminUserIds"],
        error: "Every adminUserIds entry must also be in managedUserIds",
      },
    )
    .optional()
    .describe(
      "Changes to who holds the admin role on the region itself. Omit it to keep the list.",
    ),
});

export type RegionDetailsInput = z.infer<typeof regionDetailsInputSchema>;

type Tx = Parameters<Parameters<Context["db"]["transaction"]>[0]>[0];

const regionAdminIds = async (tx: Tx, regionId: number, adminRoleId: number) =>
  (
    await tx
      .select({ userId: schema.rolesXUsersXOrg.userId })
      .from(schema.rolesXUsersXOrg)
      .where(
        and(
          eq(schema.rolesXUsersXOrg.orgId, regionId),
          eq(schema.rolesXUsersXOrg.roleId, adminRoleId),
        ),
      )
      .orderBy(asc(schema.rolesXUsersXOrg.userId))
  ).map(({ userId }) => userId);

const getAdminRoleId = async (tx: Tx): Promise<number> => {
  const [adminRole] = await tx
    .select({ id: schema.roles.id })
    .from(schema.roles)
    .where(eq(schema.roles.name, "admin"))
    .orderBy(asc(schema.roles.id))
    .limit(1);
  if (!adminRole) {
    throw new ORPCError("INTERNAL_SERVER_ERROR", {
      message: "The admin role is missing",
    });
  }
  return adminRole.id;
};

/** Writes only the difference, so history shows who really gained or lost the role. */
const saveAdmins = async (
  tx: Tx,
  regionId: number,
  adminRoleId: number,
  admins: NonNullable<RegionDetailsInput["admins"]>,
) => {
  const wanted = new Set(admins.adminUserIds);
  const current = new Set(await regionAdminIds(tx, regionId, adminRoleId));
  const toAdd = [...wanted].filter((id) => !current.has(id));
  const toRemove = admins.managedUserIds.filter(
    (id) => current.has(id) && !wanted.has(id),
  );

  if (toAdd.length > 0) {
    // Only new admins are checked, so someone who became inactive while an
    // admin doesn't block every later save. The lock keeps their accounts
    // active until this save commits. It is taken before writing any role
    // because a user edit locks the user first and then changes their roles,
    // and the opposite order could deadlock with it.
    const active = await tx
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(
        and(inArray(schema.users.id, toAdd), eq(schema.users.status, "active")),
      )
      .orderBy(asc(schema.users.id))
      .for("share");
    if (active.length < toAdd.length) {
      throw new ORPCError("BAD_REQUEST", {
        message: "One of the chosen admins doesn't have an active F3 account",
      });
    }
  }
  if (toRemove.length > 0) {
    await tx
      .delete(schema.rolesXUsersXOrg)
      .where(
        and(
          eq(schema.rolesXUsersXOrg.orgId, regionId),
          eq(schema.rolesXUsersXOrg.roleId, adminRoleId),
          inArray(schema.rolesXUsersXOrg.userId, toRemove),
        ),
      );
  }
  if (toAdd.length > 0) {
    // One of them may have been made an admin elsewhere since the list was read.
    await tx
      .insert(schema.rolesXUsersXOrg)
      .values(
        toAdd.map((userId) => ({
          userId,
          orgId: regionId,
          roleId: adminRoleId,
        })),
      )
      .onConflictDoNothing();
  }
};

/**
 * Runs `change` in a transaction that holds the region's row, and turns a
 * database error into a typed one. `failed` is what is logged and reported for
 * an error that isn't another change getting in the way.
 */
const withLockedRegion = async <T>(
  ctx: Context,
  regionId: number,
  failed: { event: string; message: string },
  change: (tx: Tx, region: { orgType: OrgType }) => Promise<T>,
): Promise<T> => {
  try {
    return await ctx.db.transaction(async (tx) => {
      // Callers stop waiting for a response after a few seconds, so a save that
      // waited longer could be stored after it was reported as failed. The
      // limit applies to each lock, not to the whole save.
      await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
      const [region] = await tx
        .select({ orgType: schema.orgs.orgType })
        .from(schema.orgs)
        .where(eq(schema.orgs.id, regionId))
        // Blocks other edits of the region but not role grants on it: waiting
        // for those could deadlock with an edit of a user being made an admin.
        .for("no key update");
      if (!region) {
        throw new ORPCError("NOT_FOUND", { message: "Region not found" });
      }
      return await change(tx, region);
    });
  } catch (error) {
    if (error instanceof ORPCError) throw error;
    const code = getPgError(error)?.code;
    // A member changing their home region locks these rows in the opposite order.
    if (["40P01", "55P03"].includes(code ?? "")) {
      throw new ORPCError("CONFLICT", {
        message:
          "The region or a chosen admin changed at the same time. Please try again.",
      });
    }
    // The raw error can carry the email being saved, so only its SQLSTATE is logged.
    logError(failed.event, { orgId: regionId, code });
    throw new ORPCError("INTERNAL_SERVER_ERROR", { message: failed.message });
  }
};

const assertIsRegion = ({ orgType }: { orgType: OrgType }) => {
  if (orgType !== "region") {
    throw new ORPCError("BAD_REQUEST", {
      message: "This organization is not a region",
    });
  }
};

/**
 * Saves a region's details and, when sent, the admin role of the users the
 * caller manages. Everything is stored or nothing is.
 */
export const saveRegionDetails = async (
  ctx: Context & {
    assertPermissionsOnOrg: (
      orgId: number,
      executor: Pick<Context["db"], "execute">,
    ) => Promise<void>;
  },
  { id, meta, admins, ...details }: RegionDetailsInput,
) => {
  // This can give and take away the admin role, so a person must be asking.
  // An API key acting as itself has no one to name in history.
  if (ctx.session?.apiKey && !ctx.session.delegation) {
    throw new ORPCError("UNAUTHORIZED", {
      message: "Region details can only be saved by or on behalf of a person",
    });
  }

  return withLockedRegion(
    ctx,
    id,
    {
      event: "api.org.save_region_details_failed",
      message: "Unable to save the region",
    },
    async (tx, region) => {
      await ctx.assertPermissionsOnOrg(id, tx);
      assertIsRegion(region);

      const changes = {
        ...details,
        // A stored JSON null is not SQL NULL, and `||` would make an array of it.
        ...(meta && {
          meta: sql`(CASE WHEN jsonb_typeof(${schema.orgs.meta}) = 'object'
            THEN ${schema.orgs.meta} ELSE '{}'::jsonb END) || ${JSON.stringify(meta)}::jsonb`,
        }),
      };
      if (
        Object.values<unknown>(changes).some((value) => value !== undefined)
      ) {
        await tx.update(schema.orgs).set(changes).where(eq(schema.orgs.id, id));
      }

      const adminRoleId = await getAdminRoleId(tx);
      if (admins) await saveAdmins(tx, id, adminRoleId, admins);

      const [org] = await tx
        .select()
        .from(schema.orgs)
        .where(eq(schema.orgs.id, id));
      return {
        org: org!,
        adminUserIds: await regionAdminIds(tx, id, adminRoleId),
      };
    },
  );
};

/** Whether the user's linked Slack account is in a workspace connected to the region. */
const isInConnectedWorkspace = async (
  tx: Tx,
  userId: number,
  regionId: number,
) => {
  const [membership] = await tx
    .select({ id: schema.slackUsers.id })
    .from(schema.slackUsers)
    .innerJoin(
      schema.slackSpaces,
      eq(schema.slackSpaces.teamId, schema.slackUsers.slackTeamId),
    )
    .innerJoin(
      schema.orgsXSlackSpaces,
      eq(schema.orgsXSlackSpaces.slackSpaceId, schema.slackSpaces.id),
    )
    .where(
      and(
        eq(schema.slackUsers.userId, userId),
        eq(schema.orgsXSlackSpaces.orgId, regionId),
      ),
    )
    .limit(1);
  return membership !== undefined;
};

/**
 * Makes the acting user the admin of a region that has none. The one way to get
 * a role without someone who may give it: the region's connection to the
 * member's workspace was approved, and nobody in the region could give it.
 */
export const claimFirstAdmin = async (ctx: Context, regionId: number) => {
  const { session } = ctx;
  if (!session?.delegation) {
    throw new ORPCError("UNAUTHORIZED", {
      message: "A region's first admin can only be set on behalf of a person",
    });
  }
  const userId = Number(session.id);

  return withLockedRegion(
    ctx,
    regionId,
    {
      event: "api.org.claim_first_admin_failed",
      message: "Unable to set the region's first admin",
    },
    async (tx, region) => {
      // No role is checked here, so nothing else applies the delegation's scope.
      if (!(await isOrgInDelegationScope({ session, db: tx }, regionId))) {
        throw new ORPCError("UNAUTHORIZED", {
          message: "This API key may not act for users on this region",
        });
      }
      assertIsRegion(region);
      if (!(await isInConnectedWorkspace(tx, userId, regionId))) {
        throw new ORPCError("UNAUTHORIZED", {
          message:
            "Only a member of a Slack workspace connected to the region can become its first admin",
        });
      }

      const adminRoleId = await getAdminRoleId(tx);
      const current = await regionAdminIds(tx, regionId, adminRoleId);
      if (current.includes(userId)) return { adminUserIds: current };
      if (current.length > 0) {
        throw new ORPCError("CONFLICT", {
          message: "This region already has an admin",
        });
      }
      await saveAdmins(tx, regionId, adminRoleId, {
        managedUserIds: [userId],
        adminUserIds: [userId],
      });
      return { adminUserIds: await regionAdminIds(tx, regionId, adminRoleId) };
    },
  );
};
