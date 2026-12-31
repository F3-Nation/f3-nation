import { ORPCError } from "@orpc/client";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AccountMergePage from "@/app/account-merge/page";
import { logWarn } from "@/lib/logging";
import { mergeRequest } from "../fixtures/merge-request";

const { getMyMergeRequest, requireAuth } = vi.hoisted(() => ({
  getMyMergeRequest: vi.fn(),
  requireAuth: vi.fn(),
}));
vi.mock("@/lib/api/client", () => ({ getMyMergeRequest }));
vi.mock("@/lib/auth/server", () => ({ requireAuth }));
vi.mock("@/lib/logging", () => ({ logError: vi.fn(), logWarn: vi.fn() }));

beforeEach(() => {
  vi.resetAllMocks();
  requireAuth.mockResolvedValue({ userId: 42, email: "new@example.test" });
});
afterEach(cleanup);

describe("AccountMergePage", () => {
  it("shows the signed-in user's open request", async () => {
    getMyMergeRequest.mockResolvedValue(mergeRequest());
    render(await AccountMergePage());
    expect(screen.getByText("old@example.test")).toBeVisible();
    expect(screen.getByText("new@example.test")).toBeVisible();
  });

  it("loads nothing for a visitor without a session", async () => {
    requireAuth.mockRejectedValue(new Error("NEXT_REDIRECT"));
    await expect(AccountMergePage()).rejects.toThrow("NEXT_REDIRECT");
    expect(getMyMergeRequest).not.toHaveBeenCalled();
  });

  it("shows the outage screen when the API can't be reached", async () => {
    const err = new TypeError("fetch failed");
    getMyMergeRequest.mockRejectedValue(err);
    render(await AccountMergePage());
    expect(
      screen.getByRole("heading", { name: /temporarily unavailable/ }),
    ).toBeVisible();
    expect(logWarn).toHaveBeenCalledWith("me.account_merge.api_unavailable", {
      sessionUserId: 42,
      err,
    });
  });

  it("leaves other failures to the error page", async () => {
    getMyMergeRequest.mockRejectedValue(new ORPCError("FORBIDDEN"));
    await expect(AccountMergePage()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});
