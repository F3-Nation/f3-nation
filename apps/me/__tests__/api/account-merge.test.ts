import { ORPCError } from "@orpc/client";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { logError } from "@/lib/logging";
import { POST } from "@/app/api/account-merge/route";

const { api, getSessionUser } = vi.hoisted(() => ({
  api: {
    get: vi.fn(),
    create: vi.fn(),
    sendCode: vi.fn(),
    verifyCode: vi.fn(),
    refreshSlack: vi.fn(),
    cancel: vi.fn(),
    merge: vi.fn(),
  },
  getSessionUser: vi.fn(),
}));
vi.mock("@orpc/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createORPCClient: () => ({ accountMerge: api }),
}));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: () => ({ value: "token" }) }),
}));
vi.mock("@/lib/auth/server", () => ({ getSessionUser }));
vi.mock("@/lib/logging", () => ({ logError: vi.fn(), logWarn: vi.fn() }));

const post = (body: unknown, contentType = "application/json") =>
  POST(
    new NextRequest("http://localhost:3003/api/account-merge", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { "content-type": contentType },
    }),
  );
const merge = { action: "merge", requestId: 7 };

beforeEach(() => {
  vi.resetAllMocks();
  getSessionUser.mockResolvedValue({ userId: 42 });
});

describe("POST /api/account-merge", () => {
  it.each([
    ["read", api.get, {}],
    ["create", api.create, { oldEmails: ["old@example.test"] }],
    ["sendCode", api.sendCode, { requestId: 7, email: "old@example.test" }],
    [
      "verifyCode",
      api.verifyCode,
      { requestId: 7, email: "old@example.test", code: "123456" },
    ],
    ["refreshSlack", api.refreshSlack, { requestId: 7 }],
    ["cancel", api.cancel, { requestId: 7 }],
    ["merge", api.merge, { requestId: 7 }],
  ])("runs %s and returns the API's answer", async (action, call, input) => {
    call.mockResolvedValue({ request: { id: 7 } });
    const response = await post({ action, ...input });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ request: { id: 7 } });
    expect(call).toHaveBeenCalledTimes(1);
    expect(call.mock.calls[0]?.[0] ?? {}).toMatchObject(input);
  });

  // A browser sends these types across sites without asking this app first.
  it.each(["text/plain", "application/x-www-form-urlencoded"])(
    "refuses JSON sent as %s",
    async (type) => {
      expect((await post(merge, type)).status).toBe(415);
      expect(api.merge).not.toHaveBeenCalled();
    },
  );

  it("refuses a visitor without a session", async () => {
    getSessionUser.mockResolvedValue(null);
    const response = await post(merge);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(api.merge).not.toHaveBeenCalled();
  });

  it.each(["not json", { action: "delete" }, { action: "merge" }])(
    "refuses %j",
    async (body) => {
      expect((await post(body)).status).toBe(400);
      expect(api.merge).not.toHaveBeenCalled();
    },
  );

  it("passes on a refusal's message and the emails it names", async () => {
    api.merge.mockRejectedValue(
      new ORPCError("PRECONDITION_FAILED", {
        message: "Prove these first.",
        data: { reason: "emails_not_proven", emails: ["old@example.test"] },
      }),
    );
    const response = await post(merge);
    expect(response.status).toBe(412);
    expect(await response.json()).toEqual({
      error: "refused",
      message: "Prove these first.",
      emails: ["old@example.test"],
    });
    expect(logError).not.toHaveBeenCalled();
  });

  it.each([
    ["UNAUTHORIZED", 401, "unauthorized"],
    ["BAD_REQUEST", 400, "invalid"],
    ["NOT_FOUND", 404, "refused"],
    ["TOO_MANY_REQUESTS", 429, "refused"],
  ])("turns %s without a reason into %i", async (code, status, error) => {
    api.merge.mockRejectedValue(
      new ORPCError(code, { message: "internal words" }),
    );
    const response = await post(merge);
    expect(response.status).toBe(status);
    const body = (await response.json()) as object;
    expect(body).toMatchObject({ error });
    expect(JSON.stringify(body)).not.toContain("internal words");
  });

  it.each([
    new ORPCError("INTERNAL_SERVER_ERROR", { data: { reason: "x" } }),
    new TypeError("fetch failed"),
  ])("logs %s and says only that it failed", async (failure) => {
    api.merge.mockRejectedValue(failure);
    const response = await post(merge);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "unavailable" });
    expect(logError).toHaveBeenCalledWith(
      "me.account_merge.action_failed",
      { sessionUserId: 42, action: "merge" },
      failure,
    );
  });
});
