import { describe, expect, it, vi } from "vitest";

import { renderTemplate, Templates } from "@acme/mail/templates";

// The account merge emails of docs/specs/account-merge.md, as text.
const account = {
  oldEmail: "old@example.test",
  keptEmail: "new@example.test",
  keptF3Name: "<b>Tackle</b>",
};
const text = (html: string) =>
  html
    .replace(/<style>.*?<\/style>/gs, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");

describe("account merge emails", () => {
  it("tells the old address what entering the code does", () => {
    const html = renderTemplate(Templates.accountMergeCode, {
      ...account,
      code: "123456",
      minutes: 10,
      declineUrl: 'https://me.example.test/account-merge/decline#token=a"b',
    });
    const body = text(html);

    expect(body).toContain("123456");
    expect(body).toContain("works for 10 minutes");
    expect(body).toContain(
      "lets them merge the account for old@example.test into new@example.test (&lt;b&gt;Tackle&lt;/b&gt;) and delete it",
    );
    expect(body).toContain("Never share the code");
    expect(html).toContain(
      'href="https://me.example.test/account-merge/decline#token=a&quot;b"',
    );
    expect(html).not.toContain("<b>");
  });

  it.each([
    ["requester", "Your whole merge request is declined"],
    ["oldEmail", "You declined the request"],
    ["it", "declined merge request 7"],
  ] as const)("tells the %s about a decline", (audience, words) => {
    const body = text(
      renderTemplate(Templates.accountMergeDeclined, {
        ...account,
        audience,
        requestId: 7,
      }),
    );
    expect(body).toContain(words);
    expect(body).toContain("new@example.test");
  });

  it("tells a contacted address about a cancelled request", () => {
    const body = text(
      renderTemplate(Templates.accountMergeCancelled, {
        ...account,
        keptF3Name: null,
      }),
    );
    expect(body).toContain("old@example.test into new@example.test was");
  });
});

describe("MailService", () => {
  it("keeps the recipient out of the log when a send fails", async () => {
    const { MailService } =
      await vi.importActual<Record<"MailService", new () => object>>(
        "@acme/mail",
      );
    const service = new MailService() as {
      transporter: unknown;
      sendTemplateMessages: (name: string, message: object) => Promise<unknown>;
    };
    service.transporter = {
      sendMail: () =>
        Promise.reject(
          Object.assign(new Error("550 <old@example.test>: no such user"), {
            code: "EENVELOPE",
            responseCode: 550,
            command: "RCPT TO",
            recipient: "old@example.test",
          }),
        ),
    };
    const logged = vi.spyOn(console, "error").mockReturnValue(undefined);

    await expect(
      service.sendTemplateMessages(Templates.accountMergeCancelled, {
        ...account,
        to: account.oldEmail,
      }),
    ).rejects.toThrow("1/1 emails failed to send");

    expect(logged.mock.calls).toEqual([
      [
        "Email send failed:",
        { code: "EENVELOPE", responseCode: 550, command: "RCPT TO" },
      ],
    ]);
    logged.mockRestore();
  });
});
