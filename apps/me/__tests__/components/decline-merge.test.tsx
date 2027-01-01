import { StrictMode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DeclineMergePage, { metadata } from "@/app/account-merge/decline/page";
import { DeclineMerge } from "@/components/decline-merge";

const fetchMock = vi.fn<typeof fetch>();
const reply = (body: unknown, status = 200) =>
  fetchMock.mockResolvedValueOnce(Response.json(body, { status }));
const calls = () =>
  fetchMock.mock.calls.map(([url, init]) => [
    url,
    JSON.parse(init?.body as string) as unknown,
  ]);
const VIEW = "/api/account-merge/decline/view";
const DECLINE = "/api/account-merge/decline";
const open = { status: "open", keptEmail: "new@example.test" };

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  window.history.replaceState(null, "", "/account-merge/decline#token=a%2Bb");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const declineButton = () =>
  screen.findByRole("button", { name: /Decline the merge/ });

describe("DeclineMerge", () => {
  it("says who asked, and declines only when the button is pressed", async () => {
    reply({ ...open, keptF3Name: "Tackle" });
    render(<DeclineMerge />);

    const button = await declineButton();
    expect(screen.getByText("Tackle")).toBeInTheDocument();
    expect(screen.getByText(/new@example\.test/)).toBeInTheDocument();
    expect(calls()).toEqual([[VIEW, { token: "a+b" }]]);
    expect(window.location.hash).toBe("");

    reply({ status: "declined" });
    await userEvent.click(button);

    expect(await screen.findByText("The merge is declined")).toBeVisible();
    expect(calls()[1]).toEqual([DECLINE, { token: "a+b" }]);
  });

  it("is shown by a page that sends no referrer", async () => {
    reply({ ...open, keptF3Name: null });
    render(<DeclineMergePage />);
    expect(await declineButton()).toBeVisible();
    expect(metadata.referrer).toBe("no-referrer");
  });

  it("keeps the token when React runs the effect twice", async () => {
    reply({ ...open, keptF3Name: null });
    reply({ ...open, keptF3Name: null });
    render(
      <StrictMode>
        <DeclineMerge />
      </StrictMode>,
    );
    await declineButton();
    expect(calls()).toEqual([
      [VIEW, { token: "a+b" }],
      [VIEW, { token: "a+b" }],
    ]);
  });

  it.each([
    ["declined", "The merge is declined"],
    ["cancelled", /cancelled or has expired/],
    ["expired", /cancelled or has expired/],
    ["completed", /already merged/],
  ])("offers nothing to decline when it is %s", async (status, text) => {
    reply({ status, keptEmail: null, keptF3Name: null });
    render(<DeclineMerge />);
    expect(await screen.findByText(text)).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows how the request closed when declining comes too late", async () => {
    reply({ ...open, keptF3Name: null });
    render(<DeclineMerge />);
    const button = await declineButton();
    reply({ error: "closed" }, 409);
    reply({ status: "completed", keptEmail: null, keptF3Name: null });
    await userEvent.click(button);
    expect(await screen.findByText(/already merged/)).toBeVisible();
  });

  it("says a link doesn't work when the token is unknown or missing", async () => {
    reply({ error: "not_found" }, 404);
    const { unmount } = render(<DeclineMerge />);
    expect(await screen.findByText("This link doesn't work")).toBeVisible();
    unmount();

    fetchMock.mockClear();
    render(<DeclineMerge />);
    expect(await screen.findByText("This link doesn't work")).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("switches to a link opened in the same tab, even before the first loads", async () => {
    let answerFirst: (response: Response) => void = () => undefined;
    fetchMock.mockReturnValueOnce(
      new Promise((resolve) => (answerFirst = resolve)),
    );
    render(<DeclineMerge />);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    reply({ ...open, keptEmail: "second@example.test", keptF3Name: null });
    window.location.hash = "#token=second";
    const button = await declineButton();
    await act(async () => {
      answerFirst(Response.json({ ...open, keptF3Name: "First" }));
      await Promise.resolve();
    });
    expect(screen.getByText("second@example.test")).toBeInTheDocument();
    expect(screen.queryByText("First")).toBeNull();
    expect(window.location.hash).toBe("");

    reply({ status: "declined" });
    await userEvent.click(button);
    expect(await screen.findByText("The merge is declined")).toBeVisible();
    expect(calls()).toEqual([
      [VIEW, { token: "a+b" }],
      [VIEW, { token: "second" }],
      [DECLINE, { token: "second" }],
    ]);
  });

  it("ignores a change of the address that carries no token", async () => {
    reply({ ...open, keptF3Name: null });
    render(<DeclineMerge />);
    await declineButton();
    window.location.hash = "#other";
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await declineButton()).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("offers another try when F3 Nation can't be reached", async () => {
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    render(<DeclineMerge />);
    reply({ ...open, keptF3Name: null });
    await userEvent.click(
      await screen.findByRole("button", { name: "Try again" }),
    );
    const button = await declineButton();

    // A failed decline must never look like it worked.
    reply({ error: "unavailable" }, 503);
    reply({ ...open, keptF3Name: null });
    await userEvent.click(button);
    expect(await screen.findByText("Something went wrong")).toBeVisible();
  });

  it("says it is declined when only the answer got lost", async () => {
    reply({ ...open, keptF3Name: null });
    render(<DeclineMerge />);
    const button = await declineButton();
    fetchMock.mockRejectedValueOnce(new Error("timed out"));
    reply({ status: "declined", keptEmail: null, keptF3Name: null });
    await userEvent.click(button);
    expect(await screen.findByText("The merge is declined")).toBeVisible();
  });
});
