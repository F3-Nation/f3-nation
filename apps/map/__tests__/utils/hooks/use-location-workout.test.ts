/**
 * Every observer of the location lookup goes through `useLocationWorkout`, so
 * this hook is where a failed lookup is kept off the error boundary (which
 * would replace the whole map) and where that failure is reported instead.
 * Both halves are pinned here.
 */

import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface QueryResult {
  data?: unknown;
  isSuccess?: boolean;
  error?: Error | null;
}

const { captureException, queryCalls, queryResult } = vi.hoisted(() => {
  const queryCalls: Record<string, unknown>[] = [];
  const queryResult: { current: QueryResult } = {
    current: { data: undefined, isSuccess: false, error: null },
  };
  return {
    captureException: vi.fn(() => ({ uuid: "captured-event" })),
    queryCalls,
    queryResult,
  };
});

vi.mock("posthog-js", () => ({ default: { captureException } }));

vi.mock("~/env", () => ({ env: { NEXT_PUBLIC_POSTHOG_KEY: "phc_test" } }));

// `queryOptions` echoes its argument so the test can read exactly what the hook
// asked react-query for.
vi.mock("~/orpc/react", () => ({
  useQuery: (options: Record<string, unknown>) => {
    queryCalls.push(options);
    return queryResult.current;
  },
  orpc: {
    map: {
      location: {
        locationWorkout: {
          queryOptions: (options: Record<string, unknown>) => options,
        },
      },
    },
  },
}));

import { useLocationWorkout } from "~/utils/hooks/use-location-workout";
import { clearQueryErrorReport } from "~/utils/report-query-error";

const EVENT = { event: "map.location_workout.fetch_failed" };

describe("useLocationWorkout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryCalls.length = 0;
    queryResult.current = { data: undefined, isSuccess: false, error: null };
    for (const id of [7, 8]) {
      clearQueryErrorReport(`map.location_workout.fetch_failed:${id}`);
    }
  });

  it("opts out of the app-wide throwOnError", () => {
    renderHook(() => useLocationWorkout({ locationId: 7, enabled: true }));

    expect(queryCalls.length).toBeGreaterThan(0);
    expect(queryCalls.every((call) => call.throwOnError === false)).toBe(true);
  });

  it("forwards the location and the caller's enabled gate", () => {
    renderHook(() => useLocationWorkout({ locationId: 7, enabled: false }));

    expect(queryCalls[0]).toMatchObject({
      input: { locationId: 7 },
      enabled: false,
    });
  });

  it("reports a failed first load once, however many observers share it", () => {
    const error = new Error("Too many requests");
    queryResult.current = { data: undefined, error };

    const first = renderHook(() =>
      useLocationWorkout({ locationId: 7, enabled: true }),
    );
    renderHook(() => useLocationWorkout({ locationId: 7, enabled: true }));
    first.rerender();

    expect(captureException).toHaveBeenCalledExactlyOnceWith(error, EVENT);
  });

  it("does not report a failed refresh while the location is still on screen", () => {
    queryResult.current = {
      data: { location: { id: 7 } },
      error: new Error("Too many requests"),
    };

    renderHook(() => useLocationWorkout({ locationId: 7, enabled: true }));

    expect(captureException).not.toHaveBeenCalled();
  });

  it("does not report an API outage, which the outage banner owns", () => {
    queryResult.current = {
      data: undefined,
      error: new TypeError("fetch failed"),
    };

    renderHook(() => useLocationWorkout({ locationId: 7, enabled: true }));

    expect(captureException).not.toHaveBeenCalled();
  });

  it("reports a failed lookup once across retries and again after a success", () => {
    queryResult.current = { data: undefined, error: new Error("first") };
    const view = renderHook(() =>
      useLocationWorkout({ locationId: 7, enabled: true }),
    );

    queryResult.current = { data: undefined, error: new Error("retry") };
    view.rerender();
    expect(captureException).toHaveBeenCalledTimes(1);

    queryResult.current = {
      data: { location: { id: 7 } },
      isSuccess: true,
      error: null,
    };
    view.rerender();

    const later = new Error("later");
    queryResult.current = { data: undefined, isSuccess: false, error: later };
    view.rerender();

    expect(captureException).toHaveBeenCalledTimes(2);
    expect(captureException).toHaveBeenNthCalledWith(2, later, EVENT);
  });

  it("reports failed lookups separately per location id", () => {
    const first = new Error("first location");
    const second = new Error("second location");

    queryResult.current = { data: undefined, error: first };
    renderHook(() => useLocationWorkout({ locationId: 7, enabled: true }));

    queryResult.current = { data: undefined, error: second };
    renderHook(() => useLocationWorkout({ locationId: 8, enabled: true }));

    expect(captureException).toHaveBeenCalledTimes(2);
    expect(captureException).toHaveBeenNthCalledWith(1, first, EVENT);
    expect(captureException).toHaveBeenNthCalledWith(2, second, EVENT);
  });
});
