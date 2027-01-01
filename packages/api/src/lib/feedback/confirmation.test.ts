import { describe, expect, it } from "vitest";

import { renderTemplate, Templates } from "@acme/mail";

const data = {
  typeName: "Idea",
  message: `<img src=x onerror="alert(1)"> & 'more'`,
  reference: "#42",
  url: 'https://tickets.example.test/42?a=1&b="2"',
};

describe("the feedback confirmation email", () => {
  it("escapes what the sender wrote and links the ticket", () => {
    const html = renderTemplate(Templates.feedbackConfirmation, data);

    expect(html).not.toContain("<img");
    expect(html).toContain(
      "&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;more&#39;",
    );
    expect(html).toContain("Idea");
    expect(html).toContain("#42");
    expect(html).toContain(
      'href="https://tickets.example.test/42?a=1&amp;b=&quot;2&quot;"',
    );
  });

  it("has no link when the ticket has none", () => {
    const html = renderTemplate(Templates.feedbackConfirmation, {
      ...data,
      url: undefined,
    });

    expect(html).not.toContain("<a ");
  });
});
