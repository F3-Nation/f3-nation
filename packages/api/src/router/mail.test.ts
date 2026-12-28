/**
 * Tests for the mail router.
 *
 * The schema tests guard the narrowing of `supportedTemplateSchema` to the
 * templates the sendTest and preview handlers actually implement, preventing
 * unsupported templates from passing validation (where sendTest and preview
 * would treat them as mapChangeRequest). The handler tests use the mail mock
 * from the test setup, so nothing is sent.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { mail, Templates } from "@acme/mail";

import {
  createEditorSession,
  createNationAdminSession,
  createTestClient,
  mockAuthWithSession,
} from "../__tests__/test-utils";
import { supportedTemplateSchema } from "./mail";

describe("mail router · supportedTemplateSchema", () => {
  it("accepts the implemented templates", () => {
    expect(
      supportedTemplateSchema.safeParse(Templates.feedbackForm).success,
    ).toBe(true);
    expect(
      supportedTemplateSchema.safeParse(Templates.mapChangeRequest).success,
    ).toBe(true);
  });

  it("rejects templates with no handler implementation", () => {
    expect(
      supportedTemplateSchema.safeParse(Templates.regionInABox).success,
    ).toBe(false);
  });

  it("rejects unknown template values", () => {
    expect(supportedTemplateSchema.safeParse("not-a-template").success).toBe(
      false,
    );
  });
});

// The test setup replaces both with vi.fn(); neither uses `this`.
// eslint-disable-next-line @typescript-eslint/unbound-method
const { sendTemplateMessages, getTemplate } = vi.mocked(mail);

describe("mail router · handlers", () => {
  afterEach(() => {
    sendTemplateMessages.mockReset();
    getTemplate.mockReset();
  });

  it("lists only the implemented templates", async () => {
    await mockAuthWithSession(await createNationAdminSession());
    const { templates } = await createTestClient().mail.templates();
    expect(templates.map((t) => t.id)).toEqual([
      Templates.feedbackForm,
      Templates.mapChangeRequest,
    ]);
  });

  it("refuses an editor", async () => {
    await mockAuthWithSession(
      createEditorSession({ orgId: 1, orgName: "Synthetic Region" }),
    );
    await expect(createTestClient().mail.templates()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });

  it("refuses an admin of a region on every procedure", async () => {
    const roles = [
      { orgId: 999, orgName: "Synthetic Region", roleName: "admin" as const },
    ];
    const session = await createNationAdminSession();
    await mockAuthWithSession({
      ...session,
      roles,
      user: { ...session.user, roles },
    });
    const client = createTestClient();

    await expect(client.mail.templates()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(
      client.mail.sendTest({
        template: Templates.feedbackForm,
        to: "sink@example.com",
        data: {},
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(
      client.mail.preview({ template: Templates.feedbackForm, data: {} }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(sendTemplateMessages).not.toHaveBeenCalled();
    expect(getTemplate).not.toHaveBeenCalled();
  });

  it("sends a feedback form with defaults for missing fields", async () => {
    await mockAuthWithSession(await createNationAdminSession());
    const result = await createTestClient().mail.sendTest({
      template: Templates.feedbackForm,
      to: "sink@example.com",
      data: { subject: "Synthetic subject" },
    });
    expect(result).toEqual({
      success: true,
      message: "Test email sent to sink@example.com",
    });
    expect(sendTemplateMessages).toHaveBeenCalledExactlyOnceWith(
      Templates.feedbackForm,
      {
        to: "sink@example.com",
        type: "Test Type",
        email: "test@example.com",
        subject: "Synthetic subject",
        description: "Test Description",
      },
    );
  });

  it("sends a map change request with the recipient's role and region", async () => {
    await mockAuthWithSession(await createNationAdminSession());
    await createTestClient().mail.sendTest({
      template: Templates.mapChangeRequest,
      to: "sink@example.com",
      data: {
        requestsUrl: "https://admin.example.invalid/requests",
        noAdminsNotice: true,
        recipientRole: "admin",
        recipientOrg: "Synthetic Region",
      },
    });
    expect(sendTemplateMessages).toHaveBeenCalledExactlyOnceWith(
      Templates.mapChangeRequest,
      {
        to: "sink@example.com",
        regionName: "Test Region",
        workoutName: "Test Workout",
        requestType: "Update",
        submittedBy: "Test User",
        requestsUrl: "https://admin.example.invalid/requests",
        noAdminsNotice: true,
        recipientRole: "admin",
        recipientOrg: "Synthetic Region",
      },
    );
  });

  it("reports a send failure instead of throwing", async () => {
    await mockAuthWithSession(await createNationAdminSession());
    sendTemplateMessages.mockRejectedValueOnce(new Error("SMTP unavailable"));
    const result = await createTestClient().mail.sendTest({
      template: Templates.feedbackForm,
      to: "sink@example.com",
      data: {},
    });
    expect(result).toEqual({ success: false, message: "SMTP unavailable" });
  });

  it("previews each template without sending", async () => {
    await mockAuthWithSession(await createNationAdminSession());
    getTemplate
      .mockReturnValueOnce("<p>feedback</p>")
      .mockReturnValueOnce("<p>map change</p>");
    const client = createTestClient();
    await expect(
      client.mail.preview({ template: Templates.feedbackForm, data: {} }),
    ).resolves.toEqual({ html: "<p>feedback</p>" });
    await expect(
      client.mail.preview({
        template: Templates.mapChangeRequest,
        data: { regionName: "Synthetic Region" },
      }),
    ).resolves.toEqual({ html: "<p>map change</p>" });
    expect(getTemplate).toHaveBeenLastCalledWith(
      Templates.mapChangeRequest,
      expect.objectContaining({
        regionName: "Synthetic Region",
        noAdminsNotice: false,
        recipientRole: undefined,
        recipientOrg: undefined,
      }),
    );
    expect(sendTemplateMessages).not.toHaveBeenCalled();
  });
});
