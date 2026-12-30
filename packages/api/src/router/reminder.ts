import { ORPCError } from "@orpc/server";
import { z } from "zod";

import type { AppDb } from "@acme/db/client";
import { F3_NATION_ORG_ID } from "@acme/shared/app/constants";
import { Permission } from "@acme/shared/app/permissions";

import { actingUserNotAllowed } from "../acting-user";
import { preferencesSchema } from "../lib/preferences";
import type { AssertCanManage } from "../lib/reminders";
import {
  claimReminder,
  MAX_INTERVAL_DAYS,
  readManagedPreferences,
  releaseReminder,
  REMINDER_KEYS,
  REMINDERS,
} from "../lib/reminders";
import { permissionProcedure } from "../shared";

const userIdSchema = z.number().int().min(1).max(2_147_483_647);
const claimIdSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const reminderSchema = z
  .enum(REMINDER_KEYS)
  .describe("Which reminder: `fng_followup` is about an FNG, to his contacts");
const subjectIdSchema = userIdSchema.describe(
  "F3 user id of the person the reminder is about, such as the FNG",
);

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
  preferences: reminderJobProcedure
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
      path: "/preferences/{userId}",
      tags: ["reminder"],
      summary: "Get a member's preferences",
      description: `Return what a member chose about being contacted, with the default for anything they never set. Read it right before each message, so a choice saved while a job runs is honored. ${WHO_MAY_CALL}`,
    })
    .output(
      z.object({
        userId: z.number().int().describe("F3 user id of the member"),
        preferences: preferencesSchema,
      }),
    )
    .handler(async ({ context: ctx, input }) => ({
      userId: input.userId,
      preferences: await readManagedPreferences(
        ctx.db,
        input.userId,
        canManageHomeRegion(ctx),
      ),
    })),

  claim: reminderJobProcedure
    .input(
      z.object({
        reminder: reminderSchema,
        subjectId: subjectIdSchema,
        intervalDays: z
          .number()
          .int()
          .min(1)
          .max(MAX_INTERVAL_DAYS)
          .describe(
            "Days between reminders, as the person's region has it set",
          ),
      }),
    )
    .route({
      method: "POST",
      path: "/{reminder}/claim",
      tags: ["reminder"],
      summary: "Claim the reminder due now",
      description: `Work out who is due a reminder about a person, and record it as sent before returning them. Claim before sending: overlapping calls never return the same reminder twice, and a call whose response is lost loses that reminder instead of repeating it. Reminders fall due every \`intervalDays\` Central calendar days after the person was added. If several were missed, only the latest is claimed. Hand back claims that weren't delivered with \`/v1/reminder/{reminder}/release\`. \`fng_followup\` goes to the FNG's battle buddy and whoever brought him, at most ${REMINDERS.fng_followup.maxSteps} times, and can be claimed until ${REMINDERS.fng_followup.catchUpDays} days after the last one falls due; an FNG without a battle buddy gets none. Returns CONFLICT, with nothing recorded, when another request holds the person's user record or reminders for too long, or when someone due the reminder is being deleted. ${WHO_MAY_CALL}`,
    })
    .output(
      z.object({
        reminder: z
          .object({
            step: z
              .number()
              .int()
              .describe("Which reminder this is, counting from 1"),
            isLast: z.boolean().describe("True if no reminder follows it"),
            daysSinceAdded: z
              .number()
              .int()
              .describe("Central calendar days since the person was added"),
            claims: z
              .array(
                z.object({
                  id: claimIdSchema.describe(
                    "The claim's id. Pass it back to release the claim",
                  ),
                  userId: z
                    .number()
                    .int()
                    .describe("F3 user id of the person to remind"),
                }),
              )
              .describe("Who to send this reminder to, one claim each"),
          })
          .nullable()
          .describe("The reminder to send now, or null if there is none"),
      }),
    )
    .handler(async ({ context: ctx, input }) => ({
      reminder: await claimReminder(ctx.db, input, canManageHomeRegion(ctx)),
    })),

  release: reminderJobProcedure
    .input(
      z.object({
        reminder: reminderSchema,
        subjectId: subjectIdSchema,
        claimIds: z
          .array(claimIdSchema)
          .min(1)
          .max(100)
          .describe("Ids of the claims whose message wasn't delivered"),
      }),
    )
    .route({
      method: "POST",
      path: "/{reminder}/release",
      tags: ["reminder"],
      summary: "Release claims that weren't delivered",
      description: `Undo claims whose message definitely wasn't delivered, so a later claim returns those people again. Don't release a claim whose message may have arrived. Repeating a release is safe: claiming again gives a new id, so an old release can't undo it. Returns CONFLICT, with nothing changed, when another request holds the person's user record for too long. ${WHO_MAY_CALL}`,
    })
    .output(
      z.object({
        releasedClaimIds: z
          .array(claimIdSchema)
          .describe(
            "The claims this call released. One released earlier, or that isn't a claim of this reminder about this person, is left out",
          ),
      }),
    )
    .handler(async ({ context: ctx, input }) => ({
      releasedClaimIds: await releaseReminder(
        ctx.db,
        input,
        canManageHomeRegion(ctx),
      ),
    })),
};
