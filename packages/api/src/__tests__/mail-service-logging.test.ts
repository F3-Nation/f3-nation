import type * as Mail from "@acme/mail";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("a failed email", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is raised, and prints no recipient address", async () => {
    const { MailService, Templates } =
      await vi.importActual<typeof Mail>("@acme/mail");
    const sendMail = vi.fn();
    // The mail package has its own copy of nodemailer, which a module mock
    // here doesn't reach.
    vi.spyOn(
      MailService.prototype as unknown as { getTransporter: () => unknown },
      "getTransporter",
    ).mockReturnValue({ sendMail });
    const printed = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const address = "slaw@example.test";
    sendMail.mockRejectedValue(
      Object.assign(new Error(`550 ${address}`), {
        code: "EENVELOPE",
        responseCode: 550,
        command: "RCPT TO",
        rejected: [address],
      }),
    );

    await expect(
      new MailService().sendTemplateMessages(Templates.feedbackConfirmation, {
        to: address,
        subject: "Subject",
        typeName: "Bug",
        message: "Message",
        reference: "#1",
      }),
    ).rejects.toBeInstanceOf(AggregateError);

    expect(printed).toHaveBeenCalledExactlyOnceWith("Email send failed:", {
      code: "EENVELOPE",
      responseCode: 550,
      command: "RCPT TO",
    });
  });
});
