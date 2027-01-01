import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountMerge } from "@/components/account-merge/account-merge";
import type { MergeRequest } from "@/lib/merge-request";
import {
  mergeEmail,
  mergeRequest,
  mergeSummary,
} from "../fixtures/merge-request";

const fetchMock = vi.fn<typeof fetch>();
const reply = (body: unknown, status = 200) =>
  fetchMock.mockResolvedValueOnce(Response.json(body, { status }));
const sent = () =>
  fetchMock.mock.calls.map(
    ([, init]) => JSON.parse(init?.body as string) as unknown,
  );
const show = (request: MergeRequest | null) =>
  render(<AccountMerge email="new@example.test" initialRequest={request} />);
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => userEvent.click(button(name));
/** Presses the button inside the open confirmation dialog. */
const confirm = async (name: string) =>
  userEvent.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", {
      name,
    }),
  );

const proven = mergeEmail({ status: "verified", slack: [] });
const ready = mergeRequest({ emails: [proven], summary: mergeSummary() });

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("starting", () => {
  it("lists the emails given, without the empty boxes", async () => {
    show(null);
    expect(button("Continue")).toBeDisabled();
    await userEvent.type(
      screen.getByLabelText("Old email"),
      "old@example.test",
    );
    await click("Add another email");
    await click("Add another email");
    await userEvent.type(
      screen.getByLabelText("Old email 3"),
      "third@example.test",
    );
    await click("Remove old email 2");

    reply({ request: mergeRequest() });
    await click("Continue");

    expect(sent()).toEqual([
      {
        action: "create",
        oldEmails: ["old@example.test", "third@example.test"],
      },
    ]);
    expect(await screen.findByText("Not proven yet")).toBeVisible();
  });

  it("takes at most five emails", async () => {
    show(null);
    for (let n = 1; n < 5; n++) await click("Add another email");
    expect(screen.getAllByLabelText(/^Old email/)).toHaveLength(5);
    expect(
      screen.queryByRole("button", { name: "Add another email" }),
    ).toBeNull();
  });

  it.each([
    ["completed", /old accounts are deleted/],
    ["cancelled", /You cancelled your last request/],
    ["declined", /declined your last request/],
    ["expired", /expired after 14 days/],
  ] as const)("says a request was %s and offers a new one", (status, text) => {
    show(mergeRequest({ status }));
    expect(screen.getByRole("status")).toHaveTextContent(text);
    expect(button("Continue")).toBeVisible();
  });
});

describe("proving an email", () => {
  it("sends a code, then takes six digits", async () => {
    show(mergeRequest());
    reply({
      request: mergeRequest({
        emails: [mergeEmail({ codeExpiresAt: "2999-01-01T12:00:00.000Z" })],
      }),
    });
    await click("Send code");

    const input = await screen.findByLabelText("6-digit code");
    await userEvent.type(input, "12345");
    expect(button("Enter code")).toBeDisabled();
    await userEvent.type(input, "6");
    reply({ request: ready });
    await click("Enter code");

    expect(await screen.findByText("Proven")).toBeVisible();
    expect(sent()).toEqual([
      { action: "sendCode", requestId: 7, email: "old@example.test" },
      {
        action: "verifyCode",
        requestId: 7,
        email: "old@example.test",
        code: "123456",
      },
    ]);
  });

  it("shows why it was refused, and the request as it is now", async () => {
    show(mergeRequest());
    reply({ error: "refused", message: "Too many codes." }, 429);
    reply({ request: mergeRequest({ status: "declined" }) });
    await click("Send code");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Too many codes.",
    );
    expect(screen.getByRole("status")).toHaveTextContent(/declined/);
    expect(sent()[1]).toEqual({ action: "read" });
  });

  it.each([
    ["2999-01-01T00:00:00.000Z", "On hold", false],
    ["2000-01-01T00:00:00.000Z", "Proven", true],
  ])("counts an override until %s as %s", (holdUntil, badge, canMerge) => {
    show(
      mergeRequest({
        emails: [mergeEmail({ status: "override_hold", holdUntil })],
        summary: mergeSummary(),
      }),
    );
    expect(screen.getByText(badge)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Send code" })).toBeNull();
    expect((button("Merge accounts") as HTMLButtonElement).disabled).toBe(
      !canMerge,
    );
    expect(
      screen.queryByText(/once the hold on every old email/) === null,
    ).toBe(canMerge);
  });
});

describe("Slack", () => {
  const withSlack = (
    status: "clear" | "holds_email" | "could_not_check" | "check_failed",
  ) =>
    mergeRequest({
      emails: [
        mergeEmail({
          status: "verified",
          slack: [{ workspace: "F3 Test", userName: "Tackle", status }],
        }),
      ],
      summary: mergeSummary(),
    });

  it.each([
    ["holds_email", /still uses old@example\.test/],
    ["check_failed", /didn't answer/],
  ] as const)(
    "stops the merge at %s until Slack is clear",
    async (status, text) => {
      show(withSlack(status));
      expect(screen.getByText(text)).toBeVisible();
      expect(button("Merge accounts")).toBeDisabled();

      reply({ request: withSlack("clear") });
      await click("Check Slack again");

      expect(await screen.findByText(/F3 Test is ready/)).toBeVisible();
      expect(button("Merge accounts")).toBeEnabled();
      expect(sent()).toEqual([{ action: "refreshSlack", requestId: 7 }]);
    },
  );

  it("lets a workspace that can't be read through, and says so", () => {
    show(withSlack("could_not_check"));
    expect(screen.getByText(/we can't read F3 Test/)).toBeVisible();
    expect(button("Merge accounts")).toBeEnabled();
  });
});

describe("merging", () => {
  const item = (label: string, count = 1) => ({ userId: 2, label, count });
  const summary = mergeSummary({
    oldAccounts: [
      {
        userId: 2,
        email: "old@example.test",
        f3Name: null,
        lostProfileFields: ["phone", "my_f3_why"],
      },
    ],
    attendance: {
      kept: { attended: 0, planned: 0, q: 0, coQ: 0 },
      moving: { attended: 12, planned: 1, q: 3, coQ: 0 },
      deleted: { attended: 2, planned: 0, q: 0, coQ: 0 },
      upgraded: 0,
    },
    roles: { kept: [], moving: [item("Editor, F3 Test")], deleted: [] },
    achievements: { kept: [], moving: [], deleted: [item("GTE 50", 2)] },
  });
  const full = mergeRequest({ emails: [proven], summary });

  it("shows what moves, what is a duplicate and which fields are lost", () => {
    show(full);
    for (const text of [
      "12 workouts",
      "1 workout you signed up for",
      "Of those, 3 as Q",
      /Where both accounts have something filled in/,
      "Roles: Editor, F3 Test",
      /^2 duplicate attendance records/,
      "Achievements: GTE 50 (2)",
      "Your profile is not copied",
      "old@example.test: phone, my F3 why",
    ])
      expect(screen.getByText(text)).toBeVisible();
  });

  it("can't merge while one email is unproven", () => {
    show(
      mergeRequest({
        emails: [proven, mergeEmail({ email: "two@example.test" })],
        summary,
      }),
    );
    expect(button("Merge accounts")).toBeDisabled();
    expect(screen.getByText(/once every old email is proven/)).toBeVisible();
  });

  it("merges only after the confirmation, then says what moved", async () => {
    show(full);
    await click("Merge accounts");
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(
      /deletes old@example\.test/,
    );
    expect(fetchMock).not.toHaveBeenCalled();

    reply({ request: mergeRequest({ status: "completed" }), summary });
    await confirm("Merge accounts");

    expect(await screen.findByText("Your accounts are merged")).toBeVisible();
    expect(screen.getByText("12 workouts")).toBeVisible();
    expect(screen.getByText(/Never use old@example\.test/)).toBeVisible();
    expect(sent()).toEqual([{ action: "merge", requestId: 7 }]);
  });

  it("reports a merge as done when only its answer was lost", async () => {
    show(full);
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    reply({ request: mergeRequest({ status: "completed" }) });
    await click("Merge accounts");
    await confirm("Merge accounts");

    expect(await screen.findByRole("status")).toHaveTextContent(
      /Your last merge is done/,
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the request on screen when F3 Nation can't be reached at all", async () => {
    show(full);
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await click("Merge accounts");
    await confirm("Merge accounts");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /couldn't reach F3 Nation/,
    );
    expect(sent()).toMatchObject([{ action: "merge" }, { action: "read" }]);
    expect(button("Merge accounts")).toBeEnabled();
  });

  it.each([
    [{ error: "unavailable" }, /couldn't reach F3 Nation/],
    [{ error: "unauthorized" }, /signed out/],
    [{ error: "invalid" }, /Check what you entered/],
    [
      { error: "refused", message: "Not yet.", emails: ["old@example.test"] },
      /Not yet\. \(old@example\.test\)/,
    ],
  ])(
    "keeps the request open when a merge fails with %j",
    async (body, text) => {
      show(full);
      reply(body, 500);
      reply({ request: full });
      await click("Merge accounts");
      await confirm("Merge accounts");
      expect(await screen.findByRole("alert")).toHaveTextContent(text);
      expect(button("Merge accounts")).toBeEnabled();
    },
  );
});

describe("cancelling", () => {
  it("asks first", async () => {
    show(ready);
    await click("Cancel request");
    await confirm("Keep it");
    expect(fetchMock).not.toHaveBeenCalled();

    await click("Cancel request");
    reply({ request: mergeRequest({ status: "cancelled" }) });
    await confirm("Cancel request");
    expect(await screen.findByRole("status")).toHaveTextContent(/cancelled/);
    expect(sent()).toEqual([{ action: "cancel", requestId: 7 }]);
  });
});

describe("what the preview counts", () => {
  it("names Co-Q and the credit the kept account gains", () => {
    show(
      mergeRequest({
        emails: [proven],
        summary: mergeSummary({
          attendance: {
            kept: { attended: 1, planned: 0, q: 0, coQ: 0 },
            moving: { attended: 0, planned: 0, q: 0, coQ: 0 },
            deleted: { attended: 1, planned: 0, q: 1, coQ: 0 },
            upgraded: 1,
          },
        }),
      }),
    );
    expect(
      screen.getByText(
        "Higher Q or Co-Q credit on 1 workout already on your account",
      ),
    ).toBeVisible();
    expect(screen.getByText(/^1 duplicate attendance record\./)).toBeVisible();
    expect(screen.queryByText("There is nothing to move.")).toBeNull();
  });
});

describe("when a hold ends", () => {
  const holdUntil = "2030-01-01T00:00:00.000Z";
  const held = mergeRequest({
    emails: [mergeEmail({ status: "override_hold", holdUntil })],
  });

  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse(holdUntil) - 60_000 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ["the API answers", 200, { request: { ...held, summary: mergeSummary() } }],
    ["it doesn't", 503, { error: "unavailable" }],
  ])("turns Merge on when %s", async (_name, status, body) => {
    show(held);
    expect(button("Merge accounts")).toBeDisabled();
    reply(body, status);
    await act(() => vi.advanceTimersByTimeAsync(61_000));
    expect(sent()).toEqual([{ action: "read" }]);
    expect(button("Merge accounts")).toBeEnabled();
  });
});

it("doesn't take another request as the answer to a lost merge", async () => {
  show(ready);
  reply({ error: "unavailable" }, 503);
  reply({ request: mergeRequest({ id: 8 }) });
  await click("Merge accounts");
  await confirm("Merge accounts");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "We couldn't confirm your merge.",
  );
});
