import { ORPCError } from "@orpc/server";
import { z } from "zod";

import type { AppDb } from "@acme/db/client";
import { F3_NATION_ORG_ID } from "@acme/shared/app/constants";
import { Permission } from "@acme/shared/app/permissions";

import { actingUserNotAllowed } from "../acting-user";
import type { AssertCanManage } from "../lib/reminder-state";
import {
  claimFngReminder,
  FNG_CATCH_UP_DAYS,
  hasOptedOutOfHomeRegionNudge,
  MAX_FNG_REMINDERS,
  releaseFngReminder,
} from "../lib/reminder-state";
import { permissionProcedure } from "../shared";

const MAX_INTERVAL_DAYS = 30;

const userIdSchema = z.number().int().min(1).max(2_147_483_647);
const dueSchema = z.number().int().min(1).max(MAX_FNG_REMINDERS);
const previousCountSchema = z
  .number()
  .int()
  .min(0)
  .max(MAX_FNG_REMINDERS - 1);

/** Apps call these from scheduled jobs, as themselves. No person takes part. */
const reminderJobProcedure = permissionProcedure(Permission.EntitiesManage).use(
  ({ context, next }) => {
    if (context.session?.delegation) {
      throw actingUserNotAllowed(
        "Reminder endpoints don't accept calls made on behalf of a user",
      );
    }
    if (!context.session?.apiKey) {
      throw new ORPCError("UNAUTHORIZED", {
        message: "Reminder endpoints need an API key",
      });
    }
    return next({ context });
  },
);

/** The org a caller needs the permission on: the person's home region, or the nation if they have none. */
const canManageHomeRegion =
  (ctx: {
    assertPermissionsOnOrg: (orgId: number, db: AppDb) => Promise<void>;
  }): AssertCanManage =>
  (homeRegionId, db) =>
    ctx.assertPermissionsOnOrg(homeRegionId ?? F3_NATION_ORG_ID, db);

const WHO_MAY_CALL =
  "Only an API key may call it, and never on behalf of a user. The org checked is the person's home region, or F3 Nation if they have none.";

export const reminderRouter = {
  homeRegionNudge: reminderJobProcedure
    .input(
      z.object({
        userId: z.coerce
          .number()
          .int()
          .min(1)
          .max(2_147_483_647)
          .describe("F3 user id of the member"),
      }),
    )
    .route({
      method: "GET",
      path: "/home-region-nudge/{userId}",
      tags: ["reminder"],
      summary: "Get a member's home-region nudge opt-out",
      description: `Say whether a member asked not to be nudged about their home region again. Read it right before each nudge, so an opt-out saved while a job runs is honored. ${WHO_MAY_CALL}`,
    })
    .output(
      z.object({
        userId: z.number().int().describe("F3 user id of the member"),
        optedOut: z
          .boolean()
          .describe("True if the member must not be nudged again"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      return {
        userId: input.userId,
        optedOut: await hasOptedOutOfHomeRegionNudge(
          ctx.db,
          input.userId,
          canManageHomeRegion(ctx),
        ),
      };
    }),

  claimFng: reminderJobProcedure
    .input(
      z.object({
        fngUserId: userIdSchema.describe("F3 user id of the FNG"),
        intervalDays: z
          .number()
          .int()
          .min(1)
          .max(MAX_INTERVAL_DAYS)
          .describe("Days between reminders, as the FNG's region has it set"),
      }),
    )
    .route({
      method: "POST",
      path: "/fng/claim",
      tags: ["reminder"],
      summary: "Claim the FNG reminder due now",
      description: `Work out which of an FNG's contacts (the battle buddy and whoever brought him) are due a reminder about him, and record it as sent before returning them. Claim before sending: overlapping calls never return the same reminder twice, and a call whose response is lost loses that reminder instead of repeating it. Reminders fall due every \`intervalDays\` Central calendar days after the FNG was added, at most ${MAX_FNG_REMINDERS}, and can be claimed until ${FNG_CATCH_UP_DAYS} days after the last one falls due. If several were missed, only the latest is claimed. An FNG without a battle buddy gets none. Hand back contacts who weren't reached with \`/v1/reminder/fng/release\`. Returns CONFLICT, with nothing recorded, when another request holds the FNG's user record or reminders for too long. ${WHO_MAY_CALL}`,
    })
    .output(
      z.object({
        reminder: z
          .object({
            due: dueSchema.describe(
              "Which reminder this is, counting from 1. Pass it back to release the claim",
            ),
            isLast: z.boolean().describe("True if no reminder follows it"),
            daysSinceAdded: z
              .number()
              .int()
              .describe("Central calendar days since the FNG was added"),
            contacts: z
              .array(
                z.object({
                  userId: z
                    .number()
                    .int()
                    .describe("F3 user id of the contact to remind"),
                  previousCount: previousCountSchema.describe(
                    "Reminders the contact had before this claim. Pass it back to release the claim",
                  ),
                }),
              )
              .min(1)
              .describe("Contacts to remind now"),
          })
          .nullable()
          .describe("The claimed reminder, or null when nobody is due one"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      return {
        reminder: await claimFngReminder(
          ctx.db,
          input,
          canManageHomeRegion(ctx),
        ),
      };
    }),

  releaseFng: reminderJobProcedure
    .input(
      z
        .object({
          fngUserId: userIdSchema.describe("F3 user id of the FNG"),
          due: dueSchema.describe("`due` from the claim"),
          contacts: z
            .array(
              z.object({
                userId: userIdSchema.describe("F3 user id of the contact"),
                previousCount: previousCountSchema.describe(
                  "`previousCount` from the claim",
                ),
              }),
            )
            .min(1)
            .max(10)
            .describe("The claimed contacts who didn't get the reminder"),
        })
        .refine(
          ({ due, contacts }) =>
            contacts.every(({ previousCount }) => previousCount < due),
          { error: "previousCount must be lower than due" },
        )
        .refine(
          ({ contacts }) =>
            new Set(contacts.map(({ userId }) => userId)).size ===
            contacts.length,
          { error: "Each contact may appear only once" },
        ),
    )
    .route({
      method: "POST",
      path: "/fng/release",
      tags: ["reminder"],
      summary: "Hand back a claimed FNG reminder",
      description: `Undo a claim for contacts whose message definitely wasn't delivered, so a later claim returns them again. Don't release a contact who may have received it. A contact whose count has changed since the claim is left alone and not returned. Send it again only after CONFLICT: if the response was lost, repeating it can undo a newer claim and send the reminder twice. Returns CONFLICT, with nothing changed, when another request holds the FNG's user record or reminders for too long. ${WHO_MAY_CALL}`,
    })
    .output(
      z.object({
        releasedUserIds: z
          .array(z.number().int())
          .describe("F3 user ids of the contacts handed back"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      return {
        releasedUserIds: await releaseFngReminder(
          ctx.db,
          input,
          canManageHomeRegion(ctx),
        ),
      };
    }),
};
