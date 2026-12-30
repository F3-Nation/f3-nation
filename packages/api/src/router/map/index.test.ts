import type * as Mail from "@acme/mail";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sendTemplateMessages = vi.hoisted(() => vi.fn());

vi.mock("@acme/mail", async (importOriginal) => ({
  ...(await importOriginal<typeof Mail>()),
  MailService: class {
    sendTemplateMessages = sendTemplateMessages;
  },
}));

import { Templates } from "@acme/mail";

import {
  createTestClient,
  mockAuthWithSession,
} from "../../__tests__/test-utils";

const message = {
  type: "feedback",
  subject: "Wrong start time",
  email: "",
  description: "The Tuesday workout starts at 0530.",
};

describe("map.submitFeedback", () => {
  beforeEach(async () => {
    sendTemplateMessages.mockReset();
    await mockAuthWithSession(null);
  });

  it.each([
    ["an empty subject", { subject: "" }],
    ["a whitespace-only subject", { subject: "  \n " }],
    ["an empty description", { description: "" }],
    ["a whitespace-only description", { description: "  \n " }],
  ])("rejects %s without sending an email", async (_, blank) => {
    await expect(
      createTestClient().map.submitFeedback({ ...message, ...blank }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(sendTemplateMessages).not.toHaveBeenCalled();
  });

  it("sends a message that has no email address", async () => {
    await expect(
      createTestClient().map.submitFeedback(message),
    ).resolves.toEqual({ success: true });
    expect(sendTemplateMessages).toHaveBeenCalledExactlyOnceWith(
      Templates.feedbackForm,
      message,
    );
  });
});
