import { ORPCError } from "@orpc/server";

import { eq, schema, sql } from "@acme/db";
import type { AppDb } from "@acme/db/client";
import { userReminderState } from "@acme/db/schema/schema";

import { logError } from "../logger";
import { getPgError, isForeignKeyViolationError } from "./user";

export const MAX_FNG_REMINDERS = 3;
/** Days after the last reminder is due during which an undelivered one can still be claimed. */
export const FNG_CATCH_UP_DAYS = 7;
/** How long a claim or release waits for a lock on the FNG's user row or counts, held by another claim or by any write to his user record. */
const LOCK_TIMEOUT = "5s";

const MAX_USER_ID = 2_147_483_647;
const DB_NOW = sql`timezone('utc'::text, now())`;

export interface FngContact {
  userId: number;
  previousCount: number;
}

export interface FngReminder {
  due: number;
  isLast: boolean;
  daysSinceAdded: number;
  contacts: FngContact[];
}

/** `meta` is free-form JSON that members can edit, so a contact counts only when it is a usable user id. */
const contactId = (meta: unknown, key: string): number | null => {
  const value = (meta as Record<string, unknown> | null)?.[key];
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= MAX_USER_ID
    ? value
    : null;
};

/** The battle buddy, then whoever brought him, once if they are the same person. None without a battle buddy. */
const fngContactIds = (meta: unknown): number[] => {
  const buddy = contactId(meta, "battle_buddy");
  if (buddy === null) return [];
  const broughtBy = contactId(meta, "brought_by");
  return [...new Set(broughtBy === null ? [buddy] : [buddy, broughtBy])];
};

/** How many reminders each contact should have had by now, or 0 when none is due or the catch-up window is over. */
const fngRemindersDue = (days: number, intervalDays: number): number =>
  days > intervalDays * MAX_FNG_REMINDERS + FNG_CATCH_UP_DAYS
    ? 0
    : Math.max(0, Math.min(Math.floor(days / intervalDays), MAX_FNG_REMINDERS));

const rethrow = (
  event:
    | "api.reminder.claim_failed"
    | "api.reminder.release_failed"
    | "api.reminder.opt_out_failed",
  userId: number,
  error: unknown,
): never => {
  if (error instanceof ORPCError) throw error;
  const code = getPgError(error)?.code;
  if (code === "55P03") {
    throw new ORPCError("CONFLICT", {
      message:
        "Another request is changing this person or their reminders. Nothing was changed; try again later.",
    });
  }
  // The row is added for a user who is being deleted at the same moment.
  if (isForeignKeyViolationError(error)) {
    throw new ORPCError("CONFLICT", {
      message: "This person was just deleted. Nothing was changed.",
    });
  }
  logError(event, { userId, code }, error);
  throw new ORPCError("INTERNAL_SERVER_ERROR", {
    message: "Unable to save the person's reminder state",
  });
};

/** Throws unless the caller may manage a person with this home region. `db` is the connection to check on. */
export type AssertCanManage = (
  homeRegionId: number | null,
  db: AppDb,
) => Promise<void>;

const userNotFound = () =>
  new ORPCError("NOT_FOUND", { message: "User not found" });

/**
 * Locks the FNG's `users` row and checks the caller's permission, so his home region and contacts stay as they were
 * checked and read until the transaction ends. Take this lock before the one on his counts: deleting a user locks
 * them in that order.
 */
const lockFng = async (
  tx: AppDb,
  userId: number,
  assertCanManage: AssertCanManage,
) => {
  await tx.execute(
    sql`SELECT set_config('lock_timeout', ${LOCK_TIMEOUT}, true)`,
  );
  const [fng] = await tx
    .select({
      homeRegionId: schema.users.homeRegionId,
      meta: schema.users.meta,
      // Whole Central calendar days, whatever time of day he was added.
      days: sql<number>`(timezone('America/Chicago', now())::date
        - timezone('America/Chicago', timezone('UTC', ${schema.users.created}))::date)::int`,
    })
    .from(schema.users)
    .where(eq(schema.users.id, userId))
    .for("share");
  if (!fng) throw userNotFound();
  await assertCanManage(fng.homeRegionId, tx);
  return fng;
};

/** Creates the counts if there are none, and locks them so overlapping requests can't both claim one reminder. */
const lockCounts = async (
  tx: AppDb,
  userId: number,
): Promise<Record<string, number>> => {
  await tx.insert(userReminderState).values({ userId }).onConflictDoNothing();
  const [state] = await tx
    .select({ counts: userReminderState.fngRemindersSent })
    .from(userReminderState)
    .where(eq(userReminderState.userId, userId))
    .for("update");
  return state?.counts ?? {};
};

const saveCounts = (
  tx: AppDb,
  userId: number,
  counts: Record<string, number>,
) =>
  tx
    .update(userReminderState)
    .set({ fngRemindersSent: counts, updated: DB_NOW })
    .where(eq(userReminderState.userId, userId));

/** Records the reminder due now for every contact still behind, and returns it, or null if there is none to send. */
export const claimFngReminder = async (
  db: AppDb,
  { fngUserId, intervalDays }: { fngUserId: number; intervalDays: number },
  assertCanManage: AssertCanManage,
): Promise<FngReminder | null> => {
  try {
    return await db.transaction(async (transaction) => {
      const tx = transaction as unknown as AppDb;
      const fng = await lockFng(tx, fngUserId, assertCanManage);
      const due = fngRemindersDue(fng.days, intervalDays);
      const contactIds = fngContactIds(fng.meta);
      if (due === 0 || contactIds.length === 0) return null;

      const counts = await lockCounts(tx, fngUserId);
      const contacts = contactIds
        .map((userId) => ({ userId, previousCount: counts[userId] ?? 0 }))
        .filter(({ previousCount }) => previousCount < due);
      if (contacts.length === 0) return null;

      await saveCounts(tx, fngUserId, {
        ...counts,
        ...Object.fromEntries(contacts.map(({ userId }) => [userId, due])),
      });
      return {
        due,
        isLast: due === MAX_FNG_REMINDERS,
        daysSinceAdded: fng.days,
        contacts,
      };
    });
  } catch (error) {
    return rethrow("api.reminder.claim_failed", fngUserId, error);
  }
};

/**
 * Puts back the earlier count of each contact who didn't get the reminder, so a later claim returns them again. A
 * count that is no longer `due` was changed by another request and is kept. An equal count can't be told apart from
 * a newer claim of the same reminder, so repeating a release that went through can undo that claim. Returns the
 * contacts put back.
 */
export const releaseFngReminder = async (
  db: AppDb,
  {
    fngUserId,
    due,
    contacts,
  }: { fngUserId: number; due: number; contacts: FngContact[] },
  assertCanManage: AssertCanManage,
): Promise<number[]> => {
  try {
    return await db.transaction(async (transaction) => {
      const tx = transaction as unknown as AppDb;
      await lockFng(tx, fngUserId, assertCanManage);
      const counts = await lockCounts(tx, fngUserId);
      const released = contacts.filter(({ userId }) => counts[userId] === due);
      if (released.length === 0) return [];
      await saveCounts(tx, fngUserId, {
        ...counts,
        ...Object.fromEntries(
          released.map(({ userId, previousCount }) => [userId, previousCount]),
        ),
      });
      return released.map(({ userId }) => userId);
    });
  } catch (error) {
    return rethrow("api.reminder.release_failed", fngUserId, error);
  }
};

/** Saves only the opt-out, leaving the reminder counts in the same row alone. False if the user is gone. */
export const saveHomeRegionNudgeOptOut = async (
  db: AppDb,
  userId: number,
): Promise<boolean> => {
  try {
    const saved = await db.execute(sql`
      INSERT INTO ${userReminderState} (user_id, home_region_nudge_opt_out)
      SELECT id, true FROM ${schema.users} WHERE id = ${userId}
      ON CONFLICT (user_id) DO UPDATE
        SET home_region_nudge_opt_out = true, updated = ${DB_NOW}
      RETURNING user_id`);
    return [...saved].length > 0;
  } catch (error) {
    return rethrow("api.reminder.opt_out_failed", userId, error);
  }
};

export const hasOptedOutOfHomeRegionNudge = async (
  db: AppDb,
  userId: number,
  assertCanManage: AssertCanManage,
): Promise<boolean> => {
  // One query, so the opt-out belongs to the same moment as the home region checked.
  const [user] = await db
    .select({
      homeRegionId: schema.users.homeRegionId,
      optedOut: userReminderState.homeRegionNudgeOptOut,
    })
    .from(schema.users)
    .leftJoin(userReminderState, eq(userReminderState.userId, schema.users.id))
    .where(eq(schema.users.id, userId));
  if (!user) throw userNotFound();
  await assertCanManage(user.homeRegionId, db);
  return user.optedOut ?? false;
};
