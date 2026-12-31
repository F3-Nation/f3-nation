import { env } from "@acme/env";
import { mail, Templates } from "@acme/mail";

import { logError, logWarn } from "../../logger";
import type { Feedback, FeedbackTicket } from "./destination";
import { FEEDBACK_TYPE_NAMES, submitterIdOf } from "./destination";

// The sender is waiting for the answer, and the ticket already exists.
const SEND_TIMEOUT_MS = 5_000;

// Staging's accounts all have an address like this, which reaches a shared
// group. Anything else there may belong to a real person.
const STAGING_SINK_ADDRESS =
  /^dev\.staging-email-sink\+[1-9]\d*@f3nation\.com$/i;

const maySendTo = (address: string) =>
  env.NEXT_PUBLIC_CHANNEL !== "staging" || STAGING_SINK_ADDRESS.test(address);

type SendOutcome =
  | { sent: true }
  | { sent: false; reason: "timeout" }
  | { sent: false; reason: "send_failed"; errors: unknown[] };

const failed = (errors: unknown[]): SendOutcome => ({
  sent: false,
  reason: "send_failed",
  errors,
});

// An SMTP error's message and fields hold the recipient's address, so only
// its codes are logged.
const fieldOf = (errors: unknown[], field: "code" | "responseCode") =>
  errors.flatMap((error) => {
    const value = (error as Partial<Record<typeof field, unknown>> | null)?.[
      field
    ];
    return value === undefined ? [] : [value];
  });

const send = async (
  to: string,
  feedback: Feedback,
  ticket: FeedbackTicket,
): Promise<SendOutcome> => {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<SendOutcome>((resolve) => {
    timer = setTimeout(
      () => resolve({ sent: false, reason: "timeout" }),
      SEND_TIMEOUT_MS,
    );
  });
  const attempt = async (): Promise<SendOutcome> => {
    try {
      const results = await mail.sendTemplateMessages(
        Templates.feedbackConfirmation,
        {
          to,
          subject: `We got your F3 feedback (${ticket.reference})`,
          typeName: FEEDBACK_TYPE_NAMES[feedback.type],
          message: feedback.message,
          reference: ticket.reference,
          url: ticket.url,
        },
      );
      const errors = results.filter((result) => result instanceof Error);
      return errors.length > 0 ? failed(errors) : { sent: true };
    } catch (error) {
      return failed(error instanceof AggregateError ? error.errors : [error]);
    }
  };
  try {
    return await Promise.race([attempt(), timeout]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Emails the sender a copy of their feedback. Returns false, without throwing,
 * when it couldn't: the ticket exists, so an error would make people send it
 * again. A send that times out may still arrive.
 */
export const sendFeedbackConfirmation = async (
  feedback: Feedback,
  ticket: FeedbackTicket,
): Promise<boolean> => {
  const ids = {
    reference: ticket.reference,
    ...submitterIdOf(feedback.submitter),
  };
  const to = feedback.submitter.email;
  if (!to || !maySendTo(to)) {
    logWarn("api.feedback.confirmation_refused", ids);
    return false;
  }
  const outcome = await send(to, feedback, ticket);
  if (outcome.sent) return true;
  const errors = outcome.reason === "send_failed" ? outcome.errors : [];
  logError("api.feedback.confirmation_failed", {
    ...ids,
    reason: outcome.reason,
    codes: fieldOf(errors, "code"),
    responseCodes: fieldOf(errors, "responseCode"),
  });
  return false;
};
