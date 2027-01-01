import { ORPCError } from "@orpc/server";
import { z } from "zod";

import {
  aliasedTable,
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  schema,
  sql,
} from "@acme/db";
import type { SQL } from "@acme/db";
import type { AppDb } from "@acme/db/client";
import { mail, Templates } from "@acme/mail";
import {
  AccountMergeEmailStatus,
  AccountMergeRequestStatus,
} from "@acme/shared/app/enums";

import { logError, logInfo } from "../logger";
import type { MergeTx } from "./account-merge";
import {
  accountGone,
  declineToken,
  expireRequests,
  getAccountName,
  hashToken,
  lockEmail,
  MergeRequestRefusal,
  notFound,
  notify,
  refuse,
  requestClosed,
  toIso,
  utcNow,
} from "./account-merge-requests";
import { getDeclineUrl } from "./me-url";

const HOLD_HOURS = 72;
/** How long a request stays open once an override's hold has ended. */
const DAYS_AFTER_HOLD = 7;

const requests = schema.accountMergeRequests;
const requestEmails = schema.accountMergeRequestEmails;
const retired = schema.retiredEmails;
const { users } = schema;

const actionSchema = (what: string) =>
  z
    .object({
      by: z
        .string()
        .nullable()
        .describe("The admin's F3 name or email. Null if the user is deleted."),
      reason: z.string().describe("The reason the admin gave."),
      at: z.string().describe(`When ${what} (ISO 8601).`),
    })
    .nullable();

const pageSchema = {
  search: z
    .string()
    .trim()
    .max(320)
    .optional()
    .describe("Part of an email. Case-insensitive."),
  pageIndex: z.coerce
    .number()
    .int()
    .min(0)
    .max(100_000)
    .default(0)
    .describe("Zero-based page index. Defaults to 0."),
  pageSize: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(20)
    .describe("Items per page, at most 100. Defaults to 20."),
};

export const adminMergeListInput = z.object({
  status: z
    .enum(AccountMergeRequestStatus)
    .describe("Only requests with this status."),
  ...pageSchema,
});
export const retiredEmailListInput = z.object(pageSchema);

export const adminMergeListOutput = z.object({
  totalCount: z.number().describe("How many requests match."),
  requests: z
    .array(
      z.object({
        id: z.number().describe("Merge request ID."),
        status: z
          .enum(AccountMergeRequestStatus)
          .describe("The request's status."),
        keptEmail: z.string().describe("Email of the account that is kept."),
        keptF3Name: z
          .string()
          .nullable()
          .describe("F3 name of the account that is kept."),
        created: z.string().describe("When it was made (ISO 8601)."),
        expiresAt: z.string().describe("When it expires (ISO 8601)."),
        emails: z
          .array(
            z.object({
              id: z.number().describe("ID to use to override or clear it."),
              email: z.string().describe("The old email."),
              status: z
                .enum(AccountMergeEmailStatus)
                .describe("How far proving this email has got."),
              accountExists: z
                .boolean()
                .describe("Whether the old account still exists."),
              codesSent: z.number().describe("How many codes were sent."),
              holdUntil: z
                .string()
                .nullable()
                .describe("When an override takes effect, or null if none."),
              declinedAt: z
                .string()
                .nullable()
                .describe("When its owner declined, or null if they didn't."),
              override: actionSchema("it was overridden").describe(
                "The override, or null if none.",
              ),
              declineCleared: actionSchema("it was cleared").describe(
                "How the decline was cleared, or null if it wasn't.",
              ),
            }),
          )
          .describe("The old emails in the request."),
      }),
    )
    .describe("Requests, newest first."),
});

export const retiredEmailListOutput = z.object({
  totalCount: z.number().describe("How many retired emails match."),
  retiredEmails: z
    .array(
      z.object({
        email: z.string().describe("The retired email."),
        mergedIntoEmail: z
          .string()
          .nullable()
          .describe("The account it was merged into. Null if it is deleted."),
        retiredAt: z.string().describe("When it was retired (ISO 8601)."),
        lifted: actionSchema("it was lifted").describe(
          "How it was lifted, or null while it is retired.",
        ),
      }),
    )
    .describe("Retired emails, newest first."),
});

/** Matches the text itself, so `%` and `_` in an address aren't wildcards. */
const contains = (column: SQL | typeof users.email, search: string) =>
  sql`strpos(lower(${column}::text), lower(${search})) > 0`;

const actionOf = (
  by: string | null,
  reason: string | null,
  at: string | null,
) => (reason !== null && at !== null ? { by, reason, at: toIso(at) } : null);

export const listMergeRequests = async (
  db: AppDb,
  input: z.infer<typeof adminMergeListInput>,
): Promise<z.infer<typeof adminMergeListOutput>> => {
  await expireRequests(db);
  const where = and(
    eq(requests.status, input.status),
    input.search
      ? or(
          contains(users.email, input.search),
          exists(
            db
              .select({ id: requestEmails.id })
              .from(requestEmails)
              .where(
                and(
                  eq(requestEmails.requestId, requests.id),
                  contains(sql`${requestEmails.oldEmail}`, input.search),
                ),
              ),
          ),
        )
      : undefined,
  );
  const [total] = await db
    .select({ count: count() })
    .from(requests)
    .innerJoin(users, eq(users.id, requests.keptUserId))
    .where(where);
  const page = await db
    .select({
      id: requests.id,
      status: requests.status,
      created: requests.created,
      expiresAt: requests.expiresAt,
      keptEmail: users.email,
      keptF3Name: users.f3Name,
    })
    .from(requests)
    .innerJoin(users, eq(users.id, requests.keptUserId))
    .where(where)
    .orderBy(desc(requests.id))
    .limit(input.pageSize)
    .offset(input.pageIndex * input.pageSize);

  const overrider = aliasedTable(users, "overrider");
  const clearer = aliasedTable(users, "clearer");
  const emails = await db
    .select({
      row: requestEmails,
      overriddenBy: sql<
        string | null
      >`coalesce(${overrider.f3Name}, ${overrider.email}::text)`,
      clearedBy: sql<
        string | null
      >`coalesce(${clearer.f3Name}, ${clearer.email}::text)`,
    })
    .from(requestEmails)
    .leftJoin(overrider, eq(overrider.id, requestEmails.overrideByUserId))
    .leftJoin(clearer, eq(clearer.id, requestEmails.declineClearedByUserId))
    .where(
      inArray(
        requestEmails.requestId,
        page.map((request) => request.id),
      ),
    )
    .orderBy(asc(requestEmails.id));

  return {
    totalCount: total?.count ?? 0,
    requests: page.map((request) => ({
      ...request,
      created: toIso(request.created),
      expiresAt: toIso(request.expiresAt),
      emails: emails
        .filter(({ row }) => row.requestId === request.id)
        .map(({ row, overriddenBy, clearedBy }) => ({
          id: row.id,
          email: row.oldEmail,
          status: row.status,
          accountExists: row.oldUserId !== null,
          codesSent: row.codeSentAt.length,
          holdUntil: row.overrideHoldUntil && toIso(row.overrideHoldUntil),
          declinedAt: row.declinedAt && toIso(row.declinedAt),
          override: actionOf(overriddenBy, row.overrideReason, row.overrideAt),
          declineCleared: actionOf(
            clearedBy,
            row.declineClearedReason,
            row.declineClearedAt,
          ),
        })),
    })),
  };
};

interface AdminAction {
  adminId: number;
  reason: string;
}

/** Locks the request an email belongs to, then reads both as they are now. */
const lockRequestOfEmail = async (tx: MergeTx, emailId: number) => {
  const [found] = await tx
    .select({ requestId: requestEmails.requestId })
    .from(requestEmails)
    .where(eq(requestEmails.id, emailId));
  if (!found) throw notFound();
  const [request] = await tx
    .select()
    .from(requests)
    .where(eq(requests.id, found.requestId))
    .for("update");
  const [email] = await tx
    .select()
    .from(requestEmails)
    .where(eq(requestEmails.id, emailId));
  if (!request || !email) throw notFound();
  return { request, email };
};

/**
 * Lets an email its owner can't read count as proven once the hold ends. The
 * hold gives whoever does read it time to decline, so the override is taken
 * back when that address can't be told.
 */
export const overrideMergeEmail = async (
  db: AppDb,
  emailId: number,
  { adminId, reason }: AdminAction,
) => {
  await expireRequests(db);
  const { requestId, oldEmail, holdUntil, expiresAt, code, account } =
    await db.transaction(async (tx) => {
      const { request, email } = await lockRequestOfEmail(tx, emailId);
      if (request.status !== "open") throw requestClosed(request.status);
      // Its time can run out while this waits for the lock.
      if (new Date(toIso(request.expiresAt)) <= new Date())
        throw requestClosed("expired");
      if (email.oldUserId === null) throw accountGone();
      if (email.status !== "awaiting_code")
        throw refuse(
          "CONFLICT",
          MergeRequestRefusal.emailAlreadyVerified,
          "This email is already proven or overridden.",
        );
      await lockEmail(tx, email.oldEmail);
      const [other] = await tx
        .select({ id: requests.id })
        .from(requestEmails)
        .innerJoin(requests, eq(requests.id, requestEmails.requestId))
        .where(
          and(
            eq(requests.status, "open"),
            ne(requests.id, request.id),
            eq(requestEmails.oldEmail, email.oldEmail),
            inArray(requestEmails.status, ["verified", "override_hold"]),
          ),
        )
        .limit(1);
      if (other)
        throw refuse(
          "CONFLICT",
          MergeRequestRefusal.emailInOpenRequest,
          `This email is already proven or overridden in merge request ${other.id}.`,
          { requestId: other.id },
        );
      const account = await getAccountName(tx, request.keptUserId);
      const [changed] = await tx
        .update(requestEmails)
        .set({
          status: "override_hold",
          overrideByUserId: adminId,
          overrideReason: reason,
          overrideAt: utcNow,
          overrideHoldUntil: sql`${utcNow} + make_interval(hours => ${HOLD_HOURS})`,
          codeHash: null,
          codeExpiresAt: null,
          declineTokenHash: hashToken(declineToken(emailId)),
        })
        .where(eq(requestEmails.id, emailId))
        .returning({ holdUntil: requestEmails.overrideHoldUntil });
      await tx
        .update(requests)
        .set({
          expiresAt: sql`greatest(${requests.expiresAt}, ${utcNow} + make_interval(hours => ${HOLD_HOURS}, days => ${DAYS_AFTER_HOLD}))`,
        })
        .where(eq(requests.id, request.id));
      return {
        requestId: request.id,
        oldEmail: email.oldEmail,
        holdUntil: changed!.holdUntil!,
        expiresAt: request.expiresAt,
        code: {
          codeHash: email.codeHash,
          codeExpiresAt: email.codeExpiresAt,
        },
        account,
      };
    });

  const ids = { requestId, emailId, adminId };
  const message = {
    oldEmail,
    holdUntil: toIso(holdUntil),
    ...account,
  };
  try {
    await mail.sendTemplateMessages(Templates.accountMergeOverridden, {
      to: oldEmail,
      audience: "oldEmail",
      declineUrl: getDeclineUrl(declineToken(emailId)),
      ...message,
    });
  } catch {
    // The mail error can hold the address, so it isn't logged.
    logError("api.account_merge.override_notice_failed", ids);
    await db.transaction(async (tx) => {
      // Locked first, as every writer does, so another override can't slip in
      // between the two statements below.
      await tx
        .select({ id: requests.id })
        .from(requests)
        .where(eq(requests.id, requestId))
        .for("update");
      const [undone] = await tx
        .update(requestEmails)
        .set({
          ...code,
          status: "awaiting_code",
          overrideByUserId: null,
          overrideReason: null,
          overrideAt: null,
          overrideHoldUntil: null,
        })
        .where(
          and(
            eq(requestEmails.id, emailId),
            eq(requestEmails.status, "override_hold"),
            eq(requestEmails.overrideHoldUntil, holdUntil),
          ),
        )
        .returning({ id: requestEmails.id });
      if (!undone) return;
      // Another override on this request needs the later expiry it was given.
      const [held] = await tx
        .select({ id: requestEmails.id })
        .from(requestEmails)
        .where(
          and(
            eq(requestEmails.requestId, requestId),
            eq(requestEmails.status, "override_hold"),
          ),
        )
        .limit(1);
      if (!held)
        await tx
          .update(requests)
          .set({ expiresAt })
          .where(eq(requests.id, requestId));
    });
    throw new ORPCError("BAD_GATEWAY", {
      message:
        "The old email could not be told, so the override was not saved. Try again.",
    });
  }
  logInfo("api.account_merge.override_started", ids);
  await notify("overridden", requestId, [
    mail.sendTemplateMessages(Templates.accountMergeOverridden, {
      to: account.keptEmail,
      audience: "requester",
      ...message,
    }),
  ]);
  return { holdUntil: message.holdUntil };
};

/** Lets the requester list an email again after its owner declined. */
export const clearMergeDecline = async (
  db: AppDb,
  emailId: number,
  { adminId, reason }: AdminAction,
) => {
  const requestId = await db.transaction(async (tx) => {
    const { request } = await lockRequestOfEmail(tx, emailId);
    const [cleared] = await tx
      .update(requestEmails)
      .set({
        declineClearedByUserId: adminId,
        declineClearedReason: reason,
        declineClearedAt: utcNow,
      })
      .where(
        and(
          eq(requestEmails.id, emailId),
          isNotNull(requestEmails.declinedAt),
          isNull(requestEmails.declineClearedAt),
        ),
      )
      .returning({ id: requestEmails.id });
    if (!cleared)
      throw refuse(
        "CONFLICT",
        MergeRequestRefusal.notDeclined,
        "This email has no decline to clear.",
      );
    return request.id;
  });
  logInfo("api.account_merge.decline_cleared", { requestId, emailId, adminId });
};

export const listRetiredEmails = async (
  db: AppDb,
  input: z.infer<typeof retiredEmailListInput>,
): Promise<z.infer<typeof retiredEmailListOutput>> => {
  const where = input.search
    ? contains(sql`${retired.email}`, input.search)
    : undefined;
  const [total] = await db
    .select({ count: count() })
    .from(retired)
    .where(where);
  const lifter = aliasedTable(users, "lifter");
  const rows = await db
    .select({
      row: retired,
      mergedIntoEmail: users.email,
      liftedBy: sql<
        string | null
      >`coalesce(${lifter.f3Name}, ${lifter.email}::text)`,
    })
    .from(retired)
    .leftJoin(users, eq(users.id, retired.retiredIntoUserId))
    .leftJoin(lifter, eq(lifter.id, retired.liftedByUserId))
    .where(where)
    .orderBy(desc(retired.retiredAt), asc(retired.email))
    .limit(input.pageSize)
    .offset(input.pageIndex * input.pageSize);
  return {
    totalCount: total?.count ?? 0,
    retiredEmails: rows.map(({ row, mergedIntoEmail, liftedBy }) => ({
      email: row.email,
      mergedIntoEmail,
      retiredAt: toIso(row.retiredAt),
      lifted: actionOf(liftedBy, row.liftReason, row.liftedAt),
    })),
  };
};

/** Lets a merged-away email be registered again, as a new account. */
export const liftRetiredEmail = async (
  db: AppDb,
  email: string,
  { adminId, reason }: AdminAction,
) => {
  const [lifted] = await db
    .update(retired)
    .set({ liftedByUserId: adminId, liftReason: reason, liftedAt: utcNow })
    .where(and(eq(retired.email, email), isNull(retired.liftedAt)))
    .returning({ mergedIntoUserId: retired.retiredIntoUserId });
  if (!lifted)
    throw new ORPCError("NOT_FOUND", {
      message: "This email is not retired, or was already lifted.",
    });
  logInfo("api.account_merge.retirement_lifted", {
    mergedIntoUserId: lifted.mergedIntoUserId,
    adminId,
  });
};
