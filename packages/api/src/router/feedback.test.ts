import type { Session } from "@acme/auth";
import type * as Env from "@acme/env";
import { createRouterClient, ORPCError } from "@orpc/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const config = vi.hoisted(() => ({
  submit: vi.fn(),
  isConfigured: true,
  channel: "local",
  send: vi.fn(),
}));

vi.mock("@acme/env", async (importOriginal) => {
  const actual = await importOriginal<typeof Env>();
  return {
    ...actual,
    env: new Proxy(actual.env, {
      get: (target, key) =>
        key === "NEXT_PUBLIC_CHANNEL"
          ? config.channel
          : (Reflect.get(target, key) as unknown),
    }),
  };
});

vi.mock("../feedback-config", () => ({
  getFeedbackDestination: () =>
    config.isConfigured ? { submit: config.submit } : null,
}));

import { mail, Templates } from "@acme/mail";

import { createTestClient, mockAuthWithSession } from "../__tests__/test-utils";
import { router } from "../index";
import * as logger from "../logger";

let nextId = 500_000;

/** A new id each time, because the limiter counts per person for the whole run. */
const signedIn = (): Session => {
  const id = nextId++;
  return {
    id,
    email: "slaw@example.test",
    user: {
      id: String(id),
      email: "slaw@example.test",
      name: "Slaw",
      roles: [],
    },
    roles: [],
    expires: new Date(Date.now() + 60_000).toISOString(),
  };
};

const apiKey = (): { session: Session; keyId: number } => {
  const keyId = nextId++;
  const session = signedIn();
  return {
    keyId,
    session: { ...session, id: -1, email: undefined, apiKey: { id: keyId } },
  } as unknown as { session: Session; keyId: number };
};

const input = {
  type: "bug" as const,
  message: "The Tuesday workout is in the wrong place.",
  app: "map",
};

const submit = (extra: Record<string, unknown> = {}) =>
  createTestClient().feedback.submit({ ...input, ...extra });

describe("feedback.submit", () => {
  beforeEach(async () => {
    config.isConfigured = true;
    config.submit.mockReset();
    config.submit.mockResolvedValue({
      reference: "#42",
      url: "https://tickets.example.test/42",
    });
    await mockAuthWithSession(signedIn());
    config.channel = "local";
    config.send.mockReset();
    config.send.mockResolvedValue([]);
    vi.spyOn(mail, "sendTemplateMessages").mockImplementation(config.send);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("creates one ticket for a signed-in person and returns its reference", async () => {
    const session = signedIn();
    await mockAuthWithSession(session);

    await expect(
      submit({
        message: "  The Tuesday workout is in the wrong place. \n",
        page: "/workouts/12",
        appVersion: "1.2.3",
        browser: "Firefox",
        screen: "390x844",
      }),
    ).resolves.toEqual({
      reference: "#42",
      url: "https://tickets.example.test/42",
      emailSent: true,
    });

    expect(config.submit).toHaveBeenCalledExactlyOnceWith({
      type: "bug",
      message: "The Tuesday workout is in the wrong place.",
      app: "map",
      page: "/workouts/12",
      appVersion: "1.2.3",
      browser: "Firefox",
      screen: "390x844",
      submitter: {
        kind: "user",
        userId: session.id,
        name: "Slaw",
        email: "slaw@example.test",
      },
    });
  });

  it("returns only the reference when the ticket has no link", async () => {
    config.submit.mockResolvedValue({ reference: "HD-7" });

    await expect(submit()).resolves.toEqual({
      reference: "HD-7",
      emailSent: true,
    });
  });

  it.each([
    ["a query string", "/map?email=slaw@example.test", "/map"],
    ["a fragment", "/map#token=secret", "/map"],
    ["both", "/map?a=1#b?c", "/map"],
  ])("drops %s from the page", async (_, page, expected) => {
    await submit({ page });

    expect(config.submit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ page: expected }),
    );
  });

  it("submits for an API key that gives a contact email", async () => {
    const { session, keyId } = apiKey();
    await mockAuthWithSession(session);

    await expect(
      submit({ app: "f3-milwaukee", contactEmail: "web@example.test" }),
    ).resolves.toMatchObject({ reference: "#42" });

    expect(config.submit).toHaveBeenCalledExactlyOnceWith({
      type: "bug",
      message: "The Tuesday workout is in the wrong place.",
      app: "f3-milwaukee",
      submitter: {
        kind: "apiKey",
        apiKeyId: keyId,
        email: "web@example.test",
      },
    });
  });

  it("refuses an API key that gives no contact email", async () => {
    await mockAuthWithSession(apiKey().session);

    await expect(submit()).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(config.submit).not.toHaveBeenCalled();
  });

  it("refuses a contact email from a signed-in person", async () => {
    await expect(
      submit({ contactEmail: "other@example.test" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(config.submit).not.toHaveBeenCalled();
  });

  it("refuses a signed-out caller", async () => {
    await mockAuthWithSession(null);

    await expect(submit()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(config.submit).not.toHaveBeenCalled();
  });

  it.each([undefined, ""])(
    "refuses a signed-in person's call whose client header is %j",
    async (client) => {
      const reqHeaders = new Headers(client === undefined ? {} : { client });
      const caller = createRouterClient(router, { context: { reqHeaders } });

      await expect(caller.feedback.submit(input)).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: "Send a client header that names your app",
      });
      expect(config.submit).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["an empty message", { message: "" }],
    ["a blank message", { message: " \n " }],
    ["a message over the limit", { message: "a".repeat(5001) }],
    ["an unknown type", { type: "praise" }],
    ["an app name with other characters", { app: "map\n- [ ] x" }],
    ["a page that isn't a path", { page: "https://map.example.test/" }],
    ["a page over the limit", { page: `/${"p".repeat(2000)}` }],
    ["a malformed screen size", { screen: "wide" }],
  ])("refuses %s", async (_, bad) => {
    await expect(submit(bad)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(config.submit).not.toHaveBeenCalled();
  });

  it("accepts a message at the limit", async () => {
    await expect(submit({ message: "a".repeat(5000) })).resolves.toMatchObject({
      reference: "#42",
    });
  });

  it("refuses the 11th submission in an hour from one person, and nobody else's", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (let i = 0; i < 10; i++) await submit();

      await expect(submit()).rejects.toMatchObject({
        code: "TOO_MANY_REQUESTS",
      });
      expect(config.submit).toHaveBeenCalledTimes(10);

      const first = signedIn();
      await mockAuthWithSession(first);
      await expect(submit()).resolves.toMatchObject({ reference: "#42" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("counts attempts that failed at the destination", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      config.submit.mockRejectedValue(new ORPCError("GATEWAY_TIMEOUT"));
      for (let i = 0; i < 10; i++) {
        await expect(submit()).rejects.toMatchObject({
          code: "GATEWAY_TIMEOUT",
        });
      }

      await expect(submit()).rejects.toMatchObject({
        code: "TOO_MANY_REQUESTS",
      });
      expect(config.submit).toHaveBeenCalledTimes(10);
    } finally {
      vi.useRealTimers();
    }
  });

  it("accepts submissions again only once the hour has passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const start = Date.now();
      for (let i = 0; i < 10; i++) await submit();

      vi.setSystemTime(start + 59 * 60 * 1000);
      await expect(submit()).rejects.toMatchObject({
        code: "TOO_MANY_REQUESTS",
        message: expect.stringContaining("Try again in 1 min") as string,
      });

      vi.setSystemTime(start + 60 * 60 * 1000 + 1);
      await expect(submit()).resolves.toMatchObject({ reference: "#42" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("limits each API key separately", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await mockAuthWithSession(apiKey().session);
      const send = () => submit({ contactEmail: "web@example.test" });
      for (let i = 0; i < 10; i++) await send();

      await expect(send()).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
      expect(config.submit).toHaveBeenCalledTimes(10);

      await mockAuthWithSession(apiKey().session);
      await expect(send()).resolves.toMatchObject({ reference: "#42" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("accepts a short page whose query string is very long", async () => {
    await submit({ page: `/map?${"q".repeat(3000)}` });

    expect(config.submit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ page: "/map" }),
    );
  });

  it("counts a person and an API key with the same id separately", async () => {
    const session = signedIn();
    await mockAuthWithSession(session);
    for (let i = 0; i < 10; i++) await submit();

    await mockAuthWithSession({
      ...session,
      id: -1,
      apiKey: { id: session.id },
    } as unknown as Session);
    await expect(
      submit({ contactEmail: "web@example.test" }),
    ).resolves.toMatchObject({ reference: "#42" });
  });

  it("answers SERVICE_UNAVAILABLE when no destination is set", async () => {
    config.isConfigured = false;

    await expect(submit()).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
  });

  it.each(["BAD_GATEWAY", "GATEWAY_TIMEOUT"] as const)(
    "passes on the destination's %s",
    async (code) => {
      config.submit.mockRejectedValue(new ORPCError(code));

      await expect(submit()).rejects.toMatchObject({ code });
    },
  );

  it("reports an unexpected failure as unconfirmed and logs no message text", async () => {
    const logError = vi
      .spyOn(logger, "logError")
      .mockImplementation(() => undefined);
    const failure = new TypeError("boom");
    config.submit.mockRejectedValue(failure);

    await expect(submit()).rejects.toMatchObject({ code: "GATEWAY_TIMEOUT" });
    expect(logError).toHaveBeenCalledExactlyOnceWith(
      "api.feedback.submit_failed",
      { app: "map" },
      failure,
    );
  });

  describe("the confirmation email", () => {
    const sessionFor = (email: string | undefined): Session => ({
      ...signedIn(),
      email,
    });

    const quietLog = () =>
      vi.spyOn(logger, "logError").mockImplementation(() => undefined);

    it("goes to the account email with what the person sent", async () => {
      await submit();

      expect(config.send).toHaveBeenCalledExactlyOnceWith(
        Templates.feedbackConfirmation,
        {
          to: "slaw@example.test",
          subject: "We got your F3 feedback (#42)",
          typeName: "Bug",
          message: "The Tuesday workout is in the wrong place.",
          reference: "#42",
          url: "https://tickets.example.test/42",
        },
      );
    });

    it("goes to the contact email an API key supplies", async () => {
      await mockAuthWithSession(apiKey().session);

      await expect(
        submit({ contactEmail: "web@example.test" }),
      ).resolves.toMatchObject({ emailSent: true });

      expect(config.send).toHaveBeenCalledExactlyOnceWith(
        Templates.feedbackConfirmation,
        expect.objectContaining({ to: "web@example.test" }),
      );
    });

    it("reports a signed-in person with no address as not sent", async () => {
      await mockAuthWithSession(sessionFor(undefined));
      const logError = quietLog();

      await expect(submit()).resolves.toMatchObject({ emailSent: false });
      expect(config.send).not.toHaveBeenCalled();
      expect(logError).toHaveBeenCalledExactlyOnceWith(
        "api.feedback.confirmation_failed",
        expect.objectContaining({ reference: "#42", reason: "no_address" }),
      );
    });

    it("logs a send that fails after the answer has gone", async () => {
      const logError = quietLog();
      let fail: (error: Error) => void = () => undefined;
      const sending = new Promise<void>((called) => {
        config.send.mockImplementation(() => {
          called();
          return new Promise((_, reject) => (fail = reject));
        });
      });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const pending = submit();
        await sending;
        await vi.advanceTimersByTimeAsync(5_000);
        await pending;
        fail(Object.assign(new Error("refused"), { code: "EMESSAGE" }));
        await vi.advanceTimersByTimeAsync(0);

        expect(logError).toHaveBeenLastCalledWith(
          "api.feedback.confirmation_failed",
          expect.objectContaining({
            reason: "send_failed",
            codes: ["EMESSAGE"],
          }),
        );
        expect(logError).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("is not sent when the ticket wasn't created", async () => {
      config.submit.mockRejectedValue(new ORPCError("BAD_GATEWAY"));

      await expect(submit()).rejects.toMatchObject({ code: "BAD_GATEWAY" });
      expect(config.send).not.toHaveBeenCalled();
    });

    it("keeps the submission when sending fails, and logs no address or message", async () => {
      const logError = quietLog();
      const session = signedIn();
      await mockAuthWithSession(session);
      const refused = Object.assign(new Error("550 slaw@example.test"), {
        code: "EENVELOPE",
        responseCode: 550,
      });
      config.send.mockRejectedValue(new AggregateError([refused]));

      await expect(submit()).resolves.toMatchObject({
        reference: "#42",
        emailSent: false,
      });
      expect(logError).toHaveBeenCalledExactlyOnceWith(
        "api.feedback.confirmation_failed",
        {
          reference: "#42",
          userId: session.id,
          reason: "send_failed",
          errorNames: ["Error"],
          codes: ["EENVELOPE"],
          responseCodes: [550],
        },
      );
    });

    it("reports an error returned in the result as not sent", async () => {
      quietLog();
      config.send.mockResolvedValue([new Error("refused")]);

      await expect(submit()).resolves.toMatchObject({ emailSent: false });
    });

    it("stops waiting for a slow mail server after 5 seconds", async () => {
      const logError = quietLog();
      // Not vi.waitFor, which moves a faked clock while it waits.
      const sending = new Promise<void>((called) => {
        config.send.mockImplementation(() => {
          called();
          return new Promise(() => undefined);
        });
      });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        let answer: unknown;
        const pending = submit().then((result) => (answer = result));
        await sending;

        await vi.advanceTimersByTimeAsync(4_999);
        expect(answer).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        await pending;

        expect(answer).toMatchObject({ reference: "#42", emailSent: false });
        expect(logError).toHaveBeenCalledExactlyOnceWith(
          "api.feedback.confirmation_failed",
          expect.objectContaining({ reason: "timeout" }),
        );
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("in Staging", () => {
    const sink = "dev.staging-email-sink+7@f3nation.com";
    const refusal = {
      code: "BAD_REQUEST",
      message:
        "Staging accepts only email addresses like dev.staging-email-sink+<number>@f3nation.com, where <number> is a whole number above 0",
    };

    beforeEach(() => {
      config.channel = "staging";
    });

    const signInAs = (email: string | undefined) =>
      mockAuthWithSession({ ...signedIn(), email });

    it.each([sink, "dev.staging-email-sink+1042@f3nation.com"])(
      "takes feedback from %s and emails it",
      async (address) => {
        await signInAs(address);

        await expect(submit()).resolves.toMatchObject({ emailSent: true });
        expect(config.send).toHaveBeenCalledExactlyOnceWith(
          Templates.feedbackConfirmation,
          expect.objectContaining({ to: address }),
        );
      },
    );

    it.each([
      undefined,
      "slaw@f3nation.com",
      "dev.staging-email-sink@f3nation.com",
      "dev.staging-email-sink+0@f3nation.com",
      "dev.staging-email-sink+fng-1a2b@f3nation.com",
      "dev.staging-email-sink+7@example.test",
      "dev.staging-email-sink+7@f3nation.com.example.test",
      "x.dev.staging-email-sink+7@f3nation.com",
      "devxstaging-email-sink+7@f3nation.com",
    ])(
      "refuses a signed-in person whose address is %s, creating nothing",
      async (email) => {
        await signInAs(email);

        await expect(submit()).rejects.toMatchObject(refusal);
        expect(config.submit).not.toHaveBeenCalled();
        expect(config.send).not.toHaveBeenCalled();
      },
    );

    it("holds an API key's contact email to the same form", async () => {
      await mockAuthWithSession(apiKey().session);

      await expect(
        submit({ contactEmail: "web@example.test" }),
      ).rejects.toMatchObject(refusal);
      expect(config.submit).not.toHaveBeenCalled();

      await expect(submit({ contactEmail: sink })).resolves.toMatchObject({
        emailSent: true,
      });
    });

    it("doesn't count refused attempts toward the limit", async () => {
      const session = signedIn();
      await mockAuthWithSession(session);
      for (let i = 0; i < 10; i++) {
        await expect(submit()).rejects.toMatchObject(refusal);
      }

      await mockAuthWithSession({ ...session, email: sink });
      await expect(submit()).resolves.toMatchObject({ reference: "#42" });
    });
  });
});
