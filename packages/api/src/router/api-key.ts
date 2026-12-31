import { ORPCError } from "@orpc/server";
import { randomBytes } from "crypto";
import { z } from "zod";

import { and, desc, eq, gt, inArray, isNull, or, schema, sql } from "@acme/db";

import { UserRole } from "@acme/shared/app/enums";
import { queryBooleanSchema } from "@acme/shared/app/functions";
import { isServiceRole } from "@acme/shared/app/permissions";
import { isNationAdminFromSession } from "@acme/shared/app/role-checks";

import { ACT_FOR_USERS_ROLE } from "../acting-user";
import {
  assertServiceRoleOrg,
  getOrCreateServiceRoleId,
  grantServiceRole,
  revokeServiceRole,
} from "../lib/service-role-grant";
import { checkHasRolesOnOrgs } from "../check-has-role-on-org";
import { getDescendantOrgIds } from "../get-descendant-org-ids";
import { logError, logInfo, logWarn } from "../logger";
import type { Context } from "../shared";
import { userSessionAdminProcedure } from "../shared";

/** The one service role a key can be created with, so the award job's key can hold it alone. */
const ACHIEVEMENT_AWARDS_ROLE = "achievement_awards";

const createApiKeySchema = z.object({
  name: z.string().min(1, { error: "Name is required" }),
  description: z.string().optional(),
  ownerId: z.number().optional(),
  ownerEmail: z.email().optional(),
  roles: z
    .object({
      orgId: z.number(),
      roleName: z.enum(["editor", "admin", ACHIEVEMENT_AWARDS_ROLE]),
    })
    .array()
    .min(1, { error: "An API key needs at least one role" }),
  expiresAt: z.iso.datetime().nullable().optional(),
});

const revokeApiKeySchema = z.object({
  id: z.coerce.number(),
  revoke: queryBooleanSchema.optional(),
});

const idSchema = z.coerce.number().int().min(1).max(2_147_483_647);

const actForUsersSchema = z.object({
  id: idSchema.describe("The unique identifier of the API key"),
  orgId: idSchema.describe(
    "The organization the key may act for users at or under",
  ),
});

const serviceRoleGrantSchema = z.object({
  id: idSchema.describe("The unique identifier of the API key"),
  orgId: idSchema.describe(
    "F3 Nation organization ID; no other organization is accepted",
  ),
});

const actForUsersOutputSchema = z.object({
  apiKeyId: z.number().describe("API key ID"),
  orgId: z.number().describe("Organization the grant is on"),
});

/** Only a nation admin may change a key's act-for-users or service role grants. */
const assertNationAdmin = (ctx: Context) => {
  if (!isNationAdminFromSession(ctx.session)) {
    throw new ORPCError("UNAUTHORIZED", {
      message: "Only an F3 Nation admin can change this API key grant",
    });
  }
};

const assertKeyAndOrgExist = async (
  ctx: Context,
  { id, orgId }: { id: number; orgId: number },
) => {
  const [[apiKey], [org]] = await Promise.all([
    ctx.db
      .select({ id: schema.apiKeys.id })
      .from(schema.apiKeys)
      .where(eq(schema.apiKeys.id, id)),
    ctx.db
      .select({ id: schema.orgs.id, isActive: schema.orgs.isActive })
      .from(schema.orgs)
      .where(eq(schema.orgs.id, orgId)),
  ]);
  if (!apiKey)
    throw new ORPCError("NOT_FOUND", { message: "API key not found" });
  if (!org)
    throw new ORPCError("NOT_FOUND", { message: "Organization not found" });
  if (!org.isActive)
    throw new ORPCError("BAD_REQUEST", { message: "Organization is inactive" });
};

const isUniqueError = (error: unknown) =>
  Boolean(
    typeof error === "object" &&
    error &&
    "code" in error &&
    (error as { code?: string }).code === "23505",
  );

const buildApiKey = () => `f3_${randomBytes(24).toString("hex")}`;

// Everything but the secret. Only `create` may return `key`.
const apiKeyMetadataColumns = {
  id: schema.apiKeys.id,
  name: schema.apiKeys.name,
  description: schema.apiKeys.description,
  ownerId: schema.apiKeys.ownerId,
  revokedAt: schema.apiKeys.revokedAt,
  lastUsedAt: schema.apiKeys.lastUsedAt,
  expiresAt: schema.apiKeys.expiresAt,
  created: schema.apiKeys.created,
  updated: schema.apiKeys.updated,
};

const apiKeyFieldsSchema = z.object({
  id: z.number().describe("API key ID"),
  name: z.string().describe("API key name"),
  description: z.string().nullable().describe("API key description"),
  ownerId: z.number().nullable().describe("Owner user ID"),
  revokedAt: z.string().nullable().describe("Date the API key was revoked"),
  lastUsedAt: z.string().nullable().describe("Date the API key was last used"),
  expiresAt: z.string().nullable().describe("Date the API key expires"),
  created: z.string().describe("Date the API key was created"),
  updated: z.string().describe("Date the API key was last updated"),
});

const apiKeyOutputSchema = apiKeyFieldsSchema.nullable().describe("API key");

interface ManageableKey {
  ownerId: number | null;
  roleOrgIds: number[];
  /** Holds an act-for-users grant, which only a nation admin decides. */
  actsForUsers: boolean;
}

/**
 * Decides which API keys the caller may see and manage. Nation admins manage
 * every key. Otherwise a key is manageable when the caller is admin on (or
 * above) every org the key holds a role on, or, for a key with no roles, when
 * the signed-in user owns it.
 *
 * Owners always see their own keys and may revoke them, even when the key
 * holds roles beyond the owner's (after a demotion, or a grant made directly
 * in the database). Restoring or purging such a key still needs full scope:
 * restore would hand the owner back roles they no longer hold.
 *
 * Ownership never counts for API-key sessions: a key acts only through its own
 * roles, never as the user who owns it.
 *
 * Only a nation admin manages a key that may act for users, as only one may
 * grant that role: restoring such a key would turn delegation back on. Its
 * owner may still revoke it.
 */
const getApiKeyAccess = async (
  ctx: Context,
): Promise<{
  canManage: (key: ManageableKey) => boolean;
  owns: (key: ManageableKey) => boolean;
}> => {
  const session = ctx.session;
  const ownerId = session && !session.apiKey ? session.id : null;
  const owns = (key: ManageableKey) =>
    ownerId != null && key.ownerId === ownerId;

  if (isNationAdminFromSession(session)) {
    return { canManage: () => true, owns };
  }

  const adminRootOrgIds = [
    ...new Set(
      (session?.roles ?? [])
        .filter((r) => r.roleName === "admin")
        .map((r) => r.orgId),
    ),
  ];
  const adminOrgIds = new Set(
    await getDescendantOrgIds(ctx.db, adminRootOrgIds),
  );

  return {
    canManage: (key) =>
      !key.actsForUsers &&
      (key.roleOrgIds.length > 0
        ? key.roleOrgIds.every((orgId) => adminOrgIds.has(orgId))
        : owns(key)),
    owns,
  };
};

/**
 * Out-of-scope keys are reported as NOT_FOUND so their ids can't be probed.
 * An owner who lacks full scope gets FORBIDDEN unless `ownerMayAct`.
 */
const assertCanManageKey = async (
  ctx: Context,
  apiKeyId: number,
  { ownerMayAct = false } = {},
) => {
  const [[apiKey], roles, { canManage, owns }] = await Promise.all([
    ctx.db
      .select({ ownerId: schema.apiKeys.ownerId })
      .from(schema.apiKeys)
      .where(eq(schema.apiKeys.id, apiKeyId)),
    ctx.db
      .select({
        orgId: schema.rolesXApiKeysXOrg.orgId,
        roleName: schema.roles.name,
      })
      .from(schema.rolesXApiKeysXOrg)
      .innerJoin(
        schema.roles,
        eq(schema.roles.id, schema.rolesXApiKeysXOrg.roleId),
      )
      .where(eq(schema.rolesXApiKeysXOrg.apiKeyId, apiKeyId)),
    getApiKeyAccess(ctx),
  ]);
  if (!apiKey) throw new ORPCError("NOT_FOUND");

  const key = {
    ownerId: apiKey.ownerId,
    roleOrgIds: roles.map((r) => r.orgId),
    actsForUsers: roles.some((r) => r.roleName === ACT_FOR_USERS_ROLE),
  };
  const isOwner = owns(key);
  if (canManage(key) || (ownerMayAct && isOwner)) return;

  logWarn("api.api_key.manage_denied", {
    apiKeyId,
    userId: ctx.session?.id,
    viaApiKeyId: ctx.session?.apiKey?.id,
  });
  throw new ORPCError(isOwner ? "FORBIDDEN" : "NOT_FOUND");
};

export const apiKeyRouter = {
  list: userSessionAdminProcedure
    .route({
      method: "GET",
      path: "/",
      tags: ["api-key"],
      summary: "List API keys",
      description:
        "Retrieve the API keys the caller can manage, with their metadata, owner information, role assignments, and status. Nation admins see every key; other admins see keys whose every organization they administer, plus keys they own. `canManage` is false on an owned key that holds roles beyond the caller's own; the owner may revoke it but not restore or purge it.",
    })
    .output(
      z.object({
        apiKeys: z
          .array(
            apiKeyFieldsSchema.extend({
              ownerName: z.string().nullable().describe("Owner user name"),
              ownerEmail: z.email().nullable().describe("Owner user email"),
              keySignature: z
                .string()
                .describe("Last 4 characters of the API key"),
              roles: z
                .array(
                  z.object({
                    orgId: z.number().describe("Organization ID"),
                    orgName: z.string().describe("Organization name"),
                    roleName: z.enum(UserRole).describe("Role name"),
                  }),
                )
                .describe("Roles assigned to the API key"),
              orgIds: z.array(z.number()).describe("Organization IDs"),
              orgNames: z.array(z.string()).describe("Organization names"),
              canManage: z
                .boolean()
                .describe(
                  "Whether the caller may restore or purge this key. False means the caller only owns it and may only revoke it.",
                ),
            }),
          )
          .describe("List of API keys"),
      }),
    )
    .handler(async ({ context: ctx }) => {
      const isNationAdmin = isNationAdminFromSession(ctx.session);
      const { canManage, owns } = await getApiKeyAccess(ctx);

      const keyQuery = await ctx.db
        .select({
          ...apiKeyMetadataColumns,
          keySignature: sql<string>`right(${schema.apiKeys.key}, 4)`,
          ownerName: schema.users.f3Name,
          ownerEmail: schema.users.email,
        })
        .from(schema.apiKeys)
        .leftJoin(schema.users, eq(schema.users.id, schema.apiKeys.ownerId))
        .orderBy(desc(schema.apiKeys.created));

      const apiKeyIds = keyQuery.map((key) => key.id);
      const roleAssociations =
        apiKeyIds.length > 0
          ? await ctx.db
              .select({
                apiKeyId: schema.rolesXApiKeysXOrg.apiKeyId,
                orgId: schema.orgs.id,
                orgName: schema.orgs.name,
                isActive: schema.orgs.isActive,
                roleName: schema.roles.name,
              })
              .from(schema.rolesXApiKeysXOrg)
              .innerJoin(
                schema.orgs,
                eq(schema.orgs.id, schema.rolesXApiKeysXOrg.orgId),
              )
              .innerJoin(
                schema.roles,
                eq(schema.roles.id, schema.rolesXApiKeysXOrg.roleId),
              )
              .where(inArray(schema.rolesXApiKeysXOrg.apiKeyId, apiKeyIds))
          : [];

      const rolesByApiKeyId = new Map<number, typeof roleAssociations>();
      for (const assoc of roleAssociations) {
        if (!rolesByApiKeyId.has(assoc.apiKeyId)) {
          rolesByApiKeyId.set(assoc.apiKeyId, []);
        }
        rolesByApiKeyId.get(assoc.apiKeyId)?.push(assoc);
      }

      return {
        apiKeys: keyQuery.flatMap((key) => {
          const allRoles = rolesByApiKeyId.get(key.id) ?? [];
          const access = {
            ownerId: key.ownerId,
            roleOrgIds: allRoles.map((r) => r.orgId),
            actsForUsers: allRoles.some(
              (r) => r.roleName === ACT_FOR_USERS_ROLE,
            ),
          };
          const manageable = canManage(access);
          if (!manageable && !owns(access)) {
            return [];
          }
          // Roles on inactive orgs still count toward access above; they're
          // just not displayed.
          const roles = allRoles.filter((r) => r.isActive);
          return [
            {
              ...key,
              ownerEmail: isNationAdmin ? key.ownerEmail : null,
              roles: roles.map((r) => ({
                orgId: r.orgId,
                orgName: r.orgName,
                roleName: r.roleName,
              })),
              orgIds: roles.map((r) => r.orgId),
              orgNames: roles.map((r) => r.orgName),
              canManage: manageable,
            },
          ];
        }),
      };
    }),
  create: userSessionAdminProcedure
    .input(createApiKeySchema)
    .route({
      method: "POST",
      path: "/",
      tags: ["api-key"],
      summary: "Create API key",
      description:
        "Generate a new API key for programmatic access. The key needs at least one role on a specific organization: editor, admin, or achievement_awards, which is accepted only on F3 Nation. The caller must be admin on every organization assigned. Public reads need no key.",
    })
    .output(
      z.object({
        id: z.number().describe("API key ID"),
        key: z.string().describe("API key value"),
        name: z.string().describe("API key name"),
        description: z.string().nullable().describe("API key description"),
        ownerId: z.number().nullable().describe("Owner user ID"),
        revokedAt: z
          .string()
          .nullable()
          .describe("Date the API key was revoked"),
        lastUsedAt: z
          .string()
          .nullable()
          .describe("Date the API key was last used"),
        expiresAt: z.string().nullable().describe("Date the API key expires"),
        created: z.string().describe("Date the API key was created"),
        updated: z.string().describe("Date the API key was last updated"),
        secret: z
          .string()
          .describe("The full API key secret (only returned on creation)"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const { roles } = input;
      const expiresAt = input.expiresAt ?? null;
      for (const role of roles) {
        if (role.roleName === ACHIEVEMENT_AWARDS_ROLE) {
          assertServiceRoleOrg(role.roleName, role.orgId);
        }
      }

      // Check permissions for each org-role combination (one hierarchy query
      // per chunk of up to 10,000 orgs; the first denied role in request
      // order is reported).
      const permissionChecks = await checkHasRolesOnOrgs({
        session: ctx.session,
        db: ctx.db,
        checks: roles.map((role) => ({
          orgId: role.orgId,
          // Giving a service role takes admin; a caller never holds one.
          roleName: isServiceRole(role.roleName) ? "admin" : role.roleName,
        })),
      });
      const deniedIndex = permissionChecks.findIndex(
        (permissionCheck) => !permissionCheck.success,
      );
      const deniedRole = roles[deniedIndex];
      if (deniedRole) {
        throw new ORPCError("FORBIDDEN", {
          message: `You do not have permission to grant "${deniedRole.roleName}" role on organization ${deniedRole.orgId}`,
        });
      }

      // Callers may only create keys they can also manage.
      const { canManage } = await getApiKeyAccess(ctx);
      if (
        !canManage({
          ownerId: ctx.session?.id ?? null,
          roleOrgIds: roles.map((r) => r.orgId),
          // `create` can't grant act-for-users.
          actsForUsers: false,
        })
      ) {
        throw new ORPCError("FORBIDDEN", {
          message:
            "You can only create API keys for organizations you administer",
        });
      }

      const generatedKey = buildApiKey();
      try {
        const created = await ctx.db.transaction(async (tx) => {
          const [apiKey] = await tx
            .insert(schema.apiKeys)
            .values({
              key: generatedKey,
              name: input.name,
              description: input.description,
              ownerId: ctx.session?.id,
              expiresAt,
            })
            .returning();

          if (!apiKey) {
            throw new ORPCError("INTERNAL_SERVER_ERROR", {
              message: "Unable to generate unique API key",
            });
          }

          // Get role IDs for all unique role names
          const roleNames = [...new Set(roles.map((r) => r.roleName))];
          const roleRecords = await tx
            .select({ id: schema.roles.id, name: schema.roles.name })
            .from(schema.roles)
            .where(inArray(schema.roles.name, roleNames));

          const roleMap = new Map(roleRecords.map((r) => [r.name, r.id]));
          if (roleNames.includes(ACHIEVEMENT_AWARDS_ROLE)) {
            roleMap.set(
              ACHIEVEMENT_AWARDS_ROLE,
              await getOrCreateServiceRoleId(tx, ACHIEVEMENT_AWARDS_ROLE),
            );
          }

          // Insert org associations with roles
          await tx.insert(schema.rolesXApiKeysXOrg).values(
            roles.map((role) => {
              const roleId = roleMap.get(role.roleName);
              if (roleId == null) {
                throw new ORPCError("INTERNAL_SERVER_ERROR", {
                  message: `Role "${role.roleName}" not found`,
                });
              }
              return {
                roleId,
                apiKeyId: apiKey.id,
                orgId: role.orgId,
              };
            }),
          );

          return { ...apiKey, secret: generatedKey };
        });

        for (const role of roles) {
          if (role.roleName === ACHIEVEMENT_AWARDS_ROLE) {
            logInfo("api.api_key.achievement_awards_granted", {
              apiKeyId: created.id,
              orgId: role.orgId,
            });
          }
        }
        return created;
      } catch (error) {
        if (isUniqueError(error)) {
          throw new ORPCError("INTERNAL_SERVER_ERROR", {
            message: "Unable to generate unique API key. Please try again.",
          });
        }
        // An ORPCError raised inside the try (e.g. the missing-role lookup) is
        // already typed and client-safe, so it passes through untouched.
        if (error instanceof ORPCError) throw error;
        // Anything else is an unexpected DB/driver fault. Rethrowing it raw
        // lets oRPC mask it as an opaque 500 and lose the cause, so log the
        // original and surface a generic message that leaks no internals.
        logError("api.api_key.create_failed", { name: input.name }, error);
        throw new ORPCError("INTERNAL_SERVER_ERROR", {
          message: "Unable to create API key",
        });
      }
    }),
  revoke: userSessionAdminProcedure
    .input(revokeApiKeySchema)
    .route({
      method: "POST",
      path: "/{id}/revoke",
      tags: ["api-key"],
      summary: "Revoke API key",
      description:
        "Revoke an API key to prevent further use, or restore a previously revoked key. Revoked keys cannot be used to authenticate API requests. Owners may revoke their own keys; restoring is limited to keys the caller can manage.",
    })
    .output(z.object({ apiKey: apiKeyOutputSchema }))
    .handler(async ({ context: ctx, input }) => {
      // Revoking only removes access, so owners may do it on any key they own.
      await assertCanManageKey(ctx, input.id, {
        ownerMayAct: input.revoke !== false,
      });

      const timestamp =
        input.revoke === false
          ? null
          : sql`
        timezone('utc'::text, now())
      `;

      const [apiKey] = await ctx.db
        .update(schema.apiKeys)
        .set({
          revokedAt: timestamp,
          updated: sql`timezone('utc'::text, now())`,
        })
        .where(eq(schema.apiKeys.id, input.id))
        .returning(apiKeyMetadataColumns);

      if (!apiKey) {
        throw new ORPCError("NOT_FOUND");
      }

      return { apiKey };
    }),
  purge: userSessionAdminProcedure
    .input(
      z.object({
        id: z.coerce.number().describe("The unique identifier of the API key"),
      }),
    )
    .route({
      method: "DELETE",
      path: "/{id}/purge",
      tags: ["api-key"],
      summary: "Purge API key",
      description:
        "Permanently delete an API key and all associated role assignments. This action cannot be undone. Limited to keys the caller can manage.",
    })
    .output(z.object({ apiKey: apiKeyOutputSchema }))
    .handler(async ({ context: ctx, input }) => {
      await assertCanManageKey(ctx, input.id);

      const [apiKey] = await ctx.db
        .delete(schema.apiKeys)
        .where(eq(schema.apiKeys.id, input.id))
        .returning(apiKeyMetadataColumns);

      if (!apiKey) {
        throw new ORPCError("NOT_FOUND");
      }

      return { apiKey };
    }),
  validate: userSessionAdminProcedure
    .input(z.object({ key: z.string().describe("The API key to validate") }))
    .route({
      method: "POST",
      path: "/{key}/validate",
      tags: ["api-key"],
      summary: "Validate API key",
      description:
        "Check if an API key is valid, not revoked, and not expired. Returns true only if the key can be used for authentication.",
    })
    .output(
      z.object({
        isValid: z.boolean().describe("Whether the API key is valid"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const [apiKey] = await ctx.db
        .select({
          id: schema.apiKeys.id,
        })
        .from(schema.apiKeys)
        .where(
          and(
            eq(schema.apiKeys.key, input.key),
            isNull(schema.apiKeys.revokedAt),
            or(
              isNull(schema.apiKeys.expiresAt),
              gt(schema.apiKeys.expiresAt, sql`timezone('utc'::text, now())`),
            ),
          ),
        )
        .limit(1);

      return { isValid: Boolean(apiKey) };
    }),
  grantActForUsers: userSessionAdminProcedure
    .input(actForUsersSchema)
    .route({
      method: "POST",
      path: "/{id}/act-for-users",
      tags: ["api-key"],
      summary: "Let an API key act for users",
      description:
        "Grant an API key the act-for-users role on an organization. The key may then send the `acting-user-id` header to make calls on behalf of an F3 user, with that user's own permissions, on resources at or under that organization, and only on endpoints that accept it. Granting it again changes nothing. Limited to F3 Nation admins signed in with their own account.",
    })
    .output(actForUsersOutputSchema)
    .handler(async ({ context: ctx, input }) => {
      assertNationAdmin(ctx);
      await assertKeyAndOrgExist(ctx, input);

      await ctx.db.transaction(async (tx) => {
        // `roles.name` has no unique constraint, so the lock keeps two
        // concurrent first grants from each creating the role's row.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${`roles:${ACT_FOR_USERS_ROLE}`}))`,
        );
        const [existingRole] = await tx
          .select({ id: schema.roles.id })
          .from(schema.roles)
          .where(eq(schema.roles.name, ACT_FOR_USERS_ROLE))
          .limit(1);
        const roleId =
          existingRole?.id ??
          (
            await tx
              .insert(schema.roles)
              .values({
                name: ACT_FOR_USERS_ROLE,
                description:
                  "Lets an API key call the API on behalf of an F3 user",
              })
              .returning({ id: schema.roles.id })
          )[0]!.id;
        const [existingGrant] = await tx
          .select({ apiKeyId: schema.rolesXApiKeysXOrg.apiKeyId })
          .from(schema.rolesXApiKeysXOrg)
          .where(
            and(
              eq(schema.rolesXApiKeysXOrg.apiKeyId, input.id),
              eq(schema.rolesXApiKeysXOrg.roleId, roleId),
              eq(schema.rolesXApiKeysXOrg.orgId, input.orgId),
            ),
          )
          .limit(1);
        if (!existingGrant) {
          await tx.insert(schema.rolesXApiKeysXOrg).values({
            apiKeyId: input.id,
            roleId,
            orgId: input.orgId,
          });
        }
      });

      logInfo("api.api_key.act_for_users_granted", {
        apiKeyId: input.id,
        orgId: input.orgId,
      });
      return { apiKeyId: input.id, orgId: input.orgId };
    }),
  revokeActForUsers: userSessionAdminProcedure
    .input(actForUsersSchema)
    .route({
      method: "DELETE",
      path: "/{id}/act-for-users/{orgId}",
      tags: ["api-key"],
      summary: "Stop an API key acting for users",
      description:
        "Remove an API key's act-for-users role on an organization. Once the key holds no act-for-users grant, its calls naming an acting user are refused from the next request; while it holds others, its delegated calls reach only resources at or under the organizations it still holds. Limited to F3 Nation admins signed in with their own account.",
    })
    .output(
      actForUsersOutputSchema.extend({
        removed: z
          .boolean()
          .describe("False when the key held no such grant on the org"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      assertNationAdmin(ctx);

      const roleIds = ctx.db
        .select({ id: schema.roles.id })
        .from(schema.roles)
        .where(eq(schema.roles.name, ACT_FOR_USERS_ROLE));
      const removed = await ctx.db
        .delete(schema.rolesXApiKeysXOrg)
        .where(
          and(
            eq(schema.rolesXApiKeysXOrg.apiKeyId, input.id),
            eq(schema.rolesXApiKeysXOrg.orgId, input.orgId),
            inArray(schema.rolesXApiKeysXOrg.roleId, roleIds),
          ),
        )
        .returning({ apiKeyId: schema.rolesXApiKeysXOrg.apiKeyId });

      logInfo("api.api_key.act_for_users_revoked", {
        apiKeyId: input.id,
        orgId: input.orgId,
        removed: removed.length > 0,
      });
      return {
        apiKeyId: input.id,
        orgId: input.orgId,
        removed: removed.length > 0,
      };
    }),
  grantStravaCredentials: userSessionAdminProcedure
    .input(serviceRoleGrantSchema)
    .route({
      method: "POST",
      path: "/{id}/strava-credentials",
      tags: ["api-key"],
      summary: "Let an API key store Strava connections",
      description:
        "Grant an API key the Strava credentials role on F3 Nation. The key may then store and refresh Strava connections for F3 users. It cannot be granted on any other org, or to a person. Granting it again changes nothing. Limited to F3 Nation admins signed in with their own account.",
    })
    .output(actForUsersOutputSchema)
    .handler(async ({ context: ctx, input }) => {
      assertNationAdmin(ctx);
      assertServiceRoleOrg("strava_credentials", input.orgId);
      await assertKeyAndOrgExist(ctx, input);
      await grantServiceRole(ctx, "strava_credentials", input.id);

      const grant = { apiKeyId: input.id, orgId: input.orgId };
      logInfo("api.api_key.strava_credentials_granted", grant);
      return grant;
    }),
  revokeStravaCredentials: userSessionAdminProcedure
    .input(serviceRoleGrantSchema)
    .route({
      method: "DELETE",
      path: "/{id}/strava-credentials/{orgId}",
      tags: ["api-key"],
      summary: "Stop an API key storing Strava connections",
      description:
        "Remove an API key's Strava credentials role on F3 Nation. The key's next Strava call is refused. Limited to F3 Nation admins signed in with their own account.",
    })
    .output(
      actForUsersOutputSchema.extend({
        removed: z
          .boolean()
          .describe("False when the key held no such grant on the org"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      assertNationAdmin(ctx);
      assertServiceRoleOrg("strava_credentials", input.orgId);
      const removed = await revokeServiceRole(
        ctx,
        "strava_credentials",
        input.id,
      );

      const result = { apiKeyId: input.id, orgId: input.orgId, removed };
      logInfo("api.api_key.strava_credentials_revoked", result);
      return result;
    }),
  grantAchievementAwards: userSessionAdminProcedure
    .input(serviceRoleGrantSchema)
    .route({
      method: "POST",
      path: "/{id}/achievement-awards",
      tags: ["api-key"],
      summary: "Let an API key award achievements in bulk",
      description:
        "Grant an API key the achievement awards role on F3 Nation. The key may then list the automatic achievement rules and save awards in bulk; the role allows nothing else. It cannot be granted on any other org, or to a person. Granting it again changes nothing. Limited to F3 Nation admins signed in with their own account.",
    })
    .output(actForUsersOutputSchema)
    .handler(async ({ context: ctx, input }) => {
      assertNationAdmin(ctx);
      assertServiceRoleOrg("achievement_awards", input.orgId);
      await assertKeyAndOrgExist(ctx, input);
      await grantServiceRole(ctx, "achievement_awards", input.id);

      const grant = { apiKeyId: input.id, orgId: input.orgId };
      logInfo("api.api_key.achievement_awards_granted", grant);
      return grant;
    }),
  revokeAchievementAwards: userSessionAdminProcedure
    .input(serviceRoleGrantSchema)
    .route({
      method: "DELETE",
      path: "/{id}/achievement-awards/{orgId}",
      tags: ["api-key"],
      summary: "Stop an API key awarding achievements in bulk",
      description:
        "Remove an API key's achievement awards role on F3 Nation. The key's next call to list the automatic rules or save awards is refused. Limited to F3 Nation admins signed in with their own account.",
    })
    .output(
      actForUsersOutputSchema.extend({
        removed: z
          .boolean()
          .describe("False when the key held no such grant on the org"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      assertNationAdmin(ctx);
      assertServiceRoleOrg("achievement_awards", input.orgId);
      const removed = await revokeServiceRole(
        ctx,
        "achievement_awards",
        input.id,
      );

      const result = { apiKeyId: input.id, orgId: input.orgId, removed };
      logInfo("api.api_key.achievement_awards_revoked", result);
      return result;
    }),
};
