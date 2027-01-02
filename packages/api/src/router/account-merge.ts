import { ORPCError } from "@orpc/server";
import { z } from "zod";

import { inArray, or, schema, sql, toAuditUserId } from "@acme/db";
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
import { getSessionRoles } from "../get-session-roles";
import { getPgError, isForeignKeyViolationError } from "../lib/user";
import { logError, logInfo } from "../logger";
import type { Context } from "../shared";
import { nationAdminProcedure } from "../shared";

const DEADLOCK_SQLSTATE = "40P01";
/**
 * Classes of SQLSTATE in which the database refused a statement or the commit,
 * so the merge rolled back. Any other error can also mean the connection was
 * lost after the commit was sent, and so can 40003.
 */
const ROLLED_BACK_SQLSTATE = /^(?!40003)(?:22|23|40|42|55|P0)[0-9A-Z]{3}$/;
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
 * Refuses old accounts that a Slack workspace still knows. Until the API can
 * ask Slack whether such an identity is still in use, its next sync could look
 * for an account with the retired email.
 */
const refuseSlackIdentities = async (
  db: Context["db"] | MergeTx,
  olds: MergeParams["olds"],
) => {
  const [identity] = await db
    .select({ id: schema.slackUsers.id })
    .from(schema.slackUsers)
    .where(
      or(
        inArray(
          schema.slackUsers.userId,
          olds.map((old) => old.userId),
        ),
        inArray(
          sql`lower(trim(${schema.slackUsers.email}))`,
          olds.map((old) => withoutPadding(old.email).toLowerCase()),
        ),
      ),
    )
    .limit(1);
  if (identity)
    throw refuseMerge(
      "PRECONDITION_FAILED",
      AccountMergeRefusal.slackIdentityLinked,
      "An old account is still linked to Slack, or a Slack profile still has its email.",
    );
};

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
 * Any `*.f3nation.com` page can make a signed-in admin's browser send a plain
 * POST with the session cookie. It can't add an `Authorization` header without
 * a preflight, which the API's CORS rules fail for a request with cookies.
 */
const refuseCookieAlone = (ctx: Context) => {
  if (!ctx.reqHeaders?.get(Header.Authorization))
    throw new ORPCError("UNAUTHORIZED", {
      message:
        "A merge needs an Authorization header. A session cookie alone isn't enough.",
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

export const accountMergeRouter = {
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
        reason: z
          .string()
          .trim()
          .min(1)
          .max(1000)
          .refine(withoutNul, "Invalid character")
          .describe("Why this merge is done by an admin. Stored with it."),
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
        "Moves attendance, roles, positions, achievements, expansion requests and API keys from the old accounts to the kept one, deletes the old accounts, and retires their emails so they can't be registered again. Profile fields are never copied. Nothing changes unless commit is true. Refused while a Slack profile is linked to an old account or uses its email, while an old account has an open merge request, or while another open request has proven one of the emails. Requires a signed-in F3 Nation admin; API keys are refused. Committing needs an Authorization header, so that another site can't use the caller's session cookie. When a valid session cookie is sent too, the merge is recorded as the cookie's user.",
    })
    .output(
      z.object({
        committed: z.boolean().describe("Whether the merge was carried out."),
        summary: mergeSummarySchema.describe(
          "What the merge does, or did when committed is true.",
        ),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      if (input.commit) refuseCookieAlone(ctx);

      const adminId = toAuditUserId(ctx.session?.id);
      if (adminId === null)
        throw new ORPCError("UNAUTHORIZED", {
          message: "A merge is recorded with the person who ran it. Sign in.",
        });

      await refuseFormerAdmin(ctx);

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

      if (!input.commit) {
        await refuseSlackIdentities(ctx.db, accounts.olds);
        return {
          committed: false,
          summary: await previewMerge(ctx.db, accounts),
        };
      }

      try {
        const { requestId, summary } = await ctx.db.transaction(async (tx) => {
          await lockMergeAccounts(tx, accounts);
          await refuseSlackIdentities(tx, accounts.olds);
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
        return { committed: true, summary };
      } catch (error) {
        if (error instanceof ORPCError) throw error;
        // The raw error can hold an email, so only its kind is logged.
        const pg = getPgError(error);
        logError("api.account_merge.failed", {
          ...ids,
          adminId,
          pgCode: pg?.code,
          constraint: pg?.constraint_name,
          errorName: error instanceof Error ? error.name : typeof error,
        });
        if (pg?.code === DEADLOCK_SQLSTATE)
          throw refuseMerge(
            "CONFLICT",
            AccountMergeRefusal.busy,
            "Someone was changing the same records. Nothing was merged; try again.",
          );
        if (isForeignKeyViolationError(error))
          throw refuseMerge(
            "CONFLICT",
            AccountMergeRefusal.stillReferenced,
            "Another record still belongs to one of the old accounts, and the merge can't move it. Nothing was merged.",
          );
        const rolledBack = ROLLED_BACK_SQLSTATE.test(pg?.code ?? "");
        throw new ORPCError("INTERNAL_SERVER_ERROR", {
          message: rolledBack
            ? "The merge failed and nothing was changed."
            : "The merge may not have finished. Preview it again to see whether the old accounts still exist.",
        });
      }
    }),
};
