// @vitest-environment jsdom
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { OrgOption } from "../_lib/types";
import { searchOrgs } from "../_lib/api";
import { OrgPicker } from "./org-picker";

vi.mock("../_lib/api", () => ({ searchOrgs: vi.fn() }));
const { captureException } = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock("@acme/observability/browser", () => ({ captureException }));
const searchMock = vi.mocked(searchOrgs);

const boone: OrgOption = { id: 5, name: "Boone", orgType: "region" };
const booneAo: OrgOption = { id: 6, name: "Boone Creek", orgType: "ao" };

// jsdom has no layout, so it leaves scrollIntoView out.
const scrollIntoView = vi.fn<(this: Element) => void>();

beforeEach(() => {
  vi.useFakeTimers();
  scrollIntoView.mockReset();
  Element.prototype.scrollIntoView = scrollIntoView;
  searchMock.mockReset();
  captureException.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function input() {
  return screen.getByRole<HTMLInputElement>("combobox", { name: "Org" });
}

function type(value: string) {
  fireEvent.change(input(), { target: { value } });
}

function press(key: string) {
  fireEvent.keyDown(input(), { key });
}

/** A search answer holding `orgs`, all of the matches. */
function found(...orgs: OrgOption[]) {
  return { orgs, total: orgs.length };
}

/** Run the debounce, then let the search's promise settle. */
async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
}

describe("OrgPicker", () => {
  it("shows Whole nation when no org is picked", () => {
    render(<OrgPicker selectedLabel={null} onPick={vi.fn()} />);
    expect(screen.getByText("Whole nation")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
  });

  it("searches after a pause and picks an org with its type shown", async () => {
    searchMock.mockResolvedValue(found(boone, booneAo));
    const onPick = vi.fn();
    render(<OrgPicker selectedLabel={null} onPick={onPick} />);

    type("Boo");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(299);
    });
    expect(searchMock).not.toHaveBeenCalled();
    await settle();
    expect(searchMock).toHaveBeenCalledWith("Boo", expect.any(AbortSignal));

    const option = screen.getByRole("option", { name: "Boone Creek (AO)" });
    expect(fireEvent.mouseDown(option)).toBe(false);
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.click(option);
    expect(onPick).toHaveBeenCalledWith(booneAo);
    expect(screen.queryByRole("option")).toBeNull();
    expect(input().value).toBe("");
  });

  it("moves through the results with the arrow keys and picks one with Enter", async () => {
    searchMock.mockResolvedValue(found(boone, booneAo));
    const onPick = vi.fn();
    render(<OrgPicker selectedLabel={null} onPick={onPick} />);
    type("Boo");
    await settle();
    expect(input().getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByText(/^First \d+ of/)).toBeNull();

    press("Enter");
    expect(onPick).not.toHaveBeenCalled();

    const selected = () =>
      screen
        .getAllByRole("option")
        .filter((o) => o.getAttribute("aria-selected") === "true")
        .map((o) => o.textContent);
    press("ArrowDown");
    expect(selected()).toEqual(["Boone (Region)"]);
    expect(input().getAttribute("aria-activedescendant")).toBe(
      screen.getByRole("option", { name: "Boone (Region)" }).id,
    );
    press("ArrowDown");
    expect(selected()).toEqual(["Boone Creek (AO)"]);
    press("ArrowDown");
    expect(selected()).toEqual(["Boone (Region)"]);
    press("ArrowUp");
    expect(selected()).toEqual(["Boone Creek (AO)"]);

    press("Enter");
    expect(onPick).toHaveBeenCalledWith(booneAo);
    expect(input().value).toBe("");
  });

  it("ignores the arrow keys while there are no results", async () => {
    searchMock.mockResolvedValue(found());
    render(<OrgPicker selectedLabel={null} onPick={vi.fn()} />);
    press("ArrowDown");
    type("zzz");
    await settle();
    press("ArrowDown");
    expect(input().getAttribute("aria-activedescendant")).toBeNull();
  });

  it("ignores a failure from a search the text has moved past", async () => {
    let rejectFirst: (err: Error) => void = () => undefined;
    searchMock
      .mockImplementationOnce(
        () => new Promise((_resolve, reject) => (rejectFirst = reject)),
      )
      .mockResolvedValueOnce(found(boone));
    render(<OrgPicker selectedLabel={null} onPick={vi.fn()} />);
    type("Bo");
    await settle();
    type("Boo");
    await settle();
    await act(async () => {
      rejectFirst(new Error("API 500"));
      await Promise.resolve();
    });
    expect(screen.queryByText("Search failed.")).toBeNull();
    expect(captureException).not.toHaveBeenCalled();
    expect(screen.getByRole("option", { name: "Boone (Region)" })).toBeTruthy();
  });

  it("forgets the highlight when the text changes", async () => {
    searchMock.mockResolvedValue(found(boone, booneAo));
    const onPick = vi.fn();
    render(<OrgPicker selectedLabel={null} onPick={onPick} />);
    type("Boo");
    await settle();
    press("ArrowDown");
    type("Boon");
    type("Boo");
    await settle();
    press("Enter");
    expect(onPick).not.toHaveBeenCalled();
    press("ArrowDown");
    press("Enter");
    expect(onPick).toHaveBeenCalledWith(boone);
  });

  it("scrolls the highlighted result into view", async () => {
    searchMock.mockResolvedValue(found(boone, booneAo));
    render(<OrgPicker selectedLabel={null} onPick={vi.fn()} />);
    type("Boo");
    await settle();
    press("ArrowUp");
    press("ArrowDown");
    expect(scrollIntoView.mock.contexts.map((el) => el.textContent)).toEqual([
      "Boone Creek (AO)",
      "Boone (Region)",
    ]);
  });

  it("starts from the last result when Arrow Up is pressed first", async () => {
    searchMock.mockResolvedValue(found(boone, booneAo));
    const onPick = vi.fn();
    render(<OrgPicker selectedLabel={null} onPick={onPick} />);
    type("Boo");
    await settle();
    press("ArrowUp");
    press("Enter");
    expect(onPick).toHaveBeenCalledWith(booneAo);
  });

  it("hides the results on Escape until the text changes", async () => {
    searchMock.mockResolvedValue(found(boone));
    render(<OrgPicker selectedLabel={null} onPick={vi.fn()} />);
    type("Boo");
    await settle();
    press("Escape");
    expect(screen.queryByRole("option")).toBeNull();
    expect(input().getAttribute("aria-expanded")).toBe("false");
    type("Boon");
    await settle();
    expect(screen.getByRole("option", { name: "Boone (Region)" })).toBeTruthy();
    type("Boo");
    await settle();
    expect(screen.getByRole("option", { name: "Boone (Region)" })).toBeTruthy();
  });

  it("says how many matches it left out", async () => {
    searchMock.mockResolvedValue({ orgs: [boone, booneAo], total: 45 });
    render(<OrgPicker selectedLabel={null} onPick={vi.fn()} />);
    type("Boo");
    await settle();
    expect(
      screen.getByText("First 2 of 45 matches. Type more to narrow them."),
    ).toBeTruthy();
  });

  it("doesn't search for fewer than two characters", async () => {
    render(<OrgPicker selectedLabel={null} onPick={vi.fn()} />);
    type("B");
    await settle();
    expect(searchMock).not.toHaveBeenCalled();
  });

  it("drops an earlier search's results when the text changes", async () => {
    let resolveFirst: (answer: ReturnType<typeof found>) => void = () =>
      undefined;
    searchMock
      .mockImplementationOnce(
        () => new Promise((resolve) => (resolveFirst = resolve)),
      )
      .mockResolvedValueOnce(found(booneAo));
    render(<OrgPicker selectedLabel={null} onPick={vi.fn()} />);

    type("Bo");
    await settle();
    const firstSignal = searchMock.mock.calls[0]?.[1];
    type("Boone C");
    expect(firstSignal?.aborted).toBe(true);
    await settle();
    await act(async () => {
      resolveFirst(found(boone));
      await Promise.resolve();
    });

    expect(screen.queryByRole("option", { name: "Boone (Region)" })).toBeNull();
    expect(
      screen.getByRole("option", { name: "Boone Creek (AO)" }),
    ).toBeTruthy();
  });

  it("says when no active org matches", async () => {
    searchMock.mockResolvedValue(found());
    render(<OrgPicker selectedLabel={null} onPick={vi.fn()} />);
    type("zzz");
    await settle();
    expect(screen.getByText("No active org matches.")).toBeTruthy();
  });

  it("says when the search fails, and retries the same text", async () => {
    searchMock
      .mockRejectedValueOnce(new Error("API 500"))
      .mockResolvedValueOnce(found(boone));
    render(<OrgPicker selectedLabel={null} onPick={vi.fn()} />);
    type("Boo");
    await settle();
    expect(screen.getByText("Search failed.")).toBeTruthy();
    expect(captureException).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(document.activeElement).toBe(input());
    expect(screen.getByText("Searching…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    await settle();
    expect(searchMock).toHaveBeenCalledTimes(2);
    expect(searchMock.mock.calls[1]?.[0]).toBe("Boo");
    expect(screen.getByRole("option", { name: "Boone (Region)" })).toBeTruthy();
  });

  it("offers Retry again when a retry fails too", async () => {
    searchMock.mockRejectedValue(new Error("API 500"));
    render(<OrgPicker selectedLabel={null} onPick={vi.fn()} />);
    type("Boo");
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();
    expect(searchMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Searching…")).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("shows the picked org and clears back to the whole nation", () => {
    const onPick = vi.fn();
    render(<OrgPicker selectedLabel="Boone (Region)" onPick={onPick} />);
    expect(screen.getByText("Boone (Region)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(onPick).toHaveBeenCalledWith(null);
  });

  it("shows a placeholder while the picked org's name is loading", () => {
    render(<OrgPicker selectedLabel={undefined} onPick={vi.fn()} />);
    expect(screen.getByText("Loading…")).toBeTruthy();
  });
});
