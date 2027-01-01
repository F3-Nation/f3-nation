import { mail, Templates } from "@acme/mail";

import { logError } from "../../logger";
import type { Feedback, FeedbackTicket } from "./destination";
import { FEEDBACK_TYPE_NAMES, submitterIdOf } from "./destination";

// The sender is waiting for the answer, and the ticket already exists.
const SEND_TIMEOUT_MS = 5_000;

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

const attempt = async (
  to: string,
  feedback: Feedback,
  ticket: FeedbackTicket,
): Promise<SendOutcome> => {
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

/** Resolves as soon as the send does, or says it timed out. */
const withinTimeout = async (
  sending: Promise<SendOutcome>,
): Promise<SendOutcome> => {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<SendOutcome>((resolve) => {
    timer = setTimeout(
      () => resolve({ sent: false, reason: "timeout" }),
      SEND_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([sending, timeout]);
  } finally {
    clearTimeout(timer);
  }
};

const logFailure = (
  ids: Record<string, unknown>,
  outcome: Exclude<SendOutcome, { sent: true }>,
) => {
  const errors = outcome.reason === "send_failed" ? outcome.errors : [];
  logError("api.feedback.confirmation_failed", {
    ...ids,
    reason: outcome.reason,
    errorNames: errors.flatMap((error) =>
      error instanceof Error ? [error.name] : [],
    ),
    codes: fieldOf(errors, "code"),
    responseCodes: fieldOf(errors, "responseCode"),
  });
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
  if (!to) {
    logError("api.feedback.confirmation_failed", {
      ...ids,
      reason: "no_address",
    });
    return false;
  }
  const sending = attempt(to, feedback, ticket);
  const outcome = await withinTimeout(sending);
  if (outcome.sent) return true;
  logFailure(ids, outcome);
  if (outcome.reason === "timeout") {
    void sending.then((late) => {
      if (!late.sent) logFailure(ids, late);
    });
  }
  return false;
};
