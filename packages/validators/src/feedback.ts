import { z } from "zod";

// Client code can import this file, so it must not import @acme/db.

export const FEEDBACK_TYPES = ["bug", "idea", "question", "other"] as const;
export type FeedbackType = (typeof FEEDBACK_TYPES)[number];

export const FEEDBACK_MESSAGE_MAX = 5000;

export const FeedbackInputSchema = z.object({
  type: z.enum(FEEDBACK_TYPES).describe("What kind of feedback this is"),
  message: z
    .string()
    .trim()
    .min(1, { error: "Message is required" })
    .max(FEEDBACK_MESSAGE_MAX)
    .describe("What the person wrote. It may become public."),
  app: z
    .string()
    .max(50)
    .regex(/^[a-z0-9][a-z0-9-]*$/, {
      error: "Use lowercase letters, numbers and hyphens",
    })
    .describe("Short name of the app the feedback was sent from, e.g. map"),
  page: z
    .string()
    .startsWith("/", { error: "Send a path, starting with /" })
    // A query string or fragment can hold personal details and tokens.
    .transform((page) => page.replace(/[?#].*$/s, ""))
    .pipe(z.string().max(2000))
    .optional()
    .describe(
      "Path of the page the person was on, up to 2,000 characters. Any query string or fragment is dropped, and doesn't count.",
    ),
  appVersion: z
    .string()
    .max(50)
    .regex(/^[\w.+-]+$/)
    .optional()
    .describe("Version of the app"),
  browser: z.string().max(500).optional().describe("Browser user agent"),
  screen: z
    .string()
    .regex(/^\d{1,5}x\d{1,5}$/, { error: "Use width x height, e.g. 390x844" })
    .optional()
    .describe("Screen size in pixels, as width x height, e.g. 390x844"),
  contactEmail: z
    .email()
    .max(320)
    .optional()
    .describe(
      "The sender's email. Required with an API key, and refused from a signed-in person, who is identified by their account. A public ticket never holds it, so keep your own record if you need to reach the sender.",
    ),
});
export type FeedbackInput = z.input<typeof FeedbackInputSchema>;

export const FeedbackOutputSchema = z.object({
  reference: z.string().describe("The ticket's reference, e.g. #42"),
  url: z.url().optional().describe("Link to the ticket, when it has one"),
  emailSent: z
    .boolean()
    .describe(
      "Whether the confirmation email is known to have been sent. When false, it may still arrive.",
    ),
});
export type FeedbackOutput = z.infer<typeof FeedbackOutputSchema>;
