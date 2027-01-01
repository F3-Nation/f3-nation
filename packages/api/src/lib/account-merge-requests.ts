import {
  createHash,
  createHmac,
  randomInt,
  timingSafeEqual,
} from "node:crypto";
import { MemoryRatelimiter } from "@orpc/experimental-ratelimit/memory";
import { ORPCError } from "@orpc/server";
import { z } from "zod";

import type { SQL } from "@acme/db";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  schema,
  sql,
} from "@acme/db";
import type { AppDb } from "@acme/db/client";
import { env } from "@acme/env";
import { mail, Templates } from "@acme/mail";
import {
  AccountMergeEmailStatus,
  AccountMergeRequestStatus,
} from "@acme/shared/app/enums";

import { logError, logInfo } from "../logger";
import type { MergeParams, MergeTx } from "./account-merge";
import {
  emailIsProven,
  lockMergeAccounts,
  mergeSummarySchema,
  previewMerge,
  resolveMergeAccounts,
  withoutPadding,
} from "./account-merge";
import { refreshRequestSlack, slackResultSchema } from "./account-merge-slack";
import { getDeclineUrl } from "./me-url";

const REQUEST_DAYS = 14;
const CODE_MINUTES = 10;
const MAX_CODES_PER_DAY = 5;
const MAX_WRONG_CODES = 5;

/**
 * A refusal says which emails have no account, so attempts are limited per
 * user. Each server instance counts on its own.
 */
const createLimiter = new MemoryRatelimiter({
  maxRequests: 20,
  window: 60 * 60 * 1000,
});

const requests = schema.accountMergeRequests;
const requestEmails = schema.accountMergeRequestEmails;
type RequestRow = typeof requests.$inferSelect;
type EmailRow = typeof requestEmails.$inferSelect;

/** Machine-readable reasons a request call is refused, in `data.reason`. */
export const MergeRequestRefusal = {
  accountGone: "account_gone",
  codeExpired: "code_expired",
  codeWrong: "code_wrong",
  declined: "declined",
  emailAlreadyVerified: "email_already_verified",
  emailHasOpenRequest: "email_has_open_request",
  emailInOpenRequest: "email_in_open_request",
  emailsNotProven: "emails_not_proven",
  listedInOpenRequest: "listed_in_open_request",
  notDeclined: "not_declined",
  requestClosed: "request_closed",
  requestOpen: "request_open",
  slackCheckedRecently: "slack_checked_recently",
  tooManyCodes: "too_many_codes",
  tooManyRequests: "too_many_requests",
} as const;

export const refuse = (
  code:
    | "BAD_REQUEST"
    | "CONFLICT"
    | "FORBIDDEN"
    | "PRECONDITION_FAILED"
    | "TOO_MANY_REQUESTS",
  reason: (typeof MergeRequestRefusal)[keyof typeof MergeRequestRefusal],
  message: string,
  details: Record<string, unknown> = {},
) => new ORPCError(code, { message, data: { reason, ...details } });

export const utcNow = sql`timezone('utc'::text, now())`;
/** The database stores UTC timestamps without a zone. */
export const toIso = (value: string) =>
  new Date(`${value.replace(" ", "T")}Z`).toISOString();

// ---------------------------------------------------------------------------
// Codes and tokens
// ---------------------------------------------------------------------------

const secret = () => {
  if (!env.AUTH_SECRET)
    throw new ORPCError("INTERNAL_SERVER_ERROR", {
      message: "Account merges are not configured.",
    });
  return env.AUTH_SECRET;
};

/** Keyed, because a 6-digit code could be guessed from a plain hash. */
const hashCode = (emailId: number, code: string) =>
  createHmac("sha256", secret())
    .update(`account-merge-code:${emailId}:${code}`)
    .digest("hex");

/**
 * Derived from the row, so the link in every email about one old address stays
 * the same and an earlier email's link keeps working.
 */
export const declineToken = (emailId: number) =>
  createHmac("sha256", secret())
    .update(`account-merge-decline:${emailId}`)
    .digest("base64url");

export const hashToken = (token: string) =>
  createHash("sha256").update(token).digest("hex");

const sameHash = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// ---------------------------------------------------------------------------
// Reading requests
// ---------------------------------------------------------------------------

/**
 * Closes requests whose time is up. Every read and write calls this first,
 * outside its own transaction, so a refusal can't undo it.
 */
export const expireRequests = (db: AppDb, where?: SQL) =>
  db
    .update(requests)
    .set({ status: "expired" })
    .where(
      and(eq(requests.status, "open"), lte(requests.expiresAt, utcNow), where),
    );

export const notFound = () =>
  new ORPCError("NOT_FOUND", { message: "Merge request not found." });

export const requestClosed = (status: RequestRow["status"]) =>
  refuse(
    "CONFLICT",
    MergeRequestRefusal.requestClosed,
    "This merge request is no longer open.",
    { status },
  );

export const accountGone = () =>
  refuse(
    "CONFLICT",
    MergeRequestRefusal.accountGone,
    "This email's account no longer exists, for example because it was merged elsewhere. Cancel this request and start a new one.",
  );

/** Locks the caller's own open request, or refuses. */
export const lockOwnRequest = async (
  tx: MergeTx,
  userId: number,
  requestId: number,
) => {
  const [request] = await tx
    .select()
    .from(requests)
    .where(and(eq(requests.id, requestId), eq(requests.keptUserId, userId)))
    .for("update");
  if (!request) throw notFound();
  if (request.status !== "open") throw requestClosed(request.status);
  // Its time can run out after the caller's own expireRequests().
  if (new Date(toIso(request.expiresAt)) <= new Date())
    throw requestClosed("expired");
  return request;
};

const lockOwnEmail = async (
  tx: MergeTx,
  userId: number,
  { requestId, email }: { requestId: number; email: string },
) => {
  await lockOwnRequest(tx, userId, requestId);
  const [row] = await tx
    .select()
    .from(requestEmails)
    .where(
      and(
        eq(requestEmails.requestId, requestId),
        eq(requestEmails.oldEmail, email),
      ),
    );
  if (!row) throw notFound();
  if (row.oldUserId === null) throw accountGone();
  if (row.status === "verified")
    throw refuse(
      "CONFLICT",
      MergeRequestRefusal.emailAlreadyVerified,
      "This email is already verified.",
    );
  return row;
};

/** An email counts as proven once verified, or once its override hold ends. */
export const isProven = (row: EmailRow) =>
  row.status === "verified" ||
  (row.status === "override_hold" &&
    row.overrideHoldUntil !== null &&
    new Date(toIso(row.overrideHoldUntil)) <= new Date());

export const mergeRequestSchema = z.object({
  id: z.number().describe("Merge request ID."),
  status: z
    .enum(AccountMergeRequestStatus)
    .describe("Only an open request can be acted on."),
  expiresAt: z.string().describe("When an open request expires (ISO 8601)."),
  slackCheckedAt: z
    .string()
    .nullable()
    .describe("When Slack was last checked (ISO 8601), or null if never."),
  emails: z
    .array(
      z.object({
        email: z.string().describe("The old email."),
        status: z
          .enum(AccountMergeEmailStatus)
          .describe("How far proving this email has got."),
        codeExpiresAt: z
          .string()
          .nullable()
          .describe("When the code last sent stops working, or null if none."),
        holdUntil: z
          .string()
          .nullable()
          .describe("When an admin override takes effect, or null if none."),
        slack: slackResultSchema
          .nullable()
          .describe(
            "Slack profiles of this email's account at the last check. Null until the email is proven, and if Slack was never checked.",
          ),
      }),
    )
    .describe("The old emails in the request."),
  summary: mergeSummarySchema
    .nullable()
    .describe(
      "What merging the proven accounts would do. Null while no email is proven, and for a closed request.",
    ),
});
export type MergeRequest = z.infer<typeof mergeRequestSchema>;

/** What the requester sees of a request. */
export const viewRequest = (
  request: RequestRow,
  rows: EmailRow[],
  summary: MergeRequest["summary"],
): MergeRequest => ({
  id: request.id,
  status: request.status,
  expiresAt: toIso(request.expiresAt),
  slackCheckedAt: request.slackCheckedAt && toIso(request.slackCheckedAt),
  emails: rows.map((row) => ({
    email: row.oldEmail,
    status: row.status,
    codeExpiresAt: row.codeExpiresAt && toIso(row.codeExpiresAt),
    holdUntil: row.overrideHoldUntil && toIso(row.overrideHoldUntil),
    // Workspace names say where someone posts, so they wait for proof too.
    slack:
      isProven(row) && row.slackResult !== null
        ? slackResultSchema.parse(row.slackResult)
        : null,
  })),
  summary,
});

const readRequest = async (
  db: AppDb,
  request: RequestRow,
): Promise<MergeRequest> => {
  const rows = await db
    .select()
    .from(requestEmails)
    .where(eq(requestEmails.requestId, request.id))
    .orderBy(asc(requestEmails.id));

  // An old account's data is shown only to someone who has proven its email,
  // and only while the account still has that email.
  const provenIds = rows.filter(isProven).map((row) => row.id);
  const olds = await db
    .select({ userId: schema.users.id, email: schema.users.email })
    .from(requestEmails)
    .innerJoin(
      schema.users,
      and(
        eq(schema.users.id, requestEmails.oldUserId),
        // The account's email can still be stored with spaces around it; the
        // request's never is.
        sql`btrim(${schema.users.email}::text)::citext = ${requestEmails.oldEmail}`,
      ),
    )
    .where(inArray(requestEmails.id, provenIds))
    .orderBy(asc(requestEmails.id));
  let summary: MergeRequest["summary"] = null;
  if (request.status === "open" && olds.length > 0) {
    const [kept] = await db
      .select({ userId: schema.users.id, email: schema.users.email })
      .from(schema.users)
      .where(eq(schema.users.id, request.keptUserId));
    if (!kept) throw notFound();
    summary = await previewMerge(db, { kept, olds, requestId: request.id });
  }
  return viewRequest(request, rows, summary);
};

/** The caller's own request by id, or their latest one; null if none. */
export const getMergeRequest = async (
  db: AppDb,
  userId: number,
  requestId?: number,
): Promise<MergeRequest | null> => {
  await expireRequests(db, eq(requests.keptUserId, userId));
  const [request] = await db
    .select()
    .from(requests)
    .where(
      and(
        eq(requests.keptUserId, userId),
        requestId === undefined ? undefined : eq(requests.id, requestId),
      ),
    )
    // A merge moves the old accounts' requests here as it completes its own, so
    // they share its time and one of them can have a higher id. Its own was
    // checked with Slack, or created by an admin, later than any of theirs.
    .orderBy(
      desc(eq(requests.status, "open")),
      desc(requests.updated),
      desc(eq(requests.status, "completed")),
      desc(sql`greatest(${requests.created}, ${requests.slackCheckedAt})`),
      desc(requests.id),
    )
    .limit(1);
  if (!request) {
    if (requestId !== undefined) throw notFound();
    return null;
  }
  return readRequest(db, request);
};

// ---------------------------------------------------------------------------
// Requesting
// ---------------------------------------------------------------------------

/**
 * Several open requests can list one email. This makes the ones proving it, or
 * counting the codes sent to it, wait for each other.
 */
export const lockEmail = (tx: MergeTx, email: string) =>
  tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`account-merge:${email.toLowerCase()}`}))`,
  );

const refuseBusyAccounts = async (tx: MergeTx, { kept, olds }: MergeParams) => {
  const keptUserId = kept.userId;
  const all = [keptUserId, ...olds.map((old) => old.userId)];
  const openRequests = await tx
    .select({ keptUserId: requests.keptUserId })
    .from(requests)
    .where(and(eq(requests.status, "open"), inArray(requests.keptUserId, all)));
  const listed = await tx
    .select({
      oldUserId: requestEmails.oldUserId,
      oldEmail: requestEmails.oldEmail,
    })
    .from(requestEmails)
    .innerJoin(requests, eq(requests.id, requestEmails.requestId))
    .where(
      and(
        eq(requests.status, "open"),
        emailIsProven(),
        // By email too: a listed account can change its email, and someone else
        // can then register the old one.
        or(
          inArray(requestEmails.oldUserId, all),
          inArray(requestEmails.oldEmail, [
            kept.email,
            ...olds.map((old) => old.email),
          ]),
        ),
      ),
    );

  if (openRequests.some((row) => row.keptUserId === keptUserId))
    throw refuse(
      "CONFLICT",
      MergeRequestRefusal.requestOpen,
      "You already have an open merge request.",
    );
  if (
    listed.some(
      (row) =>
        row.oldUserId === keptUserId ||
        row.oldEmail.toLowerCase() === kept.email.toLowerCase(),
    )
  )
    throw refuse(
      "CONFLICT",
      MergeRequestRefusal.listedInOpenRequest,
      "Another open merge request has proven your account's email.",
    );
  if (openRequests.length > 0)
    throw refuse(
      "BAD_REQUEST",
      MergeRequestRefusal.emailHasOpenRequest,
      "One of these accounts has an open merge request of its own.",
    );
  if (listed.length > 0)
    throw refuse(
      "BAD_REQUEST",
      MergeRequestRefusal.emailInOpenRequest,
      "One of these emails is already proven in another open merge request.",
    );
};

export const createMergeRequest = async (
  db: AppDb,
  userId: number,
  oldEmails: string[],
): Promise<MergeRequest> => {
  if (!(await createLimiter.limit(String(userId))).success)
    throw refuse(
      "TOO_MANY_REQUESTS",
      MergeRequestRefusal.tooManyRequests,
      "You've asked for too many merges. Try again in an hour.",
    );
  await expireRequests(db);
  const [user] = await db
    .select({ email: schema.users.email })
    .from(schema.users)
    .where(eq(schema.users.id, userId));
  if (!user) throw new ORPCError("UNAUTHORIZED");
  const found = await resolveMergeAccounts(db, {
    keptEmail: user.email,
    oldEmails,
  });
  // Requests store and compare trimmed emails, whatever the account holds.
  const trimmed = (account: MergeParams["kept"]) => ({
    ...account,
    email: withoutPadding(account.email),
  });
  const accounts = {
    kept: trimmed(found.kept),
    olds: found.olds.map(trimmed),
  };
  const emails = accounts.olds.map((old) => old.email);

  const request = await db.transaction(async (tx) => {
    // Two people listing each other's accounts wait for one another here.
    await lockMergeAccounts(tx, accounts);
    const [declined] = await tx
      .select({ id: requestEmails.id })
      .from(requestEmails)
      .innerJoin(requests, eq(requests.id, requestEmails.requestId))
      .where(
        and(
          eq(requests.keptUserId, userId),
          inArray(requestEmails.oldEmail, emails),
          isNotNull(requestEmails.declinedAt),
          isNull(requestEmails.declineClearedAt),
        ),
      )
      .limit(1);
    if (declined)
      throw refuse(
        "FORBIDDEN",
        MergeRequestRefusal.declined,
        "The owner of one of these emails declined an earlier request. A nation admin has to clear that first.",
      );
    await refuseBusyAccounts(tx, accounts);

    const [created] = await tx
      .insert(requests)
      .values({
        keptUserId: userId,
        expiresAt: sql`${utcNow} + make_interval(days => ${REQUEST_DAYS})`,
      })
      .returning();
    if (!created)
      throw new ORPCError("INTERNAL_SERVER_ERROR", {
        message: "The merge request could not be created.",
      });
    await tx.insert(requestEmails).values(
      accounts.olds.map((old) => ({
        requestId: created.id,
        oldUserId: old.userId,
        oldEmail: old.email,
      })),
    );
    return created;
  });
  logInfo("api.account_merge.request_created", {
    requestId: request.id,
    keptUserId: userId,
    oldUserIds: accounts.olds.map((old) => old.userId),
  });
  try {
    await refreshRequestSlack(db, request.id);
  } catch (error) {
    // The request stands, and the requester can check Slack again. The raw
    // error can hold an email, so only its kind is logged.
    logError("api.account_merge.slack_check_errored", {
      requestId: request.id,
      errorName: error instanceof Error ? error.name : typeof error,
    });
  }
  return (await getMergeRequest(db, userId, request.id))!;
};

export const refreshMergeSlack = async (
  db: AppDb,
  userId: number,
  requestId: number,
): Promise<MergeRequest> => {
  const request = await getMergeRequest(db, userId, requestId);
  if (request?.status !== "open")
    throw requestClosed(request?.status ?? "expired");
  if (!(await refreshRequestSlack(db, requestId)))
    throw refuse(
      "TOO_MANY_REQUESTS",
      MergeRequestRefusal.slackCheckedRecently,
      "Slack was checked less than a minute ago. Try again shortly.",
    );
  return (await getMergeRequest(db, userId, requestId))!;
};

/** Forgets the codes of a request that is being cancelled or declined. */
const clearCodes = (tx: MergeTx, requestId: number) =>
  tx
    .update(requestEmails)
    .set({ codeHash: null, codeExpiresAt: null })
    .where(eq(requestEmails.requestId, requestId));

export const getAccountName = async (db: AppDb | MergeTx, userId: number) => {
  const [user] = await db
    .select({ email: schema.users.email, f3Name: schema.users.f3Name })
    .from(schema.users)
    .where(eq(schema.users.id, userId));
  if (!user) throw notFound();
  return { keptEmail: user.email, keptF3Name: user.f3Name };
};

/**
 * Sends each notice on its own, so one bad address can't stop the others. The
 * change it reports is already saved, so a failure is logged, not thrown.
 */
export const notify = async (
  notice: string,
  requestId: number,
  sends: Promise<unknown>[],
) => {
  const results = await Promise.allSettled(sends);
  const failed = results.filter((result) => result.status === "rejected");
  // The mail error can hold the recipient's address, so it isn't logged.
  if (failed.length > 0)
    logError("api.account_merge.notice_failed", {
      requestId,
      notice,
      failed: failed.length,
      sent: results.length - failed.length,
    });
};

export const cancelMergeRequest = async (
  db: AppDb,
  userId: number,
  requestId: number,
): Promise<MergeRequest> => {
  await expireRequests(db, eq(requests.keptUserId, userId));
  const { cancelled, account, contacted } = await db.transaction(async (tx) => {
    await lockOwnRequest(tx, userId, requestId);
    // Read before the commit, so a cancelled request always sends its notices.
    const account = await getAccountName(tx, userId);
    // Only addresses that heard about the request need to hear it's over.
    const contacted = await tx
      .select({ email: requestEmails.oldEmail })
      .from(requestEmails)
      .where(
        and(
          eq(requestEmails.requestId, requestId),
          or(
            sql`cardinality(${requestEmails.codeSentAt}) > 0`,
            isNotNull(requestEmails.overrideAt),
          ),
        ),
      );
    await clearCodes(tx, requestId);
    const [row] = await tx
      .update(requests)
      .set({ status: "cancelled" })
      .where(eq(requests.id, requestId))
      .returning();
    if (!row) throw notFound();
    return { cancelled: row, account, contacted };
  });
  logInfo("api.account_merge.cancelled", { requestId, keptUserId: userId });

  await notify(
    "cancelled",
    requestId,
    contacted.map(({ email }) =>
      mail.sendTemplateMessages(Templates.accountMergeCancelled, {
        to: email,
        oldEmail: email,
        ...account,
      }),
    ),
  );
  return readRequest(db, cancelled);
};

// ---------------------------------------------------------------------------
// Proving ownership
// ---------------------------------------------------------------------------

export const sendMergeCode = async (
  db: AppDb,
  userId: number,
  input: { requestId: number; email: string },
): Promise<MergeRequest> => {
  await expireRequests(db, eq(requests.keptUserId, userId));
  const code = randomInt(100000, 1000000).toString();
  const { row, account } = await db.transaction(async (tx) => {
    const row = await lockOwnEmail(tx, userId, input);
    const account = await getAccountName(tx, userId);
    // Counted over every request, so a new one doesn't reset the limit.
    await lockEmail(tx, row.oldEmail);
    const [sends] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(
        sql`${requestEmails}, unnest(${requestEmails.codeSentAt}) AS sent(at)`,
      )
      .where(
        and(
          eq(requestEmails.oldEmail, row.oldEmail),
          gt(sql`sent.at`, sql`${utcNow} - interval '24 hours'`),
        ),
      );
    if ((sends?.count ?? 0) >= MAX_CODES_PER_DAY)
      throw refuse(
        "TOO_MANY_REQUESTS",
        MergeRequestRefusal.tooManyCodes,
        `At most ${MAX_CODES_PER_DAY} codes can be sent to one email in 24 hours.`,
      );
    // Counted before the email goes out, and never given back: each send also
    // allows more guesses, and a send that fails may still have been delivered.
    await tx
      .update(requestEmails)
      .set({
        codeHash: hashCode(row.id, code),
        codeExpiresAt: sql`${utcNow} + make_interval(mins => ${CODE_MINUTES})`,
        wrongCodeCount: 0,
        codeSentAt: sql`array_append(${requestEmails.codeSentAt}, ${utcNow})`,
        declineTokenHash: hashToken(declineToken(row.id)),
      })
      .where(eq(requestEmails.id, row.id));
    return { row, account };
  });

  const ids = { requestId: input.requestId, emailId: row.id };
  try {
    await mail.sendTemplateMessages(Templates.accountMergeCode, {
      to: row.oldEmail,
      code,
      minutes: CODE_MINUTES,
      oldEmail: row.oldEmail,
      declineUrl: getDeclineUrl(declineToken(row.id)),
      ...account,
    });
  } catch {
    // The mail error can hold the address and the message, so it isn't logged.
    logError("api.account_merge.code_send_failed", ids);
    throw new ORPCError("BAD_GATEWAY", {
      message: "The code could not be emailed. Try again.",
    });
  }
  logInfo("api.account_merge.code_sent", ids);
  return (await getMergeRequest(db, userId, input.requestId))!;
};

export const verifyMergeCode = async (
  db: AppDb,
  userId: number,
  input: { requestId: number; email: string; code: string },
): Promise<MergeRequest> => {
  await expireRequests(db, eq(requests.keptUserId, userId));
  // The outcome is returned, not thrown, so a wrong entry is still counted.
  const { outcome, emailId } = await db.transaction(async (tx) => {
    const row = await lockOwnEmail(tx, userId, input);
    const change = (set: Partial<typeof requestEmails.$inferInsert>) =>
      tx.update(requestEmails).set(set).where(eq(requestEmails.id, row.id));

    if (
      !row.codeHash ||
      !row.codeExpiresAt ||
      new Date(toIso(row.codeExpiresAt)) <= new Date()
    )
      return { outcome: "expired" as const, emailId: row.id };
    if (!sameHash(row.codeHash, hashCode(row.id, input.code))) {
      const wrongCodeCount = row.wrongCodeCount + 1;
      await change({
        wrongCodeCount,
        ...(wrongCodeCount >= MAX_WRONG_CODES && {
          codeHash: null,
          codeExpiresAt: null,
        }),
      });
      return { outcome: "wrong" as const, emailId: row.id };
    }
    // Checked only after a right code, so nobody else learns of the other request.
    await lockEmail(tx, row.oldEmail);
    const [proven] = await tx
      .select({ id: requestEmails.id })
      .from(requestEmails)
      .innerJoin(requests, eq(requests.id, requestEmails.requestId))
      .where(
        and(
          eq(requests.status, "open"),
          ne(requests.id, input.requestId),
          eq(requestEmails.oldEmail, row.oldEmail),
          emailIsProven(),
        ),
      )
      .limit(1);
    if (proven)
      throw refuse(
        "CONFLICT",
        MergeRequestRefusal.emailInOpenRequest,
        "This email is already proven in another open merge request. Cancel or decline that one first.",
      );
    await tx
      .update(requestEmails)
      .set({
        status: "verified",
        verifiedAt: utcNow,
        codeHash: null,
        codeExpiresAt: null,
      })
      .where(eq(requestEmails.id, row.id));
    return { outcome: "verified" as const, emailId: row.id };
  });

  const ids = { requestId: input.requestId, emailId };
  if (outcome === "verified") {
    logInfo("api.account_merge.code_verified", ids);
    return (await getMergeRequest(db, userId, input.requestId))!;
  }
  logInfo("api.account_merge.code_rejected", { ...ids, outcome });
  throw outcome === "wrong"
    ? refuse(
        "BAD_REQUEST",
        MergeRequestRefusal.codeWrong,
        `That code is wrong. After ${MAX_WRONG_CODES} wrong entries a new code has to be sent.`,
      )
    : refuse(
        "BAD_REQUEST",
        MergeRequestRefusal.codeExpired,
        "There is no working code for this email. Send a new one.",
      );
};

// ---------------------------------------------------------------------------
// Declining
// ---------------------------------------------------------------------------

export const declinePageSchema = z.object({
  status: z
    .enum(AccountMergeRequestStatus)
    .describe("Only an open request can be declined."),
  keptEmail: z
    .string()
    .nullable()
    .describe("Email of the account asking for the merge, if still open."),
  keptF3Name: z
    .string()
    .nullable()
    .describe("F3 name of the account asking for the merge, if still open."),
});

const findByToken = async (db: AppDb | MergeTx, token: string) => {
  const [found] = await db
    .select({ request: requests, email: requestEmails })
    .from(requestEmails)
    .innerJoin(requests, eq(requests.id, requestEmails.requestId))
    .where(eq(requestEmails.declineTokenHash, hashToken(token)));
  if (!found) throw notFound();
  return found;
};

export const getMergeDecline = async (
  db: AppDb,
  token: string,
): Promise<z.infer<typeof declinePageSchema>> => {
  const { request } = await findByToken(db, token);
  await expireRequests(db, eq(requests.id, request.id));
  const { status, keptUserId } = (await findByToken(db, token)).request;
  if (status !== "open") return { status, keptEmail: null, keptF3Name: null };
  return { status, ...(await getAccountName(db, keptUserId)) };
};

export const declineMergeRequest = async (db: AppDb, token: string) => {
  const { request, email } = await findByToken(db, token);
  const requestId = request.id;
  await expireRequests(db, eq(requests.id, requestId));
  const account = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ status: requests.status })
      .from(requests)
      .where(eq(requests.id, requestId))
      .for("update");
    if (!locked) throw notFound();
    if (locked.status !== "open") throw requestClosed(locked.status);
    await clearCodes(tx, requestId);
    await tx
      .update(requestEmails)
      .set({ status: "declined", declinedAt: utcNow })
      .where(eq(requestEmails.id, email.id));
    await tx
      .update(requests)
      .set({ status: "declined" })
      .where(eq(requests.id, requestId));
    // Read before the commit, so a decline always sends its notices.
    return getAccountName(tx, request.keptUserId);
  });
  logInfo("api.account_merge.declined", { requestId, emailId: email.id });

  const itDestinations = (
    env.EMAIL_IT_DESTINATIONS ?? env.EMAIL_ADMIN_DESTINATIONS
  )
    .split(",")
    .map((address) => address.trim())
    .filter(Boolean);
  const recipients = [
    { audience: "requester", to: account.keptEmail },
    { audience: "oldEmail", to: email.oldEmail },
    { audience: "it", to: itDestinations },
  ] as const;
  await notify(
    "declined",
    requestId,
    recipients.map(({ audience, to }) =>
      mail.sendTemplateMessages(Templates.accountMergeDeclined, {
        to: typeof to === "string" ? to : [...to],
        audience,
        requestId,
        oldEmail: email.oldEmail,
        ...account,
      }),
    ),
  );
};
