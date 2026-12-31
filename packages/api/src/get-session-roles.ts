import type { UserRole } from "@acme/shared/app/enums";
import { eq, schema } from "@acme/db";
import { isServiceRole } from "@acme/shared/app/permissions";

import type { Context } from "./shared";

export interface SessionRole {
  orgId: number;
  roleName: UserRole;
}

/**
 * The role assignments that scope what the caller may see. An API key is
 * not a user, so keys use `session.roles`, which holds only the roles granted
 * to the key. User sessions read their current roles from the database rather
 * than roles captured at sign-in.
 *
 * A key's service role grants are left out: they sit on F3 Nation and
 * authorize only their own endpoints, so they must not make a region-scoped
 * key read as nation-wide.
 */
export const getSessionRoles = async (ctx: Context): Promise<SessionRole[]> => {
  const session = ctx.session;
  if (!session?.user) return [];
  if (session.apiKey) {
    return (session.roles ?? []).filter(
      (role) => !isServiceRole(role.roleName),
    );
  }

  return ctx.db
    .select({
      orgId: schema.rolesXUsersXOrg.orgId,
      roleName: schema.roles.name,
    })
    .from(schema.rolesXUsersXOrg)
    .innerJoin(schema.roles, eq(schema.rolesXUsersXOrg.roleId, schema.roles.id))
    .where(eq(schema.rolesXUsersXOrg.userId, session.id));
};
