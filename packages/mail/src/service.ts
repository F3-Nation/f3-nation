import nodemailer from "nodemailer";
import type Mail from "nodemailer/lib/mailer";
import type SMTPConnection from "nodemailer/lib/smtp-connection";
import type SMTPTransport from "nodemailer/lib/smtp-transport";

import { env } from "@acme/env";

import type { TemplateType } from "./templates";
import { DefaultSubject, renderTemplate, Templates } from "./templates";

// getTransporter() always calls createTransport() with a plain SMTP connection
// string, so pin to SMTPTransport's result type directly. The previous
// ReturnType<typeof createTransport> derivation relied on TS resolving
// utility types against an overloaded function's *last* signature, which
// nodemailer 10 turned into a generic `Mail<any>` catch-all, collapsing
// SentMessageInfo (and every value pushed into arrays typed with it) to `any`.
type AppTransporter = Mail<SMTPTransport.SentMessageInfo>;
type SentMessageInfo = SMTPTransport.SentMessageInfo;

/**
 * Default recipients for each template
 */
export const DefaultTo: Partial<Record<Templates, string | string[]>> = {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- env validation is skipped on CI/SKIP_ENV_VALIDATION builds
  [Templates.feedbackForm]: env.EMAIL_ADMIN_DESTINATIONS?.split(",") ?? [],
};

type TemplateMessage<T extends Templates> = TemplateType[T] & {
  to?: string | string[];
  cc?: string | string[];
  subject?: string;
  from?: string;
};

type TemplateMessageParams<T extends Templates> =
  TemplateMessage<T>[] | TemplateMessage<T>;

export class MailService {
  private transporter: AppTransporter | null = null;
  templates = Templates;
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- env validation is skipped on CI/SKIP_ENV_VALIDATION builds
  adminDestinations: string[] = env.EMAIL_ADMIN_DESTINATIONS?.split(",") ?? [];

  constructor() {
    //
  }

  /**
   * Render a template with the given parameters (type-safe)
   */
  public getTemplate<T extends Templates>(
    name: T,
    params: TemplateType[T],
  ): string {
    return renderTemplate(name, params);
  }

  /**
   * Preview a template (for testing/admin purposes)
   */
  public previewTemplate<T extends Templates>(
    name: T,
    params: TemplateType[T],
  ): string {
    return this.getTemplate(name, params);
  }

  async sendTemplateMessages<T extends Templates>(
    template: T,
    params: TemplateMessageParams<T>,
  ) {
    const paramsArray = Array.isArray(params) ? params : [params];
    if (!DefaultTo[template] && !paramsArray.every((p) => p.to)) {
      throw new Error("Missing to and no default to set");
    }

    if (!DefaultSubject[template] && !paramsArray.every((p) => p.subject)) {
      throw new Error("Missing subject and no default subject set");
    }

    const batchSize = 100;
    const sent: (Error | SentMessageInfo)[] = [];

    // Create batches
    for (let i = 0; i < paramsArray.length; i += batchSize) {
      const batchParams = paramsArray.slice(i, i + batchSize);
      const batchMessages = batchParams.map((item) => ({
        ...item,
        from: item.from ?? env.EMAIL_FROM,
        to: item.to ?? DefaultTo[template],
        subject: item.subject ?? DefaultSubject[template],
        html: this.getTemplate(template, item),
      }));
      const sentBatch = await this.sendViaTransporter(batchMessages);
      sent.push(...sentBatch);
    }

    return sent;
  }

  private getTransporter() {
    this.transporter ??= nodemailer.createTransport(env.EMAIL_SERVER);
    return this.transporter;
  }

  private async sendViaTransporter(messages: Mail.Options[], batchSize = 50) {
    if (messages.some((m) => m.text)) {
      throw new Error("Text is not supported, just use html");
    }

    // Disable SendGrid click/open tracking - makes links look suspicious
    // See: https://github.com/F3-Nation/f3-nation/issues/45
    const sendGridHeaders = {
      "X-SMTPAPI": JSON.stringify({
        filters: {
          clicktrack: { settings: { enable: 0 } },
          opentrack: { settings: { enable: 0 } },
        },
      }),
    };

    const batches = messages.reduce((acc, message, i) => {
      const batchIndex = Math.floor(i / batchSize);
      acc[batchIndex] = acc[batchIndex] ?? [];
      acc[batchIndex].push(message);
      return acc;
    }, [] as Mail.Options[][]);

    const sentInfo: (SentMessageInfo | Error)[] = [];

    for (const batch of batches) {
      await Promise.all(
        batch.map((msg) => {
          const t = this.getTransporter();
          return t
            .sendMail({ ...msg, headers: sendGridHeaders })
            .then((info) => {
              sentInfo.push(info);
              console.log("\x1b[32m", "Message sent successfully!");
            })
            .catch((error: Error) => {
              sentInfo.push(error);
              // The error itself holds the recipient's address.
              const { code, responseCode, command } =
                error as SMTPConnection.SMTPError;
              console.error("Email send failed:", {
                code,
                responseCode,
                command,
              });
            });
        }),
      );
    }

    const errors = sentInfo.filter((r): r is Error => r instanceof Error);
    if (errors.length > 0) {
      throw new AggregateError(
        errors,
        `${errors.length}/${sentInfo.length} emails failed to send`,
      );
    }

    return sentInfo;
  }
}

export const mail = new MailService();
