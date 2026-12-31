import { z } from "zod";
import type { getMergeClient, getMyMergeRequest } from "@/lib/api/client";

/** The signed-in user's merge request, as the API returns it. */
export type MergeRequest = NonNullable<
  Awaited<ReturnType<typeof getMyMergeRequest>>
>;
export type MergeEmail = MergeRequest["emails"][number];
export type MergeSummary = NonNullable<MergeRequest["summary"]>;
type MergeResult = Awaited<
  ReturnType<Awaited<ReturnType<typeof getMergeClient>>["merge"]>
>;

export const MAX_OLD_EMAILS = 5;

const requestId = z.number().int().positive();
const email = z.string().min(1).max(320);

/** What the merge page can ask its route handler to do. */
export const mergeActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("read") }),
  z.object({
    action: z.literal("create"),
    oldEmails: z.array(email).min(1).max(MAX_OLD_EMAILS),
  }),
  z.object({ action: z.literal("sendCode"), requestId, email }),
  z.object({
    action: z.literal("verifyCode"),
    requestId,
    email,
    code: z.string().min(1).max(20),
  }),
  z.object({ action: z.literal("refreshSlack"), requestId }),
  z.object({ action: z.literal("cancel"), requestId }),
  z.object({ action: z.literal("merge"), requestId }),
]);
export type MergeAction = z.infer<typeof mergeActionSchema>;

export type MergeActionResult =
  | { request: MergeRequest | null; summary?: MergeResult["summary"] }
  | {
      /** `refused` has a message to show. `unavailable` may have gone through. */
      error: "invalid" | "refused" | "unauthorized" | "unavailable";
      message?: string;
      /** The emails a refusal is about. */
      emails?: string[];
    };

type SlackProfile = NonNullable<MergeEmail["slack"]>[number];

/** Whether a Slack profile stops the merge. */
export const isSlackBlocking = ({ status }: SlackProfile) =>
  status === "holds_email" || status === "check_failed";

/** Whether an email is proven, by its code or by an override that took effect. */
export const isEmailProven = (row: MergeEmail, now = new Date()) =>
  row.status === "verified" ||
  (row.status === "override_hold" &&
    row.holdUntil !== null &&
    new Date(row.holdUntil) <= now);
