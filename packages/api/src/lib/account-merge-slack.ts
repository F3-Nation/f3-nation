import { z } from "zod";

import { and, asc, desc, eq, inArray, isNull, or, schema, sql } from "@acme/db";
import type { AppDb } from "@acme/db/client";

import { logWarn } from "../logger";
import type { MergeAccountRef, MergeTx } from "./account-merge";
import {
  AccountMergeRefusal,
  comparableEmail,
  refuseMerge,
} from "./account-merge";

/**
 * Finds the Slack profiles that would bring an old account back: a workspace
 * whose member still has the old email makes the Slackbot create an account
 * for it.
 */

const SLACK_TIMEOUT_MS = 5_000;

const slackStatus = z.enum([
  "clear",
  "holds_email",
  "could_not_check",
  "check_failed",
]);
type SlackStatus = z.infer<typeof slackStatus>;

export const slackResultSchema = z.array(
  z.object({
    workspace: z
      .string()
      .nullable()
      .describe("Slack workspace name, or null if unknown."),
    userName: z.string().describe("Name of the Slack profile."),
    status: slackStatus.describe(
      "clear: deactivated, or it has another email. holds_email: it still has an old email, which blocks the merge. could_not_check: F3's Slack app has no access to that workspace, which doesn't block. check_failed: Slack didn't answer, which blocks until a check succeeds.",
    ),
  }),
);
export type SlackResult = z.infer<typeof slackResultSchema>;

/** Whether nothing in the result blocks a merge. */
export const isSlackClear = (result: SlackResult) =>
  result.every(
    ({ status }) => status === "clear" || status === "could_not_check",
  );

// Slack's own words for a profile that is gone from the workspace.
const GONE = new Set(["user_not_found", "users_not_found", "user_not_visible"]);
// Waiting wouldn't help: F3 may never get access again. If it does, by a
// reinstall or a renewed token, the retired email still stops a new account.
const NO_ACCESS = new Set([
  "access_denied",
  "account_inactive",
  "invalid_auth",
  "missing_scope",
  "no_permission",
  "not_authed",
  "team_access_not_granted",
  "token_expired",
  "token_revoked",
]);

const usersInfoSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
  user: z
    .object({
      deleted: z.boolean().optional(),
      profile: z.object({ email: z.string().optional() }).optional(),
    })
    .optional(),
});

const loadToken = async (db: AppDb, teamId: string) => {
  const spaces = await db
    .select({
      workspace: schema.slackSpaces.workspaceName,
      token: schema.slackSpaces.botToken,
    })
    .from(schema.slackSpaces)
    .where(eq(schema.slackSpaces.teamId, teamId))
    .orderBy(desc(schema.slackSpaces.id));
  return {
    workspace: spaces.find((space) => space.workspace)?.workspace ?? null,
    token: spaces.map((space) => space.token?.trim()).find(Boolean),
  };
};

const askSlack = async (token: string, slackId: string) => {
  const response = await fetch(
    `https://slack.com/api/users.info?user=${encodeURIComponent(slackId)}`,
    {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
    },
  );
  return usersInfoSchema.parse(await response.json());
};

const checkIdentity = async (
  db: AppDb,
  identity: { slackId: string; teamId: string },
  oldEmails: string[],
): Promise<{ workspace: string | null; status: SlackStatus }> => {
  const { workspace, token } = await loadToken(db, identity.teamId);
  if (!token) return { workspace, status: "could_not_check" };

  let reason: string;
  try {
    let answer = await askSlack(token, identity.slackId);
    if (answer.error === "token_revoked" || answer.error === "token_expired") {
      // The Slackbot replaces tokens, so this one may have just been retired.
      const { token: current } = await loadToken(db, identity.teamId);
      if (current && current !== token)
        answer = await askSlack(current, identity.slackId);
    }
    if (answer.ok && answer.user) {
      const { deleted, profile } = answer.user;
      if (deleted) return { workspace, status: "clear" };
      // Slack leaves the email out when the app may not read it.
      if (!profile?.email) return { workspace, status: "could_not_check" };
      const held = oldEmails.includes(comparableEmail(profile.email));
      return { workspace, status: held ? "holds_email" : "clear" };
    }
    reason = answer.error ?? "unknown_error";
    if (GONE.has(reason)) return { workspace, status: "clear" };
    if (NO_ACCESS.has(reason)) return { workspace, status: "could_not_check" };
  } catch (error) {
    reason = error instanceof Error ? error.name : "unknown_error";
  }
  logWarn("api.account_merge.slack_check_failed", {
    slackTeamId: identity.teamId,
    reason,
  });
  return { workspace, status: "check_failed" };
};

/** Slack profiles linked to an old account, or stored with its email. */
const loadIdentities = (db: AppDb | MergeTx, olds: MergeAccountRef[]) => {
  const { slackUsers } = schema;
  const storedEmail = sql<string>`lower(trim(${slackUsers.email}))`;
  return db
    .select({
      id: slackUsers.id,
      slackId: slackUsers.slackId,
      teamId: slackUsers.slackTeamId,
      userName: slackUsers.userName,
      userId: slackUsers.userId,
      email: storedEmail,
    })
    .from(slackUsers)
    .where(
      or(
        inArray(
          slackUsers.userId,
          olds.map((old) => old.userId),
        ),
        inArray(
          storedEmail,
          olds.map((old) => comparableEmail(old.email)),
        ),
      ),
    )
    .orderBy(asc(slackUsers.id));
};

export interface SlackCheck {
  /** One result per old account, in the order given. */
  results: SlackResult[];
  /** Ids of the Slack profiles that were checked. */
  checkedIds: number[];
}

/**
 * Asks Slack about every profile of the old accounts. It makes network calls,
 * so it runs outside any transaction.
 */
export const checkSlack = async (
  db: AppDb,
  olds: MergeAccountRef[],
): Promise<SlackCheck> => {
  const identities = await loadIdentities(db, olds);
  // All of them: a profile of one old account can have another's email.
  const oldEmails = olds.map((old) => comparableEmail(old.email));
  const results = await Promise.all(
    olds.map((old) => {
      const oldEmail = comparableEmail(old.email);
      return Promise.all(
        identities
          .filter(
            (identity) =>
              identity.userId === old.userId || identity.email === oldEmail,
          )
          .map(async (identity) => ({
            userName: identity.userName,
            ...(await checkIdentity(db, identity, oldEmails)),
          })),
      );
    }),
  );
  return { results, checkedIds: identities.map((identity) => identity.id) };
};

/** Refuses a merge while a Slack profile holds an old email. */
export const refuseUnclearSlack = ({ results }: SlackCheck) => {
  const blocking = results.flat().filter((result) => !isSlackClear([result]));
  if (blocking.length > 0)
    throw refuseMerge(
      "PRECONDITION_FAILED",
      AccountMergeRefusal.slackNotClear,
      "A Slack profile still has an old email, or Slack could not be asked. Change the email on that profile or deactivate it, then try again.",
      { slack: blocking },
    );
};

/** Refuses a merge if a Slack profile appeared after the check. */
export const refuseUncheckedSlack = async (
  tx: MergeTx,
  olds: MergeAccountRef[],
  { checkedIds }: SlackCheck,
) => {
  const identities = await loadIdentities(tx, olds);
  if (identities.some((identity) => !checkedIds.includes(identity.id)))
    throw refuseMerge(
      "CONFLICT",
      AccountMergeRefusal.dataChanged,
      "A Slack profile was linked to an old account while it was being merged. Nothing was merged; try again.",
      { categories: ["slackIdentities"] },
    );
};

/**
 * Checks Slack for an open request and stores the result on each old email. A
 * result is dropped if, while Slack was answering, the request closed, a later
 * check started, or the email was given to another account.
 */
export const checkRequestSlack = async (
  db: AppDb,
  requestId: number,
  /** The accounts to check, when the caller has already read them. */
  accounts?: MergeAccountRef[],
): Promise<SlackCheck> => {
  const requests = schema.accountMergeRequests;
  const emails = schema.accountMergeRequestEmails;
  const [started] = await db
    .update(requests)
    .set({ slackCheckedAt: sql`timezone('utc'::text, clock_timestamp())` })
    .where(and(eq(requests.id, requestId), eq(requests.status, "open")))
    .returning({ at: requests.slackCheckedAt });
  const olds = accounts ?? (await loadRequestAccounts(db, requestId));
  const check = await checkSlack(db, olds);
  await db.transaction(async (tx) => {
    const [current] = await tx
      .select({ status: requests.status, at: requests.slackCheckedAt })
      .from(requests)
      .where(eq(requests.id, requestId))
      .for("update");
    if (!started || current?.status !== "open" || current.at !== started.at)
      return;
    for (const [index, old] of olds.entries())
      await tx
        .update(emails)
        .set({ slackResult: check.results[index] })
        .where(
          and(
            eq(emails.requestId, requestId),
            eq(emails.oldEmail, old.email),
            old.userId === NO_ACCOUNT
              ? isNull(emails.oldUserId)
              : eq(emails.oldUserId, old.userId),
          ),
        );
  });
  return check;
};

/** Stands for a deleted account: it has no linked profile, but one can still hold its email. */
const NO_ACCOUNT = -1;

const loadRequestAccounts = async (
  db: AppDb,
  requestId: number,
): Promise<MergeAccountRef[]> => {
  const emails = schema.accountMergeRequestEmails;
  const rows = await db
    .select({
      userId: emails.oldUserId,
      email: emails.oldEmail,
    })
    .from(emails)
    .where(eq(emails.requestId, requestId))
    .orderBy(asc(emails.id));
  return rows.map((row) => ({ ...row, userId: row.userId ?? NO_ACCOUNT }));
};

/**
 * Checks Slack again for an open request. Returns false when the request was
 * checked less than a minute ago.
 */
export const refreshRequestSlack = async (db: AppDb, requestId: number) => {
  const requests = schema.accountMergeRequests;
  const now = sql`timezone('utc'::text, now())`;
  const [claimed] = await db
    .update(requests)
    .set({ slackCheckedAt: now })
    .where(
      and(
        eq(requests.id, requestId),
        eq(requests.status, "open"),
        sql`(${requests.slackCheckedAt} IS NULL OR ${requests.slackCheckedAt} <= ${now} - interval '1 minute')`,
      ),
    )
    .returning({ id: requests.id });
  if (!claimed) return false;

  await checkRequestSlack(db, requestId);
  return true;
};
