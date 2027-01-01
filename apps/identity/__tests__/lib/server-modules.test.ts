import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  logError,
  logWarn,
  logInfo,
  logDebug,
  sendMail,
  createTransport,
  getJwks,
  execute,
} = vi.hoisted(() => ({
  logError: vi.fn(),
  logWarn: vi.fn(),
  logInfo: vi.fn(),
  logDebug: vi.fn(),
  sendMail: vi.fn(),
  createTransport: vi.fn(),
  getJwks: vi.fn(),
  execute: vi.fn(),
}));

vi.mock("@acme/logger", () => ({
  createLogger: () => ({
    logTrace: vi.fn(),
    logDebug,
    logInfo,
    logWarn,
    logError,
    logFatal: vi.fn(),
    logger: {},
  }),
}));
vi.mock("nodemailer", () => ({ createTransport }));
vi.mock("~/env", () => ({
  env: {
    EMAIL_SERVER: "smtp://localhost:1025",
    EMAIL_FROM: "noreply@example.com",
  },
}));
vi.mock("~/lib/auth", () => ({ auth: { api: { getJwks } } }));
vi.mock("~/lib/db", () => ({ db: { execute } }));

const { betterAuthLogger } = await import("~/lib/logging");
const { sendSignInCode } = await import("~/lib/sign-in-email");
const { GET } = await import("~/app/api/health/route");

beforeEach(() => {
  vi.clearAllMocks();
  createTransport.mockReturnValue({ sendMail });
});

describe("Better Auth logger bridge", () => {
  it("passes only the message and an Error, never other arguments", () => {
    const err = new Error("boom");
    betterAuthLogger.log!("error", "failed", { email: "x@example.com" }, err);
    expect(logError).toHaveBeenCalledWith(
      "auth.better_auth.error",
      { message: "failed" },
      err,
    );
    betterAuthLogger.log!("error", "no error object", "token-abc");
    expect(logError).toHaveBeenLastCalledWith(
      "auth.better_auth.error",
      { message: "no error object" },
      undefined,
    );
  });

  it("maps warn, info and debug", () => {
    const err = new Error("slow");
    betterAuthLogger.log!("warn", "w", err);
    expect(logWarn).toHaveBeenCalledWith("auth.better_auth.warn", {
      message: "w",
      err,
    });
    betterAuthLogger.log!("warn", "w2", "secret");
    expect(logWarn).toHaveBeenLastCalledWith("auth.better_auth.warn", {
      message: "w2",
    });
    betterAuthLogger.log!("info", "i", "secret");
    expect(logInfo).toHaveBeenCalledWith("auth.better_auth.info", {
      message: "i",
    });
    betterAuthLogger.log!("debug", "d", "secret");
    expect(logDebug).toHaveBeenCalledWith("auth.better_auth.debug", {
      message: "d",
    });
  });
});

describe("sign-in email", () => {
  it("sends the code with a 5-minute expiry and no tracking", async () => {
    await sendSignInCode("pax@example.com", "123456");
    await sendSignInCode("pax@example.com", "654321");
    expect(createTransport).toHaveBeenCalledExactlyOnceWith(
      "smtp://localhost:1025",
    );
    const mail = sendMail.mock.calls[0]![0] as Record<string, unknown>;
    expect(mail).toMatchObject({
      from: "noreply@example.com",
      to: "pax@example.com",
      subject: "Your F3 sign-in code",
    });
    expect(mail.text).toContain("Your F3 sign-in code is 123456.");
    expect(mail.text).toContain("It expires in 5 minutes.");
    expect(mail.text).toContain("you can ignore this email");
    expect(mail.html).toContain("123456");
    expect(mail.headers).toHaveProperty("X-SMTPAPI");
  });
});

describe("health route", () => {
  it("is healthy when the database answers and keys exist", async () => {
    execute.mockResolvedValue([]);
    getJwks.mockResolvedValue({ keys: [{ kid: "k" }] });
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      status: "ok",
      checks: { database: { status: "ok" }, jwks: { status: "ok" } },
    });
  });

  it.each([
    ["the database fails", new Error("down"), { keys: [{}] }, "database"],
    ["there are no keys", null, { keys: [] }, "jwks"],
  ])("is degraded when %s", async (_, dbError, jwks, failed) => {
    if (dbError) execute.mockRejectedValue(dbError);
    else execute.mockResolvedValue([]);
    getJwks.mockResolvedValue(jwks);
    const res = await GET();
    expect(res.status).toBe(503);
    const body = (await res.json()) as {
      status: string;
      checks: Record<string, { status: string }>;
    };
    expect(body.status).toBe("degraded");
    expect(body.checks[failed]!.status).toBe("error");
  });

  it("reports a non-Error failure generically", async () => {
    execute.mockRejectedValue("nope");
    getJwks.mockRejectedValue("nope");
    const body = (await (await GET()).json()) as {
      checks: Record<string, { error: string }>;
    };
    expect(body.checks.database!.error).toBe("Unknown error");
    expect(body.checks.jwks!.error).toBe("Unknown error");
  });
});
