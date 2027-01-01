import { inArray, RETIRED_EMAIL_SQLSTATE, schema } from "@acme/db";
import type { AppDb } from "@acme/db/client";
import { normalizeEmail } from "@acme/shared/common/functions";
import { ORPCError } from "@orpc/server";

import { logError } from "../logger";
import { lockHomeRegions } from "./lock-home-region";
import { getPgError } from "./user";
import { rejectStravaMetadata } from "./user-metadata";

export const FIND_OR_CREATE_MAX_USERS = 500;

const CHANGED_MESSAGE = "The users or their home regions changed. Try again.";

export interface NewUser {
  email: string;
  f3Name?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  phone?: string | null;
  avatarUrl?: string | null;
  homeRegionId?: number | null;
  meta?: Record<string, unknown> | null;
}

interface FoundOrCreated {
  userId: number;
  /** False when the user existed, or an earlier entry of the same call created them. */
  created: boolean;
}

const textOrNull = (value: string | null | undefined) => {
  const text = value?.trim() ?? "";
  return text === "" ? null : text;
};

const idsByEmail = async (db: AppDb, emails: string[]) => {
  const rows = await db
    .select({ id: schema.users.id, email: schema.users.email })
    .from(schema.users)
    .where(inArray(schema.users.email, emails));
  return new Map(rows.map(({ id, email }) => [email.toLowerCase(), id]));
};

const saveUsers = async (
  db: AppDb,
  users: NewUser[],
): Promise<FoundOrCreated[]> => {
  if (!users.length) return [];

  // The first entry for an email supplies the new user's details.
  const byEmail = new Map<string, NewUser>();
  for (const user of users) {
    const email = normalizeEmail(user.email);
    if (!byEmail.has(email)) byEmail.set(email, user);
  }
  const ids = await idsByEmail(db, [...byEmail.keys()]);
  const createdEmails = new Set<string>();

  // Sorted, so overlapping calls wait for each other's emails in one order
  // instead of deadlocking.
  const missing = [...byEmail]
    .filter(([email]) => !ids.has(email))
    .sort(([a], [b]) => (a < b ? -1 : 1));
  if (missing.length) {
    const regions = await lockHomeRegions(db, [
      ...new Set(missing.flatMap(([, user]) => user.homeRegionId ?? [])),
    ]);
    const states = new Set(regions.values());
    if (states.has("missing"))
      throw new ORPCError("NOT_FOUND", { message: "Home region not found" });
    if (states.has("changed"))
      throw new ORPCError("CONFLICT", { message: CHANGED_MESSAGE });

    const inserted = await db
      .insert(schema.users)
      .values(
        missing.map(([email, user]) => ({
          email,
          f3Name: textOrNull(user.f3Name),
          firstName: textOrNull(user.firstName),
          lastName: textOrNull(user.lastName),
          phone: textOrNull(user.phone),
          avatarUrl: textOrNull(user.avatarUrl),
          homeRegionId:
            user.homeRegionId != null &&
            regions.get(user.homeRegionId) === "eligible"
              ? user.homeRegionId
              : null,
          meta: user.meta ?? null,
        })),
      )
      .onConflictDoNothing({ target: schema.users.email })
      .returning({ id: schema.users.id, email: schema.users.email });
    for (const { id, email } of inserted) {
      ids.set(email, id);
      createdEmails.add(email);
    }

    // A conflicting insert waited for the other transaction to commit, so a
    // new statement sees its user.
    const contested = missing
      .map(([email]) => email)
      .filter((email) => !ids.has(email));
    if (contested.length)
      for (const [email, id] of await idsByEmail(db, contested))
        ids.set(email, id);
  }

  return users.map((user) => {
    const email = normalizeEmail(user.email);
    const userId = ids.get(email);
    if (userId === undefined)
      throw new ORPCError("CONFLICT", {
        message: "A user was deleted during the request. Try again.",
      });
    return { userId, created: createdEmails.delete(email) };
  });
};

/**
 * The user with each email, in the order given, creating those that don't
 * exist. An existing user is never changed. All of the new users are saved, or
 * none. A home region that isn't an active region with active ancestors is
 * stored as null, so a closed region doesn't keep its members from getting an
 * account.
 */
export const findOrCreateUsers = async (
  db: AppDb,
  users: NewUser[],
): Promise<FoundOrCreated[]> => {
  for (const { meta } of users) rejectStravaMetadata(meta);
  try {
    return await db.transaction((tx) =>
      saveUsers(tx as unknown as AppDb, users),
    );
  } catch (error) {
    if (error instanceof ORPCError) throw error;
    const code = getPgError(error)?.code;
    if (code === RETIRED_EMAIL_SQLSTATE)
      throw new ORPCError("BAD_REQUEST", {
        message: "An email was merged into another account",
        data: { reason: "email_retired" },
      });
    // Not the raw error: the queries bind names, emails and phone numbers.
    logError("api.user.find_or_create_failed", {
      count: users.length,
      code,
      errorClass: error instanceof Error ? error.name : "unknown",
    });
    if (code === "40P01" || code === "55P03")
      throw new ORPCError("CONFLICT", { message: CHANGED_MESSAGE });
    throw new ORPCError("INTERNAL_SERVER_ERROR", {
      message: "Unable to save users",
    });
  }
};
