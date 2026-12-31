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

const request = (body: string, visitor?: string) =>
  new NextRequest("http://localhost:3003/api/account-merge/decline", {
    method: "POST",
    body,
    headers: visitor ? { "x-forwarded-for": visitor } : {},
  });

describe.each([
  ["view", view, api.getDecline],
  ["decline", decline, api.decline],
])("%s", (name, POST, call) => {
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

  it("limits each visitor on their own, by the address Cloud Run saw", async () => {
    call.mockResolvedValue({ status: "open" });
    // The caller controls everything left of the last entry.
    const ask = (n: number, address: string) =>
      POST(request('{"token":"abc"}', `9.9.9.${n}, ${address}`));
    const busy = `10.0.0.${name.length}`;
    for (let n = 0; n < 20; n++) expect((await ask(n, busy)).status).toBe(200);

    expect((await ask(20, busy)).status).toBe(429);
    expect(call).toHaveBeenCalledTimes(20);
    expect((await ask(21, `10.0.1.${name.length}`)).status).toBe(200);
  });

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
