// @vitest-environment jsdom
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useMediaQuery } from "./use-media-query";

afterEach(() => vi.unstubAllGlobals());

describe("useMediaQuery", () => {
  it("is false where matchMedia is missing", () => {
    vi.stubGlobal("matchMedia", undefined);
    const { result, unmount } = renderHook(() => useMediaQuery("(x)"));
    expect(result.current).toBe(false);
    unmount();
  });

  it("follows the media query as it changes", () => {
    let matches = false;
    const listeners = new Set<() => void>();
    vi.stubGlobal("matchMedia", (query: string) => ({
      media: query,
      get matches() {
        return matches;
      },
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    }));
    const { result, unmount } = renderHook(() => useMediaQuery("(x)"));
    expect(result.current).toBe(false);
    act(() => {
      matches = true;
      listeners.forEach((fn) => fn());
    });
    expect(result.current).toBe(true);
    unmount();
    expect(listeners.size).toBe(0);
  });

  it("is false when rendered on the server", () => {
    function Probe() {
      return String(useMediaQuery("(x)"));
    }
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    expect(renderToString(createElement(Probe))).toBe("false");
  });

  it("subscribes once across re-renders", () => {
    const add = vi.fn();
    vi.stubGlobal("matchMedia", (query: string) => ({
      media: query,
      matches: false,
      addEventListener: add,
      removeEventListener: () => undefined,
    }));
    const { rerender, unmount } = renderHook(() => useMediaQuery("(x)"));
    rerender();
    rerender();
    expect(add).toHaveBeenCalledTimes(1);
    unmount();
  });
});
