import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createQueryClient } from "~/orpc/query-client";
import AccountMergesPage from "./page";

const mocks = vi.hoisted(() => ({
  auth: { isNationAdmin: true, status: "authenticated" },
  list: vi.fn(),
  retired: vi.fn(),
  override: vi.fn(),
  clear: vi.fn(),
  lift: vi.fn(),
  invalidate: vi.fn(),
}));

vi.mock("../admin-layout", () => ({
  default: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("~/utils/hooks/use-auth", () => ({ useAuth: () => mocks.auth }));
vi.mock("@acme/ui/toast", () => ({ toast: { success: vi.fn() } }));
vi.mock("~/orpc/react", async () => {
  const { useQuery, useMutation } = await import("@tanstack/react-query");
  const query = (name: string, queryFn: (input: unknown) => unknown) => ({
    queryOptions: ({ input, ...options }: { input: unknown }) => ({
      ...options,
      queryKey: [name, input],
      queryFn: () => queryFn(input),
    }),
  });
  const mutation = (mutationFn: (input: unknown) => Promise<unknown>) => ({
    mutationOptions: (options: object) => ({
      ...options,
      mutationFn: (input: unknown) => mutationFn(input),
    }),
  });
  return {
    useQuery,
    useMutation,
    invalidateQueries: mocks.invalidate,
    orpc: {
      accountMerge: {
        adminList: query("list", mocks.list),
        adminRetiredEmails: query("retired", mocks.retired),
        adminOverrideEmail: mutation(mocks.override),
        adminClearDecline: mutation(mocks.clear),
        adminLiftRetiredEmail: mutation(mocks.lift),
      },
    },
  };
});

const action = { by: "Dredd", reason: "Same man", at: "2026-01-02T03:04:05Z" };
const email = (values: object = {}) => ({
  id: 7,
  email: "old@example.test",
  status: "awaiting_code",
  accountExists: true,
  codesSent: 2,
  holdUntil: null,
  declinedAt: null,
  override: null,
  declineCleared: null,
  ...values,
});
const answer = (emails: object[], status = "open", totalCount = 1) => ({
  totalCount,
  requests: [
    {
      id: 3,
      status,
      keptEmail: "kept@example.test",
      keptF3Name: "Tackle",
      created: "2026-01-01T00:00:00Z",
      expiresAt: "2026-01-08T00:00:00Z",
      emails,
    },
  ],
});

let queryClient: ReturnType<typeof createQueryClient>;
const open = () =>
  render(
    <QueryClientProvider client={queryClient}>
      <AccountMergesPage />
    </QueryClientProvider>,
  );
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const pick = (name: string) =>
  fireEvent.mouseDown(screen.getByRole("tab", { name }));
const giveReason = (reason: string) =>
  fireEvent.change(screen.getByLabelText("Reason"), {
    target: { value: reason },
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth = { isNationAdmin: true, status: "authenticated" };
  mocks.list.mockResolvedValue(answer([email()]));
  mocks.retired.mockResolvedValue({ totalCount: 0, retiredEmails: [] });
  mocks.override.mockResolvedValue({});
  mocks.clear.mockResolvedValue({});
  mocks.lift.mockResolvedValue({});
  queryClient = createQueryClient();
  const { queries } = queryClient.getDefaultOptions();
  queryClient.setDefaultOptions({ queries: { ...queries, retry: false } });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("who sees the page", () => {
  it.each([
    ["a region admin", { isNationAdmin: false, status: "authenticated" }],
    ["a visitor", { isNationAdmin: false, status: "unauthenticated" }],
  ])("asks for nothing for %s", (_who, auth) => {
    mocks.auth = auth;
    open();
    expect(screen.getByText(/Only F3 Nation admins can manage/)).toBeTruthy();
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it("waits for the session", () => {
    mocks.auth = { isNationAdmin: true, status: "loading" };
    open();
    expect(screen.getByRole("status").textContent).toBe("Loading session");
    expect(mocks.list).not.toHaveBeenCalled();
  });
});

describe("merge requests", () => {
  it("overrides an email with a reason", async () => {
    open();
    expect(await screen.findByText("Waiting for its code")).toBeTruthy();
    click("Override old@example.test");
    const confirm = screen.getByRole<HTMLButtonElement>("button", {
      name: "Start the 72-hour hold",
    });
    expect(confirm.disabled).toBe(true);
    giveReason("   ");
    expect(confirm.disabled).toBe(true);
    giveReason(" He lost it ");
    fireEvent.click(confirm);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mocks.override.mock.calls).toEqual([
      [{ emailId: 7, reason: "He lost it" }],
    ]);
    expect(mocks.invalidate).toHaveBeenCalledWith("accountMerge");
  });

  it("gives the focus back to the button that opened the dialog", async () => {
    open();
    await screen.findByText("Waiting for its code");
    const opener = screen.getByRole("button", {
      name: "Override old@example.test",
    });
    opener.focus();
    fireEvent.click(opener);
    expect(document.activeElement).not.toBe(opener);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("keeps the dialog and the reason when the API refuses", async () => {
    mocks.override.mockRejectedValue(new Error("Already proven."));
    open();
    await screen.findByText("Waiting for its code");
    click("Override old@example.test");
    giveReason("He lost it");
    click("Start the 72-hour hold");

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Already proven.",
    );
    expect(screen.getByLabelText<HTMLTextAreaElement>("Reason").value).toBe(
      "He lost it",
    );
    expect(mocks.invalidate).not.toHaveBeenCalled();
    click("Cancel");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([
    ["verified", {}, "Proven"],
    [
      "override_hold",
      { holdUntil: "2999-01-01T00:00:00Z", override: action },
      "On hold after an override",
    ],
    [
      "override_hold",
      { holdUntil: "2020-01-01T00:00:00Z", override: action },
      "Overridden, hold over",
    ],
    ["awaiting_code", { accountExists: false }, "Waiting for its code"],
  ])("offers no override for %s %o", async (status, values, label) => {
    mocks.list.mockResolvedValue(answer([email({ status, ...values })]));
    open();
    expect(await screen.findByText(label)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Override/ })).toBeNull();
    if ("override" in values)
      expect(screen.getByText(/Overridden by Dredd/).textContent).toContain(
        "Same man",
      );
  });

  it("clears a decline once", async () => {
    const declined = {
      status: "declined",
      declinedAt: "2026-01-02T00:00:00Z",
    };
    mocks.list.mockResolvedValue(
      answer(
        [
          email(declined),
          email({
            ...declined,
            id: 8,
            email: "cleared@example.test",
            declineCleared: { ...action, by: null },
          }),
        ],
        "declined",
      ),
    );
    open();
    pick("Declined");
    await screen.findByText(/Decline cleared by a deleted user/);
    expect(mocks.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "declined" }),
    );
    expect(screen.queryByRole("button", { name: /^Override/ })).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Clear/ })).toHaveLength(1);
    click("Clear decline of old@example.test");
    giveReason("Wrong link");
    click("Clear decline");
    await waitFor(() =>
      expect(mocks.clear.mock.calls).toEqual([
        [{ emailId: 7, reason: "Wrong link" }],
      ]),
    );
  });

  it("searches, pages, and goes back to the first page on a new search", async () => {
    mocks.list.mockResolvedValue(answer([email()], "open", 21));
    open();
    expect(await screen.findByText("Page 1 of 2")).toBeTruthy();
    click("Next");
    expect(await screen.findByText("Page 2 of 2")).toBeTruthy();
    expect(mocks.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ pageIndex: 1, search: "" }),
    );
    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: " old@ " },
    });
    click("Search");
    await waitFor(() =>
      expect(mocks.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ pageIndex: 0, search: "old@" }),
      ),
    );
  });

  it("says when nothing matches and lets a failed load be retried", async () => {
    mocks.list.mockRejectedValueOnce(new Error("down"));
    open();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "couldn't be loaded",
    );
    mocks.list.mockResolvedValue({ totalCount: 0, requests: [] });
    click("Try again");
    expect(await screen.findByText("No open merge requests.")).toBeTruthy();
  });
});

it("lets a failed load of merged-away emails be retried", async () => {
  mocks.retired.mockRejectedValueOnce(new Error("down"));
  open();
  pick("Merged-away emails");
  await screen.findByRole("alert");
  click("Try again");
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(mocks.retired).toHaveBeenCalledTimes(2);
});

it("allows a merged-away email again", async () => {
  const retired = {
    email: "gone@example.test",
    mergedIntoEmail: "kept@example.test",
    retiredAt: "2026-01-01T00:00:00Z",
    lifted: null,
  };
  mocks.retired.mockResolvedValue({
    totalCount: 2,
    retiredEmails: [
      retired,
      {
        ...retired,
        email: "lifted@example.test",
        mergedIntoEmail: null,
        lifted: action,
      },
    ],
  });
  open();
  pick("Merged-away emails");
  await screen.findByText(/Allowed again by Dredd/);
  expect(screen.getByText(/Merged into a deleted account/)).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Allow lifted@example.test again" }),
  ).toBeNull();
  click("Allow gone@example.test again");
  giveReason("Merged by mistake");
  click("Allow again");
  await waitFor(() =>
    expect(mocks.lift.mock.calls).toEqual([
      [{ email: "gone@example.test", reason: "Merged by mistake" }],
    ]),
  );
});
