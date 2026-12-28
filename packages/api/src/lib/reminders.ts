import { ORPCError } from "@orpc/server";

import { and, eq, inArray, isNull, schema, sql } from "@acme/db";
import type { AppDb } from "@acme/db/client";
import { reminderDeliveries, userPreferences } from "@acme/db/schema/schema";

import { logError } from "../logger";
import { resolvePreferences } from "./preferences";
import { getPgError, isForeignKeyViolationError } from "./user";

const MAX_USER_ID = 2_147_483_647;
/** The most days between two reminders that a caller may ask for. */
export const MAX_INTERVAL_DAYS = 30;
/** How long a claim or release waits for a lock on the subject's user row, held by another one or by any write to it. */
const LOCK_TIMEOUT = "5s";
/** How long deleting old rows may delay a claim. With the lock wait, it stays under the 8 seconds the Slack bot waits. */
const CLEANUP_TIMEOUT = "1s";
const DB_NOW = sql`timezone('utc'::text, now())`;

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

/**
 * Every reminder that can be claimed. Each is about a user, its subject, and falls due every few days after that user
 * was added.
 */
export const REMINDERS = {
  /** Asks an FNG's contacts to follow up with him. */
  fng_followup: {
    maxSteps: 3,
    /** Days after the last reminder is due during which it can still be claimed. */
    catchUpDays: 7,
    recipients: fngContactIds,
  },
} as const;

export type ReminderKey = keyof typeof REMINDERS;
export const REMINDER_KEYS = Object.keys(REMINDERS) as [
  ReminderKey,
  ...ReminderKey[],
];

export interface ClaimedReminder {
  step: number;
  isLast: boolean;
  daysSinceAdded: number;
  claims: { id: number; userId: number }[];
}

/** Which reminder is due by now, or 0 when none is or the catch-up window is over. */
const stepDue = (
  { maxSteps, catchUpDays }: (typeof REMINDERS)[ReminderKey],
  days: number,
  intervalDays: number,
): number =>
  days > intervalDays * maxSteps + catchUpDays
    ? 0
    : Math.max(0, Math.min(Math.floor(days / intervalDays), maxSteps));

const rethrow = (
  event: "api.reminder.claim_failed" | "api.reminder.release_failed",
  reminder: ReminderKey,
  subjectId: number,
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
  // A recipient was deleted between being looked up and being saved.
  if (isForeignKeyViolationError(error)) {
    throw new ORPCError("CONFLICT", {
      message:
        "Someone due this reminder was just deleted. Nothing was changed; try again.",
    });
  }
  logError(event, { reminder, subjectId, code }, error);
  throw new ORPCError("INTERNAL_SERVER_ERROR", {
    message: "Unable to save the reminder",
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
 * Locks the subject's `users` row and checks the caller's permission. Until the transaction ends, his home region and
 * contacts stay as they were checked and read, and other claims and releases about him wait.
 */
const lockSubject = async (
  tx: AppDb,
  userId: number,
  assertCanManage: AssertCanManage,
) => {
  await tx.execute(
    sql`SELECT set_config('lock_timeout', ${LOCK_TIMEOUT}, true)`,
  );
  const [subject] = await tx
    .select({
      homeRegionId: schema.users.homeRegionId,
      meta: schema.users.meta,
      // Whole Central calendar days, whatever time of day he was added.
      days: sql<number>`(timezone('America/Chicago', now())::date
        - timezone('America/Chicago', timezone('UTC', ${schema.users.created}))::date)::int`,
    })
    .from(schema.users)
    .where(eq(schema.users.id, userId))
    .for("no key update");
  if (!subject) throw userNotFound();
  await assertCanManage(subject.homeRegionId, tx);
  return subject;
};

/**
 * Deletes rows of this reminder too old to affect a claim: a subject added at least that long ago has none left to
 * send, whatever the interval. This also clears rows whose subject was deleted. Runs in the claim's transaction, so it
 * never waits for a second connection. The savepoint keeps a failed or slow delete, which is only logged, from undoing
 * the claim.
 */
const deleteExpiredDeliveries = async (tx: AppDb, reminder: ReminderKey) => {
  const { maxSteps, catchUpDays } = REMINDERS[reminder];
  // One more day, because a claim's age counts hours and the window counts calendar days.
  const keepDays = MAX_INTERVAL_DAYS * maxSteps + catchUpDays + 1;
  try {
    await tx.transaction(async (savepoint) => {
      await savepoint.execute(
        sql`SELECT set_config('statement_timeout', ${CLEANUP_TIMEOUT}, true)`,
      );
      await savepoint.execute(sql`
        DELETE FROM ${reminderDeliveries} WHERE id IN (
          SELECT id FROM ${reminderDeliveries}
          WHERE reminder_key = ${reminder}
            AND claimed_at < ${DB_NOW} - make_interval(days => ${keepDays})
          LIMIT 1000
          FOR UPDATE SKIP LOCKED)`);
    });
  } catch (error) {
    logError("api.reminder.cleanup_failed", { reminder }, error);
  }
};

/** Records the reminder due now for every recipient still behind, and returns it, or null if there is none to send. */
export const claimReminder = async (
  db: AppDb,
  {
    reminder,
    subjectId,
    intervalDays,
  }: { reminder: ReminderKey; subjectId: number; intervalDays: number },
  assertCanManage: AssertCanManage,
): Promise<ClaimedReminder | null> => {
  const definition = REMINDERS[reminder];
  try {
    return await db.transaction(async (transaction) => {
      const tx = transaction as unknown as AppDb;
      const subject = await lockSubject(tx, subjectId, assertCanManage);
      const step = stepDue(definition, subject.days, intervalDays);
      const recipientIds = definition.recipients(subject.meta);
      if (step === 0 || recipientIds.length === 0) return null;

      const rows = await tx.execute<{ id: string; user_id: number }>(sql`
        INSERT INTO ${reminderDeliveries} (reminder_key, subject_id, recipient_user_id, step)
        SELECT ${reminder}, ${subjectId}::int, u.id, ${step}::smallint
        FROM ${schema.users} u
        WHERE ${inArray(sql`u.id`, recipientIds)}
          AND NOT EXISTS (
            SELECT 1 FROM ${reminderDeliveries} d
            WHERE d.reminder_key = ${reminder} AND d.subject_id = ${subjectId}
              AND d.recipient_user_id = u.id AND d.step >= ${step}
              AND d.released_at IS NULL)
        ON CONFLICT DO NOTHING
        RETURNING id, recipient_user_id AS user_id`);
      const claims = [...rows]
        .map((row) => ({ id: Number(row.id), userId: row.user_id }))
        .sort(
          (a, b) =>
            recipientIds.indexOf(a.userId) - recipientIds.indexOf(b.userId),
        );
      if (claims.length === 0) return null;
      await deleteExpiredDeliveries(tx, reminder);
      return {
        step,
        isLast: step === definition.maxSteps,
        daysSinceAdded: subject.days,
        claims,
      };
    });
  } catch (error) {
    return rethrow("api.reminder.claim_failed", reminder, subjectId, error);
  }
};

/**
 * Marks claims as not delivered, so a later claim returns those recipients again under new ids. Returns the ids
 * released: one that was released before, or isn't a claim of this reminder about this subject, is left out.
 */
export const releaseReminder = async (
  db: AppDb,
  {
    reminder,
    subjectId,
    claimIds,
  }: { reminder: ReminderKey; subjectId: number; claimIds: number[] },
  assertCanManage: AssertCanManage,
): Promise<number[]> => {
  try {
    return await db.transaction(async (transaction) => {
      const tx = transaction as unknown as AppDb;
      await lockSubject(tx, subjectId, assertCanManage);
      const released = await tx
        .update(reminderDeliveries)
        .set({ releasedAt: DB_NOW })
        .where(
          and(
            inArray(reminderDeliveries.id, claimIds),
            eq(reminderDeliveries.reminderKey, reminder),
            eq(reminderDeliveries.subjectId, subjectId),
            isNull(reminderDeliveries.releasedAt),
          ),
        )
        .returning({ id: reminderDeliveries.id });
      return released.map(({ id }) => id);
    });
  } catch (error) {
    return rethrow("api.reminder.release_failed", reminder, subjectId, error);
  }
};

/** A person's preferences, for an app that may manage them. */
export const readManagedPreferences = async (
  db: AppDb,
  userId: number,
  assertCanManage: AssertCanManage,
) => {
  // One query, so the preferences belong to the same moment as the home region checked.
  const rows = await db
    .select({
      homeRegionId: schema.users.homeRegionId,
      key: userPreferences.key,
      value: userPreferences.value,
    })
    .from(schema.users)
    .leftJoin(userPreferences, eq(userPreferences.userId, schema.users.id))
    .where(eq(schema.users.id, userId));
  if (!rows[0]) throw userNotFound();
  await assertCanManage(rows[0].homeRegionId, db);
  return resolvePreferences(
    userId,
    rows.flatMap(({ key, value }) => (key === null ? [] : [{ key, value }])),
  );
};
