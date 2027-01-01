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

describe("the override email", () => {
  const overridden = { ...account, holdUntil: "2030-01-04T15:30:00.000Z" };

  it("tells the old address when the hold ends and how to stop the merge", () => {
    const html = renderTemplate(Templates.accountMergeOverridden, {
      ...overridden,
      audience: "oldEmail",
      declineUrl: "https://me.example.test/account-merge/decline#token=abc",
    });
    const body = text(html);
    expect(body).toMatch(
      /After January 4, 2030 at 3:30\sPM UTC they can merge/,
    );
    expect(body).toContain("delete it");
    expect(html).toContain(
      'href="https://me.example.test/account-merge/decline#token=abc"',
    );
    expect(html).not.toContain("<b>");
  });

  it("tells the requester to come back, without the decline link", () => {
    const html = renderTemplate(Templates.accountMergeOverridden, {
      ...overridden,
      audience: "requester",
    });
    expect(text(html)).toMatch(
      /After January 4, 2030 .* go back to your merge/,
    );
    expect(html).not.toContain("href=");
  });
});

describe("the completed email", () => {
  const done = {
    keptEmail: account.keptEmail,
    keptF3Name: account.keptF3Name,
    moved: ["12 past workouts", "1 role"],
  };

  it("tells the kept address what moved and which emails to stop using", () => {
    const html = renderTemplate(Templates.accountMergeCompleted, {
      ...done,
      audience: "kept",
      oldEmails: [account.oldEmail, "<i>older@example.test"],
    });
    const body = text(html);
    expect(body).toContain("The F3 accounts for");
    expect(body).toContain("12 past workouts 1 role");
    expect(body).toMatch(
      /Never use old@example\.test , &lt;i&gt;older@example\.test to sign in to F3 or Slack again/,
    );
    expect(body).toContain("Use new@example.test instead");
    expect(html).not.toContain("<i>");
  });

  it("tells an old address to stop using it, also when nothing moved", () => {
    const body = text(
      renderTemplate(Templates.accountMergeCompleted, {
        ...done,
        audience: "old",
        oldEmails: [account.oldEmail],
        moved: [],
      }),
    );
    expect(body).toContain("The F3 account for old@example.test was merged");
    expect(body).toContain("There was nothing to move");
    expect(body).toContain("Never use this email to sign in to F3 or Slack");
    expect(body).toContain("Use new@example.test instead");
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
