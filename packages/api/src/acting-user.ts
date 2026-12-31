import { ORPCError } from "@orpc/server";

import type { Session } from "@acme/auth";
import { eq, getUserRoles, schema } from "@acme/db";
import type { OrgRole } from "@acme/shared/app/types";
import { F3_NATION_ORG_ID } from "@acme/shared/app/constants";

import type { Context } from "./shared";
import { getAncestorIdsByOrg } from "./check-has-role-on-org";

/** The role an API key holds to act for users (ADR 0006). */
export const ACT_FOR_USERS_ROLE = "act_for_users";

const MAX_USER_ID = 2_147_483_647;

/**
 * The acting-user header can't be honored here: wrong credential, a key
 * without the grant, or a procedure that hasn't opted in. Never ignored,
 * so a misconfigured app fails loudly instead of acting as itself.
 */
export const actingUserNotAllowed = (message: string) =>
  new ORPCError("ACTING_USER_NOT_ALLOWED", { status: 401, message });

/**
 * The procedure needs a person, and an API key called it as itself. Its own
 * code lets an app tell this setup fault from a person who lacks permission.
 */
export const actingUserRequired = (message: string) =>
  new ORPCError("ACTING_USER_REQUIRED", { status: 401, message });

/**
 * Parses the acting-user header: one F3 user id, digits only. Anything else
 * is a malformed request.
 */
export const parseActingUserId = (header: string): number => {
  const id = /^[1-9][0-9]{0,9}$/.test(header) ? Number(header) : NaN;
  if (!Number.isSafeInteger(id) || id > MAX_USER_ID) {
    throw new ORPCError("BAD_REQUEST", {
      message: "The acting-user-id header must be one F3 user id",
    });
  }
  return id;
};

/**
 * Narrows each of the acting user's roles to the part of the org tree inside
 * the delegation's scope: a role at or under a scope org is kept, a role
 * above one applies only from that scope org down, and a role outside every
 * scope org is dropped. Every check that reads `session.roles` then sees
 * only what both the user and the key's grant allow.
 */
const narrowRolesToScope = async (
  db: Context["db"],
  roles: OrgRole[],
  scopeOrgIds: number[],
): Promise<OrgRole[]> => {
  const scope = new Set(scopeOrgIds);
  const ancestorsByOrg = await getAncestorIdsByOrg(db, [
    ...new Set([...roles.map((r) => r.orgId), ...scopeOrgIds]),
  ]);
  const narrowed = new Map<string, OrgRole>();
  const add = (role: OrgRole) =>
    narrowed.set(`${role.orgId}:${role.roleName}`, role);

  for (const role of roles) {
    const roleAncestors = ancestorsByOrg.get(role.orgId);
    if ([...scope].some((orgId) => roleAncestors?.has(orgId))) {
      add(role);
      continue;
    }
    for (const scopeOrgId of scope) {
      if (ancestorsByOrg.get(scopeOrgId)?.has(role.orgId)) {
        // The scope org's name isn't needed by any check; keep the role's.
        add({ ...role, orgId: scopeOrgId });
      }
    }
  }
  return [...narrowed.values()];
};

/**
 * Resolves the acting user named by a delegated call into their session:
 * their own id, email and current roles (narrowed to the delegation's
 * scope), with `apiKey` still naming the calling key.
 */
export const resolveDelegatedSession = async ({
  db,
  actingUserId,
  apiKey,
  scopeOrgIds,
}: {
  db: Context["db"];
  actingUserId: number;
  apiKey: NonNullable<Session["apiKey"]>;
  scopeOrgIds: number[];
}): Promise<Session> => {
  const [user] = await db
    .select({
      id: schema.users.id,
      email: schema.users.email,
      f3Name: schema.users.f3Name,
      status: schema.users.status,
    })
    .from(schema.users)
    .where(eq(schema.users.id, actingUserId))
    .limit(1);

  if (user?.status !== "active") {
    throw new ORPCError("ACTING_USER_INVALID", {
      status: 401,
      message: "The acting user doesn't exist or isn't active",
    });
  }

  const roles = await narrowRolesToScope(
    db,
    (await getUserRoles(db, user.id)).map((r) => ({
      orgId: r.orgId,
      orgName: r.orgName,
      roleName: r.roleName,
    })),
    scopeOrgIds,
  );

  return {
    id: user.id,
    devMode: false,
    email: user.email,
    roles,
    user: {
      id: user.id.toString(),
      email: user.email,
      name: user.f3Name ?? undefined,
      roles,
    },
    apiKey,
    delegation: { apiKeyId: apiKey.id, scopeOrgIds },
    expires: new Date(Date.now() + 1000 * 60 * 5).toISOString(),
  };
};

/**
 * True when `orgId` is at or under one of the delegation's scope orgs. Use it
 * where a delegated call reaches a resource without a role check, such as
 * the acting user's own attendance on an event.
 */
export const isOrgInDelegationScope = async (
  ctx: { session: Context["session"]; db: Pick<Context["db"], "execute"> },
  orgId: number,
): Promise<boolean> => {
  const delegation = ctx.session?.delegation;
  if (!delegation) return false;
  const ancestors = (await getAncestorIdsByOrg(ctx.db, [orgId])).get(orgId);
  return delegation.scopeOrgIds.some((id) => ancestors?.has(id));
};

/**
 * A procedure acting on the acting user's own record, with no org to check,
 * needs the delegation granted on the root of the org tree.
 */
export const delegationCoversRoot = (session: Session | null): boolean =>
  session?.delegation?.scopeOrgIds.includes(F3_NATION_ORG_ID) ?? false;
