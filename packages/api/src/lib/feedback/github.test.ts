import { generateKeyPairSync } from "node:crypto";
import { decodeProtectedHeader, jwtVerify } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockEnv, logError } = vi.hoisted(() => ({
  mockEnv: {
    NEXT_PUBLIC_CHANNEL: "staging",
    NEXT_PUBLIC_ADMIN_URL: "https://admin.example.test",
  },
  logError: vi.fn(),
}));
vi.mock("@acme/env", () => ({ env: mockEnv }));
vi.mock("../../logger", () => ({ logError, logWarn: vi.fn() }));

import type { Feedback } from "./destination";
import { GitHubDestination } from "./github";

// GitHub issues App keys in PKCS#1 form.
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const pem = privateKey.export({ type: "pkcs1", format: "pem" }).toString();

const destination = () =>
  new GitHubDestination({
    repository: "F3-Nation/feedback-test",
    appId: "123",
    installationId: "456",
    privateKey: pem,
  });

const feedback: Feedback = {
  type: "bug",
  message: "The pin is in the wrong place.",
  app: "map",
  page: "/map",
  appVersion: "1.2.3",
  browser: "Firefox/140.0",
  screen: "390x844",
  submitter: {
    kind: "user",
    userId: 41,
    name: "Slaw Dog",
    email: "slaw@example.test",
  },
};

const TOKEN_URL = "https://api.github.com/app/installations/456/access_tokens";
const ISSUES_URL =
  "https://api.github.com/repos/F3-Nation/feedback-test/issues";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status });
const tokenResponse = () => json(201, { token: "ghs_test" });
const issueResponse = () =>
  json(201, {
    number: 77,
    html_url: "https://github.com/F3-Nation/feedback-test/issues/77",
  });

const fetchMock = vi.fn<typeof fetch>();

const sentBody = (call: number) =>
  JSON.parse(fetchMock.mock.calls[call]?.[1]?.body as string) as Record<
    string,
    unknown
  >;

/** Submits the feedback and returns the issue GitHub was asked to create. */
const createdIssue = async (extra: Partial<Feedback> = {}) => {
  await destination().submit({ ...feedback, ...extra });
  return sentBody(1) as { title: string; body: string; labels: string[] };
};

describe("GitHubDestination", () => {
  beforeEach(() => {
    logError.mockReset();
    fetchMock.mockReset();
    fetchMock.mockImplementation((url) =>
      Promise.resolve(url === TOKEN_URL ? tokenResponse() : issueResponse()),
    );
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("creates an issue and returns its number and link", async () => {
    await expect(destination().submit(feedback)).resolves.toEqual({
      reference: "#77",
      url: "https://github.com/F3-Nation/feedback-test/issues/77",
    });

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      TOKEN_URL,
      ISSUES_URL,
    ]);
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      method: "POST",
      headers: { authorization: "Bearer ghs_test" },
    });
    expect(sentBody(1)).toEqual({
      title: "Feedback (Bug): The pin is in the wrong place.",
      labels: ["feedback", "app: map"],
      body: [
        "**From:** [F3 user 41](https://admin.example.test/users/41)",
        "",
        "```text",
        "The pin is in the wrong place.",
        "```",
        "",
        "```text",
        "Type: Bug",
        "App: map 1.2.3",
        "Page: /map",
        "Browser: Firefox/140.0",
        "Screen: 390x844",
        "```",
      ].join("\n"),
    });
  });

  it("signs in as the App, for this repository's issues only", async () => {
    await destination().submit(feedback);

    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<
      string,
      string
    >;
    const jwt = headers.authorization?.replace("Bearer ", "") ?? "";
    expect(decodeProtectedHeader(jwt)).toEqual({ alg: "RS256" });
    const { payload } = await jwtVerify(jwt, publicKey, { issuer: "123" });
    // GitHub refuses a token that lasts more than 10 minutes.
    expect(payload.exp! - payload.iat!).toBeLessThanOrEqual(600);
    // Backdated, in case GitHub's clock is behind.
    expect(payload.iat!).toBeLessThanOrEqual(
      Math.floor(Date.now() / 1000) - 60,
    );
    expect(sentBody(0)).toEqual({
      repositories: ["feedback-test"],
      permissions: { issues: "write" },
    });
  });

  it("never sends GitHub a person's name or email", async () => {
    await destination().submit(feedback);

    const sent = JSON.stringify(fetchMock.mock.calls);
    expect(sent).toContain("F3 user 41");
    expect(sent).not.toContain("Slaw Dog");
    expect(sent).not.toContain("slaw@example.test");
  });

  it("shows a plain id when Admin's address isn't known", async () => {
    const saved = { ...mockEnv };
    mockEnv.NEXT_PUBLIC_CHANNEL = "branch";
    mockEnv.NEXT_PUBLIC_ADMIN_URL = "";
    try {
      expect((await createdIssue()).body).toContain("**From:** F3 user 41\n");
    } finally {
      Object.assign(mockEnv, saved);
    }
  });

  it("shows an API key's id, and never its contact email", async () => {
    const issue = await createdIssue({
      submitter: { kind: "apiKey", apiKeyId: 9, email: "web@example.test" },
    });

    expect(issue.body).toContain("**From:** API key 9\n");
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain(
      "web@example.test",
    );
  });

  it.each([
    ["map", ["feedback", "app: map"]],
    ["admin", ["feedback", "app: admin"]],
    ["me", ["feedback", "app: me"]],
    ["f3-milwaukee", ["feedback"]],
    ["constructor", ["feedback"]],
  ])("labels feedback from %s", async (app, labels) => {
    expect((await createdIssue({ app })).labels).toEqual(labels);
  });

  it.each([
    [
      "email me at a.b+c@mail.example.test please",
      "email me at [email removed] please",
    ],
    ["call 704-555-0123", "call [phone removed]"],
    ["call (704) 555-0123.", "call [phone removed]."],
    ["call +1 704.555.0123", "call [phone removed]"],
    ["call 7045550123", "call [phone removed]"],
    ["call +44 20 7946 0958 now", "call [phone removed] now"],
    ["mail josé@example.test", "mail [email removed]"],
    ["mail pat.o'brien@example.test", "mail [email removed]"],
    ["call (704) 555 - 0123", "call [phone removed]"],
    ["call 704–555–0123", "call [phone removed]"],
    ["call +44‑20‑7946‑0958", "call [phone removed]"],
    ["call +49–30–12345678", "call [phone removed]"],
    [
      "starts 0530 on 2026-12-30, id 1234567",
      "starts 0530 on 2026-12-30, id 1234567",
    ],
    ["near 35.2271, -80.8431", "near 35.2271, -80.8431"],
    ["near 37.7749295, -122.4194155", "near 37.7749295, -122.4194155"],
    ["at (139.6917064, 35.6894875)", "at (139.6917064, 35.6894875)"],
  ])("cleans %j", async (message, cleaned) => {
    const { title, body } = await createdIssue({ message });

    expect(body).toContain(`\`\`\`text\n${cleaned}\n\`\`\``);
    expect(title).toBe(`Feedback (Bug): ${cleaned}`);
  });

  it.each([
    ["+1 555-123-4567\n555-987-6543", "[phone removed]\n[phone removed]"],
    ["+44 20 7946 0958\n555-987-6543", "[phone removed]\n[phone removed]"],
    [
      "+1 555-123-4567\n2 people saw 3 errors",
      "[phone removed]\n2 people saw 3 errors",
    ],
    [
      "+44 20 7946 0958\n2 people saw 3 errors",
      "[phone removed]\n2 people saw 3 errors",
    ],
    ["+1 555-123-4567 555-987-6543", "[phone removed] [phone removed]"],
    ["+1 555-123-4567 2 people", "[phone removed] 2 people"],
    ["100\n200\n3000", "100\n200\n3000"],
    ["+44 7700 900 123\n4567 people", "[phone removed]\n4567 people"],
  ])("stops at the end of the number in %j", async (message, cleaned) => {
    const { body } = await createdIssue({ message });

    expect(body).toContain(`\`\`\`text\n${cleaned}\n\`\`\``);
  });

  it("removes contact details from the page and browser too", async () => {
    const { body } = await createdIssue({
      page: "/users/slaw%40example.test",
      browser: "Bot (ops@example.test)",
    });

    expect(body).toContain("Page: /users/[email removed]\n");
    expect(body).toContain("Browser: Bot ([email removed])\n");
  });

  it("keeps the message inside its block, whatever backticks it holds", async () => {
    const { body } = await createdIssue({
      message: "a\n```\n@someone closes #12\n`````\nb",
    });

    expect(body).toContain(
      "``````text\na\n```\n@someone closes #12\n`````\nb\n``````",
    );
  });

  it("wraps long lines between words and keeps the person's line breaks", async () => {
    const { body } = await createdIssue({
      message: `${"word ".repeat(30).trim()}\r\n\r\nend`,
    });

    expect(body).toContain(
      `\`\`\`text\n${"word ".repeat(20).trim()}\n${"word ".repeat(10).trim()}\n\nend\n\`\`\``,
    );
  });

  it("keeps indentation, and words too long to wrap", async () => {
    const long = "x".repeat(150);
    const { body } = await createdIssue({ message: `a\n  b  c\n${long} d` });

    expect(body).toContain(`\`\`\`text\na\n  b  c\n${long}\nd\n\`\`\``);
  });

  it("uses a shortened first line as the title", async () => {
    const { title } = await createdIssue({
      type: "idea",
      message: `${"x".repeat(200)}\nsecond line`,
    });

    expect(title).toBe(`Feedback (Idea): ${"x".repeat(79)}…`);
  });

  it("removes contact details before it shortens the title", async () => {
    const { title } = await createdIssue({
      message: `${"x".repeat(68)} slaw@example.test`,
    });

    expect(title).not.toContain("slaw");
  });

  it("never cuts an emoji in half", async () => {
    const { title } = await createdIssue({ message: "😀".repeat(100) });

    expect(title).toBe(`Feedback (Bug): ${"😀".repeat(79)}…`);
  });

  it("keeps an app version that looks like a phone number", async () => {
    const { body } = await createdIssue({ appVersion: "1.4.0+20261230" });

    expect(body).toContain("App: map 1.4.0+20261230\n");
  });

  it("leaves out technical details that weren't sent", async () => {
    const { body } = await createdIssue({
      page: undefined,
      appVersion: undefined,
      browser: undefined,
      screen: undefined,
    });

    expect(body).toContain("```text\nType: Bug\nApp: map\n```");
  });

  describe("when GitHub fails", () => {
    const failWith = (
      token: () => Promise<Response>,
      issue: () => Promise<Response>,
    ) =>
      fetchMock.mockImplementation((url) =>
        url === TOKEN_URL ? token() : issue(),
      );
    const ok = () => Promise.resolve(tokenResponse());

    it.each([
      ["refuses the App", 401, () => Promise.resolve(json(401, {}))],
      ["fails", 500, () => Promise.resolve(json(500, {}))],
      [
        "can't be reached",
        undefined,
        () => Promise.reject(new TypeError("fetch failed")),
      ],
      ["sends no token", 201, () => Promise.resolve(json(201, {}))],
    ])("says nothing was created when sign-in %s", async (_, status, token) => {
      failWith(
        async () => {
          const response = await token();
          response.headers.set("x-github-request-id", "ABCD:1234");
          response.headers.set("x-ratelimit-remaining", "0");
          response.headers.set("retry-after", "60");
          return response;
        },
        () => Promise.resolve(issueResponse()),
      );

      await expect(destination().submit(feedback)).rejects.toMatchObject({
        code: "BAD_GATEWAY",
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(logError).toHaveBeenCalledTimes(1);
      expect(logError.mock.calls[0]?.slice(0, 2)).toEqual([
        "api.feedback.github_failed",
        {
          step: "sign_in",
          status,
          userId: 41,
          // Only a reply that refuses carries these into the log.
          ...(status === 401 || status === 500
            ? {
                githubRequestId: "ABCD:1234",
                rateLimitRemaining: "0",
                retryAfter: "60",
              }
            : {}),
        },
      ]);
    });

    it.each([301, 403, 404, 410, 422, 429])(
      "says nothing was created when GitHub refuses the issue with %i",
      async (status) => {
        failWith(ok, () =>
          Promise.resolve(
            new Response(JSON.stringify({ message: "slaw@example.test" }), {
              status,
              headers: {
                "x-github-request-id": "ABCD:1234",
                "x-ratelimit-remaining": "0",
                "retry-after": "60",
              },
            }),
          ),
        );

        await expect(destination().submit(feedback)).rejects.toMatchObject({
          code: "BAD_GATEWAY",
        });
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(logError).toHaveBeenCalledExactlyOnceWith(
          "api.feedback.github_failed",
          {
            step: "issue",
            status,
            githubRequestId: "ABCD:1234",
            rateLimitRemaining: "0",
            retryAfter: "60",
            userId: 41,
          },
        );
      },
    );

    it("logs which API key's message was lost, and not its contact email", async () => {
      failWith(ok, () => Promise.reject(new TypeError("reset")));

      await expect(
        destination().submit({
          ...feedback,
          submitter: { kind: "apiKey", apiKeyId: 9, email: "web@example.test" },
        }),
      ).rejects.toMatchObject({ code: "GATEWAY_TIMEOUT" });
      expect(logError).toHaveBeenCalledExactlyOnceWith(
        "api.feedback.github_failed",
        { step: "issue", status: undefined, apiKeyId: 9 },
        expect.any(TypeError),
      );
    });

    it.each([
      ["a server error", () => Promise.resolve(json(502, {}))],
      ["a dropped connection", () => Promise.reject(new TypeError("reset"))],
      [
        "a reply it can't read",
        () => Promise.resolve(new Response("<html>", { status: 201 })),
      ],
      ["a reply with no issue", () => Promise.resolve(json(201, {}))],
    ])("can't confirm the issue after %s", async (_, issue) => {
      failWith(ok, issue);

      await expect(destination().submit(feedback)).rejects.toMatchObject({
        code: "GATEWAY_TIMEOUT",
      });
      expect(logError).toHaveBeenCalledTimes(1);
    });

    it("never follows a redirect, which would turn the request into a read", async () => {
      await destination().submit(feedback);

      expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
        redirect: "manual",
      });
    });

    it("shares one time limit between both requests", async () => {
      const timeout = vi.spyOn(AbortSignal, "timeout");
      await destination().submit(feedback);

      expect(timeout).toHaveBeenCalledExactlyOnceWith(8_000);
      const signals = fetchMock.mock.calls.map(([, init]) => init?.signal);
      expect(signals[0]).toBe(timeout.mock.results[0]?.value);
      expect(signals[1]).toBe(signals[0]);
      timeout.mockRestore();
    });
  });

  it("rejects a malformed private key when it is created", () => {
    expect(
      () =>
        new GitHubDestination({
          repository: "F3-Nation/feedback-test",
          appId: "123",
          installationId: "456",
          privateKey: "not a key",
        }),
    ).toThrow();
  });
});
