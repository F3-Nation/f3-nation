/**
 * The schedule-exception list decorates the map rather than supplying it, so
 * this hook is the one place that must not inherit the app-wide `throwOnError`
 * from `~/orpc/query-client` — under that default a 500 here throws during
 * render and replaces a working map with the global error page.
 *
 * Dropping the throw also drops `global-error.tsx`'s `captureException`, so the
 * hook owns the reporting instead. Both halves are pinned here.
 */

import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface QueryResult {
  data?: unknown;
  dataUpdatedAt?: number;
  isError?: boolean;
  isSuccess?: boolean;
  error?: Error | null;
}

const { captureException, queryCalls, queryResult } = vi.hoisted(() => {
  const queryCalls: Record<string, unknown>[] = [];
  const queryResult: { current: QueryResult } = {
    current: { data: undefined, dataUpdatedAt: 0, isError: false, error: null },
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
        upcomingInstances: {
          queryOptions: (options: Record<string, unknown>) => options,
        },
      },
    },
  },
}));

import { useUpcomingInstances } from "~/utils/hooks/use-upcoming-instances";
import { clearQueryErrorReport } from "~/utils/report-query-error";

// The required cutoff, written out here rather than read from the hook
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-01T12:00:00Z").getTime();

describe("useUpcomingInstances", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: NOW });
    queryCalls.length = 0;
    queryResult.current = {
      data: undefined,
      dataUpdatedAt: 0,
      isError: false,
      error: null,
    };
    // Reports are deduped per query across renders, so start each test from a
    // recovered query.
    clearQueryErrorReport("map.upcoming_instances.fetch_failed");
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("opts out of the app-wide throwOnError", () => {
    renderHook(() => useUpcomingInstances());

    expect(queryCalls[0]).toMatchObject({ throwOnError: false });
  });

  it("forwards a caller's enabled gate", () => {
    renderHook(() => useUpcomingInstances({ enabled: false }));

    expect(queryCalls[0]).toMatchObject({ enabled: false });
  });

  it("returns the instances and no failure when the query succeeds", () => {
    queryResult.current = { data: [{ id: 1 }], isError: false, error: null };

    const { result } = renderHook(() => useUpcomingInstances());

    expect(result.current).toEqual({
      instances: [{ id: 1 }],
      isUnavailable: false,
    });
    expect(captureException).not.toHaveBeenCalled();
  });

  it("reports a failure as unavailable rather than as an empty list", () => {
    queryResult.current = {
      data: undefined,
      isError: true,
      error: new Error("500"),
    };

    const { result } = renderHook(() => useUpcomingInstances());

    expect(result.current.isUnavailable).toBe(true);
    expect(result.current.instances).toBeUndefined();
  });

  it("sends one exception report however many callers observe the same failure", () => {
    const error = new Error("500");
    queryResult.current = { data: undefined, isError: true, error };

    // Every caller shares one cache entry, so all of them see this same Error.
    renderHook(() => useUpcomingInstances());
    renderHook(() => useUpcomingInstances());
    renderHook(() => useUpcomingInstances());

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(error, {
      event: "map.upcoming_instances.fetch_failed",
    });
  });

  it("reports a new outage once the query has recovered from the last one", () => {
    queryResult.current = {
      data: undefined,
      isError: true,
      error: new Error("first"),
    };
    renderHook(() => useUpcomingInstances());

    queryResult.current = {
      data: [],
      isError: false,
      isSuccess: true,
      error: null,
    };
    renderHook(() => useUpcomingInstances());

    queryResult.current = {
      data: undefined,
      isError: true,
      error: new Error("second"),
    };
    renderHook(() => useUpcomingInstances());

    expect(captureException).toHaveBeenCalledTimes(2);
  });

  it("sends one report for failed retries, each of which is a new Error", () => {
    for (const attempt of ["1", "2", "3"]) {
      queryResult.current = {
        data: undefined,
        isError: true,
        error: new Error(`attempt ${attempt}`),
      };
      renderHook(() => useUpcomingInstances());

      // The outage banner's refetch leaves a query with no data pending, with
      // its error cleared, until the next attempt settles.
      queryResult.current = {
        data: undefined,
        isError: false,
        isSuccess: false,
        error: null,
      };
      renderHook(() => useUpcomingInstances());
    }

    expect(captureException).toHaveBeenCalledTimes(1);
  });

  it("does not report a failed refresh of a list it already has", () => {
    // A background refetch that fails keeps the earlier data, so the map
    // still shows a recently loaded schedule: that is not a failed load.
    const instances = [{ id: 1 }];
    queryResult.current = {
      data: instances,
      dataUpdatedAt: NOW - 60 * 60 * 1000,
      isError: true,
      error: new Error("Could not reach the F3 Nation API"),
    };

    const { result } = renderHook(() => useUpcomingInstances());

    expect(captureException).not.toHaveBeenCalled();
    // What the callers see is unchanged: the kept list, and the failure.
    expect(result.current).toEqual({ instances, isUnavailable: true });
  });

  it("does not report a failed refresh of a recently loaded empty list", () => {
    queryResult.current = {
      data: [],
      dataUpdatedAt: NOW - 60 * 60 * 1000,
      isError: true,
      error: new Error("refresh"),
    };

    renderHook(() => useUpcomingInstances());

    expect(captureException).not.toHaveBeenCalled();
  });

  it("reports a failed first load even when its timestamp is recent", () => {
    // Pins the hasData half of the gate: with no list at all, a recent
    // dataUpdatedAt must not suppress the report.
    const error = new Error("first load");
    queryResult.current = {
      data: undefined,
      dataUpdatedAt: NOW,
      isError: true,
      error,
    };

    renderHook(() => useUpcomingInstances());

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(error, {
      event: "map.upcoming_instances.fetch_failed",
    });
  });

  it("reports a failed refresh once the kept list is more than a day old", () => {
    // A tab left open for days is showing an old schedule, which is worth
    // hearing about even though the map still has a list.
    const error = new Error("Could not reach the F3 Nation API");
    queryResult.current = {
      data: [{ id: 1 }],
      dataUpdatedAt: NOW - ONE_DAY_MS - 1,
      isError: true,
      error,
    };

    renderHook(() => useUpcomingInstances());

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(error, {
      event: "map.upcoming_instances.fetch_failed",
    });
  });

  it("still skips a failed refresh of a list exactly a day old", () => {
    queryResult.current = {
      data: [{ id: 1 }],
      dataUpdatedAt: NOW - ONE_DAY_MS,
      isError: true,
      error: new Error("refresh"),
    };

    renderHook(() => useUpcomingInstances());

    expect(captureException).not.toHaveBeenCalled();
  });

  it("reports once the kept list is gone", () => {
    // TanStack never drops data from a mounted query on its own; this pins
    // that the gate reads the current data, not the first render's.
    queryResult.current = {
      data: [{ id: 1 }],
      dataUpdatedAt: NOW,
      isError: true,
      error: new Error("refresh"),
    };
    const { rerender } = renderHook(() => useUpcomingInstances());

    const firstLoadError = new Error("first load");
    queryResult.current = {
      data: undefined,
      isError: true,
      error: firstLoadError,
    };
    rerender();

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(firstLoadError, {
      event: "map.upcoming_instances.fetch_failed",
    });
  });

  it("sends one report for failed retries of a stale list, each a new Error", () => {
    // The refresh path from the same outage: the kept list is over a day old, so
    // every failed retry passes the age gate with a new Error.
    for (const attempt of ["1", "2", "3"]) {
      queryResult.current = {
        data: [{ id: 1 }],
        dataUpdatedAt: NOW - ONE_DAY_MS - 1,
        isError: true,
        error: new Error(`attempt ${attempt}`),
      };
      renderHook(() => useUpcomingInstances());
    }

    expect(captureException).toHaveBeenCalledTimes(1);
  });

  it("survives a throwing reporter rather than taking the map down with it", () => {
    // The hook exists precisely so a failed fetch can't replace a working map
    // with the global error page. An ad-blocker making captureException throw
    // must not reintroduce that failure by the back door.
    captureException.mockImplementationOnce(() => {
      throw new Error("ingest host blocked");
    });
    queryResult.current = {
      data: undefined,
      isError: true,
      error: new Error("500"),
    };

    expect(() => renderHook(() => useUpcomingInstances())).not.toThrow();

    const { result } = renderHook(() => useUpcomingInstances());
    expect(result.current.isUnavailable).toBe(true);
  });
});
