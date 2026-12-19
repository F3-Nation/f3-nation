import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  parseRowId,
  useLinkedSearch,
  useOpenLinkedRow,
} from "./use-list-deep-link";

const nav = vi.hoisted(() => ({
  params: null as URLSearchParams | null,
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => nav.params,
}));

function visit(query: string) {
  window.history.replaceState(null, "", `/workouts${query}`);
  nav.params = new URLSearchParams(query);
}

beforeEach(() => {
  nav.params = null;
  window.history.replaceState(null, "", "/workouts");
});

describe("useLinkedSearch", () => {
  it("returns the search param, trimmed", () => {
    visit("?search=%20Bee%27s+Nest%20");
    const { result } = renderHook(() => useLinkedSearch());
    expect(result.current).toBe("Bee's Nest");
  });

  it("returns an empty search without the param or outside the App Router", () => {
    visit("?id=4");
    expect(renderHook(() => useLinkedSearch()).result.current).toBe("");
    nav.params = null;
    expect(renderHook(() => useLinkedSearch()).result.current).toBe("");
  });
});

describe("useOpenLinkedRow", () => {
  it("waits for the list's data, then opens the row once and drops id from the address bar", () => {
    visit("?id=33049&search=Homestead");
    const open = vi.fn();
    const { rerender } = renderHook(
      ({ ready }) => useOpenLinkedRow(open, ready),
      { initialProps: { ready: false } },
    );
    expect(open).not.toHaveBeenCalled();
    expect(window.location.search).toBe("?id=33049&search=Homestead");

    rerender({ ready: true });
    rerender({ ready: true });
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(33049);
    expect(window.location.pathname).toBe("/workouts");
    expect(window.location.search).toBe("?search=Homestead");
  });

  it("drops id with a null history state so Next's router picks up the change", () => {
    window.history.replaceState({ __NA: true }, "", "/workouts?id=7");
    nav.params = new URLSearchParams("?id=7");
    const replace = vi.spyOn(window.history, "replaceState");
    renderHook(() => useOpenLinkedRow(vi.fn(), true));
    expect(replace).toHaveBeenCalledTimes(1);
    expect(replace.mock.calls[0]?.[0]).toBeNull();
    replace.mockRestore();
  });

  it("opens nothing and leaves the address alone without a usable id", () => {
    for (const query of ["", "?search=Homestead", "?id=abc", "?id=0"]) {
      visit(query);
      const open = vi.fn();
      renderHook(() => useOpenLinkedRow(open, true));
      expect(open).not.toHaveBeenCalled();
      expect(window.location.search).toBe(query);
    }
  });

  it("opens nothing outside the App Router", () => {
    const open = vi.fn();
    renderHook(() => useOpenLinkedRow(open, true));
    expect(open).not.toHaveBeenCalled();
  });
});

describe("parseRowId", () => {
  it("accepts a positive integer", () => {
    expect(parseRowId("1")).toBe(1);
    expect(parseRowId("49303")).toBe(49303);
  });

  it("rejects anything else", () => {
    for (const value of [null, "", "0", "-3", "1.5", "1e3", " 7", "12abc"]) {
      expect(parseRowId(value)).toBeNull();
    }
    expect(parseRowId("9".repeat(20))).toBeNull();
  });
});
