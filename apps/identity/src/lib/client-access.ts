/**
 * Who may manage OAuth clients: nation admins only. Clients belong to the
 * F3 Nation, not to the admin who made them, so every nation admin sees and
 * manages every client, and a client stays when its creator's account goes.
 */
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

import { getUserRoles } from "@acme/db";
import { isNationAdminFromSession } from "@acme/shared/app/role-checks";

import { logInfo, logWarn } from "~/lib/logging";

type AuthDb = PostgresJsDatabase<Record<string, unknown>>;

/** The `reference_id` every client is stored under. */
export const NATION_CLIENT_REFERENCE = "f3-nation";

/** Client actions a nation admin may take. Anything else is refused. */
const CLIENT_ACTIONS = new Set([
  "create",
  "read",
  "list",
  "update",
  "rotate",
  "delete",
]);

/**
 * Resource actions a nation admin may take: reading the API resource and
 * linking a client to it or unlinking it. Resources themselves come from
 * configuration (F3_API_AUDIENCE), so nobody creates, edits or deletes one.
 */
const RESOURCE_ACTIONS = new Set(["read", "list", "link", "unlink"]);

/** True when the user holds the admin role on the F3 Nation org. */
export async function isNationAdmin(
  db: AuthDb,
  userId: string | number,
): Promise<boolean> {
  const id = Number(userId);
  if (!Number.isInteger(id)) return false;
  // getUserRoles is typed for the API's database client; it reads only the
  // public role tables, which this client's schema includes.
  const roles = await getUserRoles(
    db as unknown as Parameters<typeof getUserRoles>[0],
    id,
  );
  return isNationAdminFromSession({ roles });
}

interface PrivilegeContext {
  action: string;
  user?: { id: string | number };
  clientId?: string;
  resourceId?: string;
}

/**
 * The plugin's `clientPrivileges`. Every allowed write and every denial is
 * logged with the user and client ids, never a secret. There is no
 * `client_credentials` grant, so `configure-client-credentials-scopes` is
 * refused like any other unknown action.
 */
export function clientPrivileges(db: AuthDb) {
  return async ({ action, user, clientId }: PrivilegeContext) => {
    const userId = user?.id;
    const allowed =
      userId !== undefined &&
      CLIENT_ACTIONS.has(action) &&
      (await isNationAdmin(db, userId));
    const fields = { action, userId, clientId };
    if (!allowed) logWarn("auth.oauth_client.denied", fields);
    else if (action !== "read" && action !== "list")
      logInfo("auth.oauth_client.allowed", fields);
    return allowed;
  };
}

/** The plugin's `resourcePrivileges`; same rules as clientPrivileges. */
export function resourcePrivileges(db: AuthDb) {
  return async ({ action, user, resourceId }: PrivilegeContext) => {
    const userId = user?.id;
    const allowed =
      userId !== undefined &&
      RESOURCE_ACTIONS.has(action) &&
      (await isNationAdmin(db, userId));
    const fields = { action, userId, resourceId };
    if (!allowed) logWarn("auth.oauth_resource.denied", fields);
    else if (action === "link" || action === "unlink")
      logInfo("auth.oauth_resource.allowed", fields);
    return allowed;
  };
}
