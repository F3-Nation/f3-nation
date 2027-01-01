import { eq } from "drizzle-orm";
import type { Session } from "next-auth";

import { db } from "@acme/db/client";
import { users } from "@acme/db/schema/schema";

/**
 * The cookie is a signed token with no row behind it, so deleting an account
 * doesn't end its sessions by itself. A Development Mode cookie names no real
 * user, so it is accepted as it is. A failed lookup throws: treating it as a
 * missing user would sign people out whenever the database is unreachable.
 */
export const accountStillExists = async (session: Session) => {
  if (session.devMode === true) return true;
  const userId = Number(session.id);
  if (!Number.isInteger(userId) || userId <= 0) return false;
  const [user] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return user !== undefined;
};
