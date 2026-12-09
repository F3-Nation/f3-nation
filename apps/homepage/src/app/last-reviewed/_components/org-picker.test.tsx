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
const searchMock = vi.mocked(searchOrgs);

const boone: OrgOption = { id: 5, name: "Boone", orgType: "region" };
const booneAo: OrgOption = { id: 6, name: "Boone Creek", orgType: "ao" };

beforeEach(() => {
  vi.useFakeTimers();
  searchMock.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function type(value: string) {
  fireEvent.change(screen.getByRole("searchbox", { name: "Org" }), {
    target: { value },
  });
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
    searchMock.mockResolvedValue([boone, booneAo]);
    const onPick = vi.fn();
    render(<OrgPicker selectedLabel={null} onPick={onPick} />);

    type("Boo");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(299);
    });
    expect(searchMock).not.toHaveBeenCalled();
    await settle();
    expect(searchMock).toHaveBeenCalledWith("Boo", expect.any(AbortSignal));

    fireEvent.click(screen.getByRole("option", { name: "Boone Creek (AO)" }));
    expect(onPick).toHaveBeenCalledWith(booneAo);
    expect(screen.queryByRole("option")).toBeNull();
    expect(
      screen.getByRole<HTMLInputElement>("searchbox", { name: "Org" }).value,
    ).toBe("");
  });

  it("picks a highlighted org with Enter", async () => {
    searchMock.mockResolvedValue([boone]);
    const onPick = vi.fn();
    render(<OrgPicker selectedLabel={null} onPick={onPick} />);
    type("Boo");
    await settle();
    const option = screen.getByRole("option", { name: "Boone (Region)" });
    fireEvent.keyDown(option, { key: "Tab" });
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.keyDown(option, { key: "Enter" });
    expect(onPick).toHaveBeenCalledWith(boone);
  });

  it("doesn't search for fewer than two characters", async () => {
    render(<OrgPicker selectedLabel={null} onPick={vi.fn()} />);
    type("B");
    await settle();
    expect(searchMock).not.toHaveBeenCalled();
  });

  it("drops an earlier search's results when the text changes", async () => {
    let resolveFirst: (orgs: OrgOption[]) => void = () => undefined;
    searchMock
      .mockImplementationOnce(
        () => new Promise((resolve) => (resolveFirst = resolve)),
      )
      .mockResolvedValueOnce([booneAo]);
    render(<OrgPicker selectedLabel={null} onPick={vi.fn()} />);

    type("Bo");
    await settle();
    const firstSignal = searchMock.mock.calls[0]?.[1];
    type("Boone C");
    expect(firstSignal?.aborted).toBe(true);
    await settle();
    await act(async () => {
      resolveFirst([boone]);
      await Promise.resolve();
    });

    expect(screen.queryByRole("option", { name: "Boone (Region)" })).toBeNull();
    expect(
      screen.getByRole("option", { name: "Boone Creek (AO)" }),
    ).toBeTruthy();
  });

  it("says when no active org matches", async () => {
    searchMock.mockResolvedValue([]);
    render(<OrgPicker selectedLabel={null} onPick={vi.fn()} />);
    type("zzz");
    await settle();
    expect(screen.getByText("No active org matches.")).toBeTruthy();
  });

  it("says when the search fails", async () => {
    searchMock.mockRejectedValue(new Error("API 500"));
    render(<OrgPicker selectedLabel={null} onPick={vi.fn()} />);
    type("Boo");
    await settle();
    expect(screen.getByText("Search failed. Try again.")).toBeTruthy();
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
