import { ORPCError } from "@orpc/server";

import { and, asc, eq, schema, sql } from "@acme/db";
import type { AppDb } from "@acme/db/client";
import { mail, Templates } from "@acme/mail";

import { logError, logInfo } from "../logger";
import type {
  MergeAccountRef,
  MergeParams,
  MergeSummary,
} from "./account-merge";
import {
  AccountMergeRefusal,
  comparableEmail,
  executeMerge,
  lockMergeAccounts,
  refuseMerge,
  withoutPadding,
} from "./account-merge";
import type { MergeRequest } from "./account-merge-requests";
import {
  accountGone,
  expireRequests,
  getMergeRequest,
  isProven,
  lockOwnRequest,
  MergeRequestRefusal,
  notify,
  refuse,
} from "./account-merge-requests";
import {
  checkRequestSlack,
  refuseUncheckedSlack,
  refuseUnclearSlack,
} from "./account-merge-slack";
import { getPgError, isForeignKeyViolationError } from "./user";

const requests = schema.accountMergeRequests;
const requestEmails = schema.accountMergeRequestEmails;
const { users } = schema;

const DEADLOCK_SQLSTATE = "40P01";
/**
 * Classes of SQLSTATE in which the database refused a statement or the commit,
 * so the merge rolled back. Any other error can also mean the connection was
 * lost after the commit was sent, and so can 40003.
 */
const ROLLED_BACK_SQLSTATE = /^(?!40003)(?:22|23|40|42|55|P0)[0-9A-Z]{3}$/;

/**
 * Turns what a merge's transaction threw into the error the caller gets, and
 * logs it unless it is a refusal. `howToCheck` is for a failure that doesn't
 * say whether the merge was committed.
 */
export const mergeFailure = (
  error: unknown,
  ids: Record<string, unknown>,
  howToCheck: string,
) => {
  if (error instanceof ORPCError) return error;
  // The raw error can hold an email, so only its kind is logged.
  const pg = getPgError(error);
  logError("api.account_merge.failed", {
    ...ids,
    pgCode: pg?.code,
    constraint: pg?.constraint_name,
    errorName: error instanceof Error ? error.name : typeof error,
  });
  if (pg?.code === DEADLOCK_SQLSTATE)
    return refuseMerge(
      "CONFLICT",
      AccountMergeRefusal.busy,
      "Someone was changing the same records. Nothing was merged; try again.",
    );
  if (isForeignKeyViolationError(error))
    return refuseMerge(
      "CONFLICT",
      AccountMergeRefusal.stillReferenced,
      "Another record still belongs to one of the old accounts, and the merge can't move it. Nothing was merged.",
    );
  return new ORPCError("INTERNAL_SERVER_ERROR", {
    message: ROLLED_BACK_SQLSTATE.test(pg?.code ?? "")
      ? "The merge failed and nothing was changed."
      : `The merge may not have finished. ${howToCheck}`,
  });
};

/** What moved, as phrases for an email: "12 past workouts", "1 role". */
export const describeMoved = (summary: MergeSummary) => {
  const total = (category: MergeSummary["roles"]) =>
    category.moving.reduce((sum, item) => sum + item.count, 0);
  const counts: [number, string, string][] = [
    [summary.attendance.moving.attended, "past workout", "past workouts"],
    [summary.attendance.moving.planned, "planned workout", "planned workouts"],
    [total(summary.roles), "role", "roles"],
    [total(summary.positions), "position", "positions"],
    [total(summary.achievements), "achievement", "achievements"],
    [
      total(summary.expansionRequests),
      "expansion request",
      "expansion requests",
    ],
    [total(summary.apiKeys), "API key", "API keys"],
    [total(summary.slackIdentities), "Slack profile", "Slack profiles"],
  ];
  return counts
    .filter(([count]) => count > 0)
    .map(([count, one, many]) => `${count} ${count === 1 ? one : many}`);
};

/** Tells the kept email and each old email that the merge is done. */
export const notifyMerged = (requestId: number, summary: MergeSummary) => {
  const { email: keptEmail, f3Name: keptF3Name } = summary.keptAccount;
  const oldEmails = summary.oldAccounts.map((old) => withoutPadding(old.email));
  const shared = { keptEmail, keptF3Name, moved: describeMoved(summary) };
  const send = (to: string, about: string[], audience: "kept" | "old") =>
    mail.sendTemplateMessages(Templates.accountMergeCompleted, {
      to,
      audience,
      oldEmails: about,
      ...shared,
    });
  return notify("completed", requestId, [
    send(withoutPadding(keptEmail), oldEmails, "kept"),
    ...oldEmails.map((email) => send(email, [email], "old")),
  ]);
};

/**
 * Refuses unless every old email is proven and its account still has it. An
 * email that left its account has to be proven again, by whoever has it now:
 * that change is saved, although the call is refused.
 */
const checkProofs = async (
  db: AppDb,
  userId: number,
  requestId: number,
): Promise<MergeAccountRef[]> => {
  const { olds, moved } = await db.transaction(async (tx) => {
    await lockOwnRequest(tx, userId, requestId);
    const rows = await tx
      .select({ row: requestEmails, currentEmail: users.email })
      .from(requestEmails)
      .leftJoin(users, eq(users.id, requestEmails.oldUserId))
      .where(eq(requestEmails.requestId, requestId))
      .orderBy(asc(requestEmails.id));

    const unproven = rows.filter(({ row }) => !isProven(row));
    if (unproven.length > 0)
      throw refuse(
        "PRECONDITION_FAILED",
        MergeRequestRefusal.emailsNotProven,
        "Every old email has to be proven before the accounts can be merged.",
        { emails: unproven.map(({ row }) => row.oldEmail) },
      );

    const olds: MergeAccountRef[] = [];
    const moved: string[] = [];
    for (const { row, currentEmail } of rows) {
      if (row.oldUserId === null || currentEmail === null) throw accountGone();
      if (comparableEmail(currentEmail) === comparableEmail(row.oldEmail))
        olds.push({ userId: row.oldUserId, email: row.oldEmail });
      else moved.push(row.oldEmail);
    }
    const taken = [userId, ...olds.map((old) => old.userId)];
    for (const email of moved) {
      const [holder] = await tx
        .select({ id: users.id })
        .from(users)
        .where(sql`btrim(${users.email}::text)::citext = ${email}`);
      await tx
        .update(requestEmails)
        .set({
          // Without an account of its own, the email can't be proven again.
          oldUserId: holder && !taken.includes(holder.id) ? holder.id : null,
          status: "awaiting_code",
          verifiedAt: null,
          codeHash: null,
          codeExpiresAt: null,
          slackResult: null,
        })
        .where(
          and(
            eq(requestEmails.requestId, requestId),
            eq(requestEmails.oldEmail, email),
          ),
        );
    }
    return { olds, moved };
  });
  if (moved.length > 0)
    throw refuseMerge(
      "CONFLICT",
      AccountMergeRefusal.accountChanged,
      "An old account no longer has the email you listed. Nothing was merged. Prove that email again, or cancel this request and start a new one.",
      { emails: moved },
    );
  return olds;
};

/** Merges the accounts of the caller's own open request into theirs. */
export const runMergeRequest = async (
  db: AppDb,
  userId: number,
  requestId: number,
): Promise<{ request: MergeRequest; summary: MergeSummary }> => {
  await expireRequests(db, eq(requests.keptUserId, userId));
  const olds = await checkProofs(db, userId, requestId);
  const slack = await checkRequestSlack(db, requestId);
  refuseUnclearSlack(slack);

  const ids = {
    requestId,
    keptUserId: userId,
    oldUserIds: olds.map((old) => old.userId),
  };
  let summary: MergeSummary;
  try {
    summary = await db.transaction(async (tx) => {
      // Locked first: a second call waits here, then finds the request closed.
      // So does a decline, which therefore either stops the merge or fails.
      await lockOwnRequest(tx, userId, requestId);
      const [kept] = await tx
        .select({ userId: users.id, email: users.email })
        .from(users)
        .where(eq(users.id, userId));
      if (!kept) throw new ORPCError("UNAUTHORIZED");
      const params: MergeParams = { kept, olds, requestId };
      await lockMergeAccounts(tx, params);
      await refuseUncheckedSlack(tx, olds, slack);
      const merged = await executeMerge(tx, params);
      await tx
        .update(requests)
        .set({ status: "completed" })
        .where(eq(requests.id, requestId));
      return merged;
    });
  } catch (error) {
    throw mergeFailure(
      error,
      ids,
      "Read your merge request again to see whether it is completed.",
    );
  }
  logInfo("api.account_merge.completed", ids);
  await notifyMerged(requestId, summary);
  return { request: (await getMergeRequest(db, userId, requestId))!, summary };
};
