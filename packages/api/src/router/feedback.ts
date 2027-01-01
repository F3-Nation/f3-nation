import { MemoryRatelimiter } from "@orpc/experimental-ratelimit/memory";
import { ORPCError } from "@orpc/server";

import { env } from "@acme/env";
import { Header } from "@acme/shared/common/enums";
import {
  FeedbackInputSchema,
  FeedbackOutputSchema,
} from "@acme/validators/feedback";

import { getFeedbackDestination } from "../feedback-config";
import { sendFeedbackConfirmation } from "../lib/feedback/confirmation";
import type {
  Feedback,
  FeedbackSubmitter,
  FeedbackTicket,
} from "../lib/feedback/destination";
import { ticketUnconfirmed } from "../lib/feedback/destination";
import { logError } from "../logger";
import type { Context } from "../shared";
import { protectedProcedure } from "../shared";

const MINUTE_MS = 60_000;

// Each submission can create a public ticket that notifies people. Failed
// attempts count too, because some of them may have created one. The count is in
// memory, so each running instance allows this many.
const limiter = new MemoryRatelimiter({
  maxRequests: 10,
  window: 60 * MINUTE_MS,
});

/**
 * Stops a form that another site posts to this API from sending feedback as
 * whoever is signed in. A browser attaches the session cookie to a form posted
 * from a sibling subdomain, but it can't add this header to one, and CORS
 * refuses a script that sends both.
 */
const assertNamesClient = (headers: Headers | null | undefined) => {
  if (headers?.get(Header.Client)) return;
  throw new ORPCError("BAD_REQUEST", {
    message: "Send a client header that names your app",
  });
};

// F3's Staging test addresses, which reach a shared group. Anything else there
// may belong to a real person, so it is refused, including the Slack bot's
// +fng- and +pending- addresses.
const STAGING_SINK_ADDRESS =
  /^dev\.staging-email-sink\+[1-9]\d*@f3nation\.com$/i;

const assertAllowedEmail = ({ email }: FeedbackSubmitter) => {
  if (env.NEXT_PUBLIC_CHANNEL !== "staging") return;
  if (email && STAGING_SINK_ADDRESS.test(email)) return;
  throw new ORPCError("BAD_REQUEST", {
    message:
      "Staging accepts only email addresses like dev.staging-email-sink+<number>@f3nation.com, where <number> is a whole number above 0",
  });
};

const resolveSubmitter = (
  session: NonNullable<Context["session"]>,
  contactEmail: string | undefined,
): FeedbackSubmitter => {
  if (session.apiKey) {
    if (!contactEmail) {
      throw new ORPCError("BAD_REQUEST", {
        message: "contactEmail is required with an API key",
      });
    }
    return {
      kind: "apiKey",
      apiKeyId: session.apiKey.id,
      email: contactEmail,
    };
  }
  if (contactEmail) {
    throw new ORPCError("BAD_REQUEST", {
      message: "contactEmail is only for API keys; your account identifies you",
    });
  }
  return {
    kind: "user",
    userId: session.id,
    name: session.user?.name ?? undefined,
    email: session.email ?? undefined,
  };
};

const assertWithinLimit = async (submitter: FeedbackSubmitter) => {
  const key =
    submitter.kind === "user"
      ? `user:${submitter.userId}`
      : `apiKey:${submitter.apiKeyId}`;
  const { success, reset } = await limiter.limit(key);
  if (success) return;
  const waitMs = reset ? reset - Date.now() : MINUTE_MS;
  throw new ORPCError("TOO_MANY_REQUESTS", {
    message: `You've reached the hourly limit for sending feedback. Try again in ${Math.ceil(waitMs / MINUTE_MS)} min.`,
  });
};

export const feedbackRouter = {
  submit: protectedProcedure
    .input(FeedbackInputSchema)
    .route({
      method: "POST",
      path: "/submit",
      tags: ["feedback"],
      summary: "Send feedback",
      description:
        "Creates a ticket for the F3 tech support team, emails the sender a copy and returns the ticket's reference. emailSent is false when the email couldn't be sent, and the ticket exists all the same. Staging refuses any sender whose address isn't one of F3's test addresses. The message may become public, together with the sender's F3 user ID or the API key's ID, so it should not contain contact details. A success means the ticket exists. BAD_GATEWAY means it was not created. GATEWAY_TIMEOUT means it may have been, so sending again can create a duplicate. SERVICE_UNAVAILABLE means feedback is turned off. Each person or API key can send only a few an hour.",
    })
    .output(FeedbackOutputSchema)
    .handler(async ({ context, input }) => {
      assertNamesClient(context.reqHeaders);
      const { contactEmail, ...details } = input;
      // protectedProcedure has already refused a caller with no session.
      const submitter = resolveSubmitter(context.session!, contactEmail);
      assertAllowedEmail(submitter);

      const destination = getFeedbackDestination();
      if (!destination) {
        throw new ORPCError("SERVICE_UNAVAILABLE", {
          message: "Feedback isn't available right now",
        });
      }
      await assertWithinLimit(submitter);

      const feedback: Feedback = { ...details, submitter };
      let ticket: FeedbackTicket;
      try {
        ticket = await destination.submit(feedback);
      } catch (error) {
        if (error instanceof ORPCError) throw error;
        logError("api.feedback.submit_failed", { app: input.app }, error);
        // The failure may have come after the ticket was created.
        throw ticketUnconfirmed();
      }
      const emailSent = await sendFeedbackConfirmation(feedback, ticket);
      return { ...ticket, emailSent };
    }),
};
