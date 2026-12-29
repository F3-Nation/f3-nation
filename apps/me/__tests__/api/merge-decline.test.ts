import { ORPCError } from "@orpc/client";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { logError } from "@/lib/logging";
import { POST as decline } from "@/app/api/account-merge/decline/route";
import { POST as view } from "@/app/api/account-merge/decline/view/route";

const api = vi.hoisted(() => ({ getDecline: vi.fn(), decline: vi.fn() }));
vi.mock("@orpc/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createORPCClient: () => ({ accountMerge: api }),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/logging", () => ({ logError: vi.fn(), logWarn: vi.fn() }));

const request = (body: string) =>
  new NextRequest("http://localhost:3003/api/account-merge/decline", {
    method: "POST",
    body,
  });

describe.each([
  ["view", view, api.getDecline],
  ["decline", decline, api.decline],
])("%s", (_name, POST, call) => {
  beforeEach(() => vi.resetAllMocks());

  it("passes the token to the API and returns its answer", async () => {
    call.mockResolvedValue({ status: "open" });
    const response = await POST(request('{"token":"abc"}'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "open" });
    expect(call.mock.calls).toEqual([[{ token: "abc" }]]);
  });

  it.each(["not json", "{}", '{"token":""}'])(
    "treats %s as an unknown link",
    async (body) => {
      expect((await POST(request(body))).status).toBe(404);
      expect(call).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["NOT_FOUND", 404, 0],
    ["CONFLICT", 409, 0],
    ["TOO_MANY_REQUESTS", 429, 0],
    ["INTERNAL_SERVER_ERROR", 503, 1],
  ])("turns %s into %i", async (code, status, logged) => {
    call.mockRejectedValue(new ORPCError(code));
    expect((await POST(request('{"token":"abc"}'))).status).toBe(status);
    expect(logError).toHaveBeenCalledTimes(logged);
  });
});
