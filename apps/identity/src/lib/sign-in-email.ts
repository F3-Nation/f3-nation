import { createTransport } from "nodemailer";

import { NO_TRACKING_HEADERS } from "~/lib/mail-headers";
import { env } from "~/env";

let transporter: ReturnType<typeof createTransport> | null = null;

/** Emails a sign-in code through EMAIL_SERVER (Mailpit in local dev). */
export async function sendSignInCode(email: string, code: string) {
  transporter ??= createTransport(env.EMAIL_SERVER);
  await transporter.sendMail({
    from: env.EMAIL_FROM,
    to: email,
    subject: "Your F3 sign-in code",
    text: [
      `Your F3 sign-in code is ${code}.`,
      "It expires in 5 minutes.",
      "If you didn't ask for this code, you can ignore this email.",
    ].join("\n\n"),
    html: `
      <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
        <p>Your F3 sign-in code is</p>
        <p style="font-size: 32px; font-weight: bold; letter-spacing: 8px; text-align: center; padding: 16px; background: #f5f5f5; border-radius: 8px;">${code}</p>
        <p>It expires in 5 minutes.</p>
        <p style="color: #666; font-size: 12px;">If you didn't ask for this code, you can ignore this email.</p>
      </div>
    `,
    headers: NO_TRACKING_HEADERS,
  });
}
