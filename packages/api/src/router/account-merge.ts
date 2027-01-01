import { ORPCError } from "@orpc/server";
import { z } from "zod";

import { schema, sql, toAuditUserId } from "@acme/db";
import { db } from "@acme/db/client";
import { F3_NATION_ORG_ID } from "@acme/shared/app/constants";
import { Header } from "@acme/shared/common/enums";

import {
  AccountMergeRefusal,
  executeMerge,
  lockMergeAccounts,
  mergeSummarySchema,
  previewMerge,
  refuseMerge,
  resolveMergeAccounts,
  withoutPadding,
} from "../lib/account-merge";
import type { MergeParams, MergeTx } from "../lib/account-merge";
import {
  adminMergeListInput,
  adminMergeListOutput,
  clearMergeDecline,
  liftRetiredEmail,
  listMergeRequests,
  listRetiredEmails,
  overrideMergeEmail,
  retiredEmailListInput,
  retiredEmailListOutput,
} from "../lib/account-merge-admin";
import {
  cancelMergeRequest,
  createMergeRequest,
  declineMergeRequest,
  declinePageSchema,
  getMergeDecline,
  getMergeRequest,
  mergeRequestSchema,
  refreshMergeSlack,
  sendMergeCode,
  verifyMergeCode,
} from "../lib/account-merge-requests";
import {
  mergeFailure,
  notifyMerged,
  runMergeRequest,
} from "../lib/account-merge-run";
import { getSessionRoles } from "../get-session-roles";
import {
  checkSlack,
  refuseUncheckedSlack,
  refuseUnclearSlack,
  slackResultSchema,
} from "../lib/account-merge-slack";
import { logInfo } from "../logger";
import type { Context } from "../shared";
import {
  nationAdminProcedure,
  personalUserProcedure,
  publicProcedure,
} from "../shared";

const MAX_OLD_ACCOUNTS = 5;

/** Postgres text can't hold this character. */
const NUL = "\u0000";
const withoutNul = (value: string) => !value.includes(NUL);
/**
 * An email that has to match an existing account. Its format isn't checked:
 * accounts exist whose stored email a format check would refuse.
 */
const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(320)
  .refine(withoutNul, "Invalid character");

/**
 * A signed-in session can carry the roles its user had at sign-in. A merge
 * deletes accounts for good, so it asks the database whether the caller is
 * still a nation admin.
 */
const refuseFormerAdmin = async (ctx: Context) => {
  const roles = await getSessionRoles(ctx);
  if (
    !roles.some(
      (role) => role.orgId === F3_NATION_ORG_ID && role.roleName === "admin",
    )
  )
    throw new ORPCError("UNAUTHORIZED", {
      message: "This action requires F3 Nation admin privileges",
    });
};

/**
 * Any `*.f3nation.com` page can make a signed-in user's browser send a plain
 * POST with the session cookie. It can't add an `Authorization` header without
 * a preflight, which the API's CORS rules fail for a request with cookies.
 */
const refuseCookieAlone = (ctx: Context) => {
  if (!ctx.reqHeaders?.get(Header.Authorization))
    throw new ORPCError("UNAUTHORIZED", {
      message:
        "This needs an Authorization header. A session cookie alone isn't enough.",
    });
};

/** Stores who ran a direct merge and why, as a completed, overridden request. */
const recordDirectMerge = async (
  tx: MergeTx,
  { kept, olds }: MergeParams,
  { adminId, reason }: { adminId: number; reason: string },
) => {
  const now = sql`timezone('utc'::text, now())`;
  const [request] = await tx
    .insert(schema.accountMergeRequests)
    .values({ keptUserId: kept.userId, status: "completed", expiresAt: now })
    .returning({ id: schema.accountMergeRequests.id });
  if (!request)
    throw new ORPCError("INTERNAL_SERVER_ERROR", {
      message: "The merge could not be recorded.",
    });
  await tx.insert(schema.accountMergeRequestEmails).values(
    olds.map((old) => ({
      requestId: request.id,
      oldUserId: old.userId,
      oldEmail: withoutPadding(old.email),
      status: "override_hold" as const,
      overrideByUserId: adminId,
      overrideReason: reason,
      overrideAt: now,
      overrideHoldUntil: now,
    })),
  );
  return request.id;
};

const reasonSchema = z
  .string()
  .trim()
  .min(1)
  .max(1000)
  .refine(withoutNul, "Invalid character")
  .describe("Why an admin does this. Stored with the action.");
const emailIdSchema = z.coerce
  .number()
  .int()
  .positive()
  .max(2147483647)
  .describe("ID of the old email in its merge request.");

/** The nation admin an action is recorded with, or refuses. */
const requireAdminId = async (ctx: Context) => {
  const adminId = toAuditUserId(ctx.session?.id);
  if (adminId === null)
    throw new ORPCError("UNAUTHORIZED", {
      message: "This is recorded with the person who does it. Sign in.",
    });
  await refuseFormerAdmin(ctx);
  return adminId;
};

const requestIdSchema = z.coerce
  .number()
  .int()
  .positive()
  .max(2147483647)
  .describe("Merge request ID. It must be the caller's own.");
const oldEmailSchema = emailSchema.describe("An old email in the request.");
const requestOutput = z.object({
  request: mergeRequestSchema.describe("The merge request after the call."),
});
const okOutput = z.object({
  success: z.literal(true).describe("The change is saved."),
});
const tokenInput = z.object({
  token: z
    .string()
    .min(1)
    .max(200)
    .describe('Token from the "This wasn\'t me" link in the email.'),
});

export const accountMergeRouter = {
  create: personalUserProcedure
    .input(
      z.object({
        oldEmails: z
          .array(emailSchema)
          .min(1)
          .max(MAX_OLD_ACCOUNTS)
          .describe(
            `Emails of the caller's other accounts, 1 to ${MAX_OLD_ACCOUNTS}.`,
          ),
      }),
    )
    .route({
      method: "POST",
      path: "/request",
      tags: ["account-merge"],
      summary: "Ask to merge other accounts into yours",
      description:
        "Opens a request to merge the accounts with these emails into the signed-in account. It expires after 14 days and changes no account data. Each old email then has to be proven with a code. A user has at most one open request.",
    })
    .output(requestOutput)
    .handler(async ({ context: ctx, input }) => ({
      request: await createMergeRequest(
        ctx.db,
        ctx.session!.id,
        input.oldEmails,
      ),
    })),

  get: personalUserProcedure
    .input(
      z
        .object({
          requestId: requestIdSchema
            .optional()
            .describe("Defaults to the caller's latest request."),
        })
        .optional(),
    )
    .route({
      method: "GET",
      path: "/request",
      tags: ["account-merge"],
      summary: "Get your merge request",
      description:
        "Returns the signed-in user's merge request, with each old email's status and, once at least one email is proven, what merging the proven accounts would do.",
    })
    .output(
      z.object({
        request: mergeRequestSchema
          .nullable()
          .describe("The request, or null if the caller never made one."),
      }),
    )
    .handler(async ({ context: ctx, input }) => ({
      request: await getMergeRequest(ctx.db, ctx.session!.id, input?.requestId),
    })),

  cancel: personalUserProcedure
    .input(z.object({ requestId: requestIdSchema }))
    .route({
      method: "POST",
      path: "/request/{requestId}/cancel",
      tags: ["account-merge"],
      summary: "Cancel your merge request",
      description:
        "Cancels an open request of the signed-in user. Its codes stop working, and each old email that was sent a code is told.",
    })
    .output(requestOutput)
    .handler(async ({ context: ctx, input }) => ({
      request: await cancelMergeRequest(
        ctx.db,
        ctx.session!.id,
        input.requestId,
      ),
    })),

  refreshSlack: personalUserProcedure
    .input(z.object({ requestId: requestIdSchema }))
    .route({
      method: "POST",
      path: "/request/{requestId}/refresh-slack",
      tags: ["account-merge"],
      summary: "Check Slack again for your merge request",
      description:
        "Asks Slack again whether a profile in any workspace still has one of the old emails, which would block the merge. Runs at most once a minute per request.",
    })
    .output(requestOutput)
    .handler(async ({ context: ctx, input }) => ({
      request: await refreshMergeSlack(
        ctx.db,
        ctx.session!.id,
        input.requestId,
      ),
    })),

  sendCode: personalUserProcedure
    .input(z.object({ requestId: requestIdSchema, email: oldEmailSchema }))
    .route({
      method: "POST",
      path: "/request/{requestId}/send-code",
      tags: ["account-merge"],
      summary: "Email a code to an old address",
      description:
        "Emails a 6-digit code to one old email of the signed-in user's open request. It works for 10 minutes and replaces the previous code. At most 5 codes are sent to one email in 24 hours, counting ones that could not be delivered.",
    })
    .output(requestOutput)
    .handler(async ({ context: ctx, input }) => ({
      request: await sendMergeCode(ctx.db, ctx.session!.id, input),
    })),

  verifyCode: personalUserProcedure
    .input(
      z.object({
        requestId: requestIdSchema,
        email: oldEmailSchema,
        code: z
          .string()
          .trim()
          .regex(/^\d{6}$/)
          .describe("The 6-digit code from the email."),
      }),
    )
    .route({
      method: "POST",
      path: "/request/{requestId}/verify-code",
      tags: ["account-merge"],
      summary: "Prove an old address with its code",
      description:
        "Marks one old email of the signed-in user's open request as proven. After 5 wrong entries the code stops working and a new one has to be sent. Refused if another open request has already proven the email.",
    })
    .output(requestOutput)
    .handler(async ({ context: ctx, input }) => ({
      request: await verifyMergeCode(ctx.db, ctx.session!.id, input),
    })),

  merge: personalUserProcedure
    .input(z.object({ requestId: requestIdSchema }))
    .route({
      method: "POST",
      path: "/request/{requestId}/merge",
      tags: ["account-merge"],
      summary: "Merge the accounts in your request",
      description:
        "Moves everything from the old accounts to the signed-in one, deletes the old accounts, and retires their emails so they can't be registered again. Profile fields are never copied. This can't be undone. Refused until every old email is proven and no Slack profile still has one, which is checked again now. If an old account's email has changed, that email has to be proven again. The kept email and each old email are told. Needs an Authorization header, so that another site can't use the caller's session cookie.",
    })
    .output(
      requestOutput.extend({
        summary: mergeSummarySchema.describe("What the merge did."),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      refuseCookieAlone(ctx);
      return runMergeRequest(ctx.db, ctx.session!.id, input.requestId);
    }),

  // Both take the token in the body: a query string would end up in request
  // logs.
  getDecline: publicProcedure
    .input(tokenInput)
    .route({
      method: "POST",
      path: "/decline/view",
      tags: ["account-merge"],
      summary: "See the merge a decline link is about",
      description:
        "Returns who asked for the merge while the request is open, and only its status afterwards. Changes nothing. The token is the credential.",
    })
    .output(declinePageSchema)
    .handler(({ input }) => getMergeDecline(db, input.token)),

  decline: publicProcedure
    .input(tokenInput)
    .route({
      method: "POST",
      path: "/decline",
      tags: ["account-merge"],
      summary: "Decline a merge from its email link",
      description:
        "Declines the whole open request, so nothing merges, and emails the requester, the old address and F3 Nation IT. The token is the credential.",
    })
    .output(
      z.object({
        status: z.literal("declined").describe("The request's new status."),
      }),
    )
    .handler(async ({ input }) => {
      await declineMergeRequest(db, input.token);
      return { status: "declined" as const };
    }),

  adminDirectMerge: nationAdminProcedure
    .input(
      z.object({
        keptEmail: emailSchema.describe("Email of the account to keep."),
        oldEmails: z
          .array(emailSchema)
          .min(1)
          .max(MAX_OLD_ACCOUNTS)
          .describe(
            `Emails of the accounts to merge into the kept one and delete, 1 to ${MAX_OLD_ACCOUNTS}.`,
          ),
        reason: reasonSchema,
        commit: z
          .boolean()
          .default(false)
          .describe(
            "False returns the summary and changes nothing. True merges, which can't be undone.",
          ),
      }),
    )
    .route({
      method: "POST",
      path: "/admin-direct-merge",
      tags: ["account-merge"],
      summary: "Preview or run an account merge",
      description:
        "Moves attendance, roles, positions, achievements, expansion requests, API keys and Slack accounts from the old accounts to the kept one, deletes the old accounts, and retires their emails so they can't be registered again. Profile fields are never copied. Nothing changes unless commit is true. Refused while a Slack profile of an old account still has the old email, while an old account has an open merge request, or while another open request has proven one of the emails. Requires a signed-in F3 Nation admin; API keys are refused. Committing needs an Authorization header, so that another site can't use the caller's session cookie. When a valid session cookie is sent too, the merge is recorded as the cookie's user.",
    })
    .output(
      z.object({
        committed: z.boolean().describe("Whether the merge was carried out."),
        summary: mergeSummarySchema.describe(
          "What the merge does, or did when committed is true.",
        ),
        slack: slackResultSchema.describe(
          "Slack profiles of the old accounts, as checked for this call.",
        ),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      if (input.commit) refuseCookieAlone(ctx);

      const adminId = await requireAdminId(ctx);

      const accounts = await resolveMergeAccounts(ctx.db, input);
      const ids = {
        keptUserId: accounts.kept.userId,
        oldUserIds: accounts.olds.map((old) => old.userId),
      };
      if (ids.oldUserIds.includes(adminId))
        throw refuseMerge(
          "BAD_REQUEST",
          AccountMergeRefusal.ownAccount,
          "You can't delete the account you are signed in with. Sign in with the one to keep.",
        );

      const slack = await checkSlack(ctx.db, accounts.olds);
      refuseUnclearSlack(slack);

      if (!input.commit) {
        return {
          committed: false,
          summary: await previewMerge(ctx.db, accounts),
          slack: slack.results.flat(),
        };
      }

      try {
        const { requestId, summary } = await ctx.db.transaction(async (tx) => {
          await lockMergeAccounts(tx, accounts);
          await refuseUncheckedSlack(tx, accounts.olds, slack);
          const requestId = await recordDirectMerge(tx, accounts, {
            adminId,
            reason: input.reason,
          });
          return {
            requestId,
            summary: await executeMerge(tx, { ...accounts, requestId }),
          };
        });
        logInfo("api.account_merge.completed", { ...ids, requestId, adminId });
        await notifyMerged(requestId, summary);
        return { committed: true, summary, slack: slack.results.flat() };
      } catch (error) {
        throw mergeFailure(
          error,
          { ...ids, adminId },
          "Preview it again to see whether the old accounts still exist.",
        );
      }
    }),

  adminList: nationAdminProcedure
    .input(adminMergeListInput)
    .route({
      method: "GET",
      path: "/admin/requests",
      tags: ["account-merge"],
      summary: "List account merge requests",
      description:
        "Returns everyone's merge requests with one status, newest first, with how far each old email is proven and who overrode it or cleared its decline. Requires a signed-in F3 Nation admin; API keys are refused.",
    })
    .output(adminMergeListOutput)
    .handler(async ({ context: ctx, input }) => {
      await requireAdminId(ctx);
      return listMergeRequests(ctx.db, input);
    }),

  adminOverrideEmail: nationAdminProcedure
    .input(z.object({ emailId: emailIdSchema, reason: reasonSchema }))
    .route({
      method: "POST",
      path: "/admin/email/{emailId}/override",
      tags: ["account-merge"],
      summary: "Accept an old email without its code",
      description:
        "For an open request whose requester can't read the old email. The email counts as proven after 72 hours. Both the old email and the requester are told at once, and whoever reads the old email can still decline. If the old email can't be told, nothing is saved. The request stays open for at least a week after the hold. Requires a signed-in F3 Nation admin; API keys are refused. Needs an Authorization header, so that another site can't use the caller's session cookie.",
    })
    .output(
      z.object({
        holdUntil: z
          .string()
          .describe("When the email counts as proven (ISO 8601)."),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      refuseCookieAlone(ctx);
      const adminId = await requireAdminId(ctx);
      return overrideMergeEmail(ctx.db, input.emailId, {
        adminId,
        reason: input.reason,
      });
    }),

  adminClearDecline: nationAdminProcedure
    .input(z.object({ emailId: emailIdSchema, reason: reasonSchema }))
    .route({
      method: "POST",
      path: "/admin/email/{emailId}/clear-decline",
      tags: ["account-merge"],
      summary: "Clear a declined email",
      description:
        "Lets the requester list the email in a new request. The declined request stays closed. Requires a signed-in F3 Nation admin; API keys are refused. Needs an Authorization header, so that another site can't use the caller's session cookie.",
    })
    .output(okOutput)
    .handler(async ({ context: ctx, input }) => {
      refuseCookieAlone(ctx);
      const adminId = await requireAdminId(ctx);
      await clearMergeDecline(ctx.db, input.emailId, {
        adminId,
        reason: input.reason,
      });
      return { success: true as const };
    }),

  adminRetiredEmails: nationAdminProcedure
    .input(retiredEmailListInput)
    .route({
      method: "GET",
      path: "/admin/retired-emails",
      tags: ["account-merge"],
      summary: "List merged-away emails",
      description:
        "Returns the emails that can't be registered because their account was merged, and the ones an admin lifted, newest first. Requires a signed-in F3 Nation admin; API keys are refused.",
    })
    .output(retiredEmailListOutput)
    .handler(async ({ context: ctx, input }) => {
      await requireAdminId(ctx);
      return listRetiredEmails(ctx.db, input);
    }),

  adminLiftRetiredEmail: nationAdminProcedure
    .input(
      z.object({
        email: emailSchema.describe("The retired email."),
        reason: reasonSchema,
      }),
    )
    .route({
      method: "POST",
      path: "/admin/retired-emails/lift",
      tags: ["account-merge"],
      summary: "Let a merged-away email be used again",
      description:
        "Lets the email be registered as a new account. It doesn't undo the merge. Requires a signed-in F3 Nation admin; API keys are refused. Needs an Authorization header, so that another site can't use the caller's session cookie.",
    })
    .output(okOutput)
    .handler(async ({ context: ctx, input }) => {
      refuseCookieAlone(ctx);
      const adminId = await requireAdminId(ctx);
      await liftRetiredEmail(ctx.db, input.email, {
        adminId,
        reason: input.reason,
      });
      return { success: true as const };
    }),
};
