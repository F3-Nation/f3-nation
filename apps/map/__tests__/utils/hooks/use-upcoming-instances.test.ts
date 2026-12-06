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
import { beforeEach, describe, expect, it, vi } from "vitest";

interface QueryResult {
  data?: unknown;
  isError?: boolean;
  isSuccess?: boolean;
  error?: Error | null;
}

const { captureException, queryCalls, queryResult } = vi.hoisted(() => {
  const queryCalls: Record<string, unknown>[] = [];
  const queryResult: { current: QueryResult } = {
    current: { data: undefined, isError: false, error: null },
  };
  return { captureException: vi.fn(), queryCalls, queryResult };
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

describe("useUpcomingInstances", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryCalls.length = 0;
    queryResult.current = { data: undefined, isError: false, error: null };
    // Reports are deduped per query across renders, so start each test from a
    // recovered query.
    clearQueryErrorReport("map.upcoming_instances.fetch_failed");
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
