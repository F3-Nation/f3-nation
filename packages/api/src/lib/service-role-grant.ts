import { ORPCError } from "@orpc/server";

import { and, eq, inArray, schema, sql } from "@acme/db";
import { F3_NATION_ORG_ID } from "@acme/shared/app/constants";
import type { ServiceRole } from "@acme/shared/app/permissions";

import type { Context } from "../shared";

const ROLE_ROWS: Record<ServiceRole, { label: string; description: string }> = {
  strava_credentials: {
    label: "Strava credentials",
    description: "Lets an API key store and refresh Strava connections",
  },
  achievement_awards: {
    label: "achievement awards",
    description: "Lets an API key save automatic achievement awards in bulk",
  },
};

const nationOnly = (roleName: ServiceRole) =>
  new ORPCError("BAD_REQUEST", {
    message: `The ${ROLE_ROWS[roleName].label} role can only be granted on F3 Nation`,
  });

/** Refuses any org but F3 Nation, the only one a service role is held on. */
export const assertServiceRoleOrg = (roleName: ServiceRole, orgId: number) => {
  if (orgId !== F3_NATION_ORG_ID) throw nationOnly(roleName);
};

type Tx = Parameters<Parameters<Context["db"]["transaction"]>[0]>[0];

/** The id of a service role's row, which the role's first grant creates. */
export const getOrCreateServiceRoleId = async (
  tx: Tx,
  roleName: ServiceRole,
): Promise<number> => {
  // `roles.name` has no unique constraint, so the lock keeps two concurrent
  // first grants from each creating the role's row.
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`roles:${roleName}`}))`,
  );
  const [existing] = await tx
    .select({ id: schema.roles.id })
    .from(schema.roles)
    .where(eq(schema.roles.name, roleName))
    .limit(1);
  if (existing) return existing.id;

  const [inserted] = await tx
    .insert(schema.roles)
    .values({ name: roleName, description: ROLE_ROWS[roleName].description })
    .returning({ id: schema.roles.id });
  if (!inserted) {
    throw new ORPCError("INTERNAL_SERVER_ERROR", {
      message: `Could not create the ${ROLE_ROWS[roleName].label} role`,
    });
  }
  return inserted.id;
};

/**
 * Gives an API key a service role on F3 Nation, creating the role's row on its
 * first grant. Changes nothing when the key already holds it. The caller
 * checks who is asking and that the key exists.
 */
export const grantServiceRole = async (
  ctx: Context,
  roleName: ServiceRole,
  apiKeyId: number,
): Promise<void> => {
  const [org] = await ctx.db
    .select({ orgType: schema.orgs.orgType })
    .from(schema.orgs)
    .where(eq(schema.orgs.id, F3_NATION_ORG_ID))
    .limit(1);
  if (org?.orgType !== "nation") throw nationOnly(roleName);

  await ctx.db.transaction(async (tx) => {
    const roleId = await getOrCreateServiceRoleId(tx, roleName);
    const [existingGrant] = await tx
      .select({ apiKeyId: schema.rolesXApiKeysXOrg.apiKeyId })
      .from(schema.rolesXApiKeysXOrg)
      .where(
        and(
          eq(schema.rolesXApiKeysXOrg.apiKeyId, apiKeyId),
          eq(schema.rolesXApiKeysXOrg.roleId, roleId),
          eq(schema.rolesXApiKeysXOrg.orgId, F3_NATION_ORG_ID),
        ),
      )
      .limit(1);
    if (!existingGrant) {
      await tx
        .insert(schema.rolesXApiKeysXOrg)
        .values({ apiKeyId, roleId, orgId: F3_NATION_ORG_ID });
    }
  });
};

/** Takes a service role from an API key. False when the key didn't hold it. */
export const revokeServiceRole = async (
  ctx: Context,
  roleName: ServiceRole,
  apiKeyId: number,
): Promise<boolean> => {
  const roleIds = ctx.db
    .select({ id: schema.roles.id })
    .from(schema.roles)
    .where(eq(schema.roles.name, roleName));
  const removed = await ctx.db
    .delete(schema.rolesXApiKeysXOrg)
    .where(
      and(
        eq(schema.rolesXApiKeysXOrg.apiKeyId, apiKeyId),
        eq(schema.rolesXApiKeysXOrg.orgId, F3_NATION_ORG_ID),
        inArray(schema.rolesXApiKeysXOrg.roleId, roleIds),
      ),
    )
    .returning({ apiKeyId: schema.rolesXApiKeysXOrg.apiKeyId });
  return removed.length > 0;
};
