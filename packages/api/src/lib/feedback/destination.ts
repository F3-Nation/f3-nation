import { ORPCError } from "@orpc/server";

import type { FeedbackType } from "@acme/validators/feedback";

export type FeedbackSubmitter =
  | {
      kind: "user";
      userId: number;
      name: string | undefined;
      email: string | undefined;
    }
  | { kind: "apiKey"; apiKeyId: number; email: string };

export const FEEDBACK_TYPE_NAMES: Record<FeedbackType, string> = {
  bug: "Bug",
  idea: "Idea",
  question: "Question",
  other: "Other",
};

/** Says whose feedback a log line is about, without their name or email. */
export const submitterIdOf = (submitter: FeedbackSubmitter) =>
  submitter.kind === "user"
    ? { userId: submitter.userId }
    : { apiKeyId: submitter.apiKeyId };

export interface Feedback {
  type: FeedbackType;
  message: string;
  app: string;
  page?: string;
  appVersion?: string;
  browser?: string;
  screen?: string;
  /**
   * Includes contact details. A destination whose tickets are public must
   * identify the submitter by id only.
   */
  submitter: FeedbackSubmitter;
}

export interface FeedbackTicket {
  reference: string;
  url?: string;
}

/** Where feedback becomes a ticket. Callers don't learn which tool it is. */
export interface FeedbackDestination {
  /**
   * Creates a ticket. Throws `ticketNotCreated()` when it certainly wasn't
   * created and `ticketUnconfirmed()` when it may have been.
   */
  submit(feedback: Feedback): Promise<FeedbackTicket>;
}

export const ticketNotCreated = () =>
  new ORPCError("BAD_GATEWAY", {
    message: "We couldn't send your feedback. Please try again.",
  });

export const ticketUnconfirmed = () =>
  new ORPCError("GATEWAY_TIMEOUT", {
    message:
      "We couldn't confirm that your feedback was received. Sending it again may create a duplicate.",
  });
