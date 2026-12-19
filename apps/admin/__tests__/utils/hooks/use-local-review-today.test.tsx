import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useLocalReviewToday } from "~/utils/hooks/use-local-review-today";

describe("useLocalReviewToday", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("refreshes the local date at each midnight", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 1, 23, 59, 59));

    const { result, unmount } = renderHook(() => useLocalReviewToday());

    expect(result.current).toBe("2026-06-01");

    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(result.current).toBe("2026-06-02");

    act(() => {
      vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    });

    expect(result.current).toBe("2026-06-03");

    unmount();
  });

  it("clears the midnight timer on unmount", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 1, 23, 59, 59));

    const { unmount } = renderHook(() => useLocalReviewToday());

    expect(vi.getTimerCount()).toBe(1);

    unmount();

    expect(vi.getTimerCount()).toBe(0);
  });
});
