import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";

import { useSceneTimers } from "@/components/breakdown/scene";

const { captureException } = vi.hoisted(() => ({
  captureException: vi.fn(),
}));
vi.mock("@acme/observability/browser", () => ({ captureException }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useSceneTimers", () => {
  it("undoes everything registered when the scene goes", () => {
    const { result, unmount } = renderHook(() => useSceneTimers());
    const teardown = vi.fn();
    const late = vi.fn();
    result.current.cleanup(teardown);
    result.current.later(late, 500);

    unmount();
    vi.advanceTimersByTime(1000);

    expect(teardown).toHaveBeenCalledTimes(1);
    expect(late).not.toHaveBeenCalled();
    expect(captureException).not.toHaveBeenCalled();
  });

  it("runs a timer that comes due while the scene is up", () => {
    const { result } = renderHook(() => useSceneTimers());
    const late = vi.fn();
    result.current.later(late, 500);

    vi.advanceTimersByTime(500);

    expect(late).toHaveBeenCalledTimes(1);
  });

  it("reports a cleanup that throws, and still runs the rest", () => {
    const { result, unmount } = renderHook(() => useSceneTimers());
    const broken = new Error("canvas already gone");
    const after = vi.fn();
    result.current.cleanup(() => {
      throw broken;
    });
    result.current.cleanup(after);

    unmount();

    expect(after).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(broken);
  });
});
