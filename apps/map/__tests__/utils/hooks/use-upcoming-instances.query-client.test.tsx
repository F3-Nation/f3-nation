/**
 * The same reporting rule as use-upcoming-instances.test.ts, driven through a
 * real TanStack QueryClient instead of a mocked `useQuery`: a failed refetch
 * keeps the loaded list and is reported only once that list is more than a
 * day old, while a failed first fetch is always reported.
 */

import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { captureException, fetchInstances } = vi.hoisted(() => ({
  captureException: vi.fn(),
  fetchInstances: vi.fn<() => Promise<{ id: number }[]>>(),
}));

vi.mock("posthog-js", () => ({ default: { captureException } }));

vi.mock("~/env", () => ({ env: { NEXT_PUBLIC_POSTHOG_KEY: "phc_test" } }));

// The real react-query `useQuery`; only the oRPC options are stubbed, so the
// query function is one the test controls.
vi.mock("~/orpc/react", async () => {
  const { useQuery } = await import("@tanstack/react-query");
  return {
    useQuery,
    orpc: {
      map: {
        location: {
          upcomingInstances: {
            queryOptions: (options: Record<string, unknown>) => ({
              ...options,
              queryKey: ["map", "location", "upcomingInstances"],
              queryFn: () => fetchInstances(),
            }),
          },
        },
      },
    },
  };
});

import { useUpcomingInstances } from "~/utils/hooks/use-upcoming-instances";
import { clearQueryErrorReport } from "~/utils/report-query-error";

// The required cutoff, written out here rather than read from the hook
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const LOADED_AT = new Date("2026-12-01T12:00:00Z").getTime();

let queryClient: QueryClient;

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

describe("useUpcomingInstances with a real QueryClient", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    captureException.mockReturnValue({ uuid: "captured-event" });
    // Reports are deduped per query for the life of the page, so start each
    // test from a recovered query.
    clearQueryErrorReport("map.upcoming_instances.fetch_failed");
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
  });

  it("does not report a failed refetch of a list it already loaded", async () => {
    const instances = [{ id: 1 }];
    fetchInstances.mockResolvedValueOnce(instances);
    const { result } = renderHook(() => useUpcomingInstances(), { wrapper });
    await waitFor(() => expect(result.current.instances).toEqual(instances));

    fetchInstances.mockRejectedValueOnce(new Error("Failed to fetch"));
    await act(async () => {
      await queryClient.refetchQueries();
    });

    await waitFor(() => expect(result.current.isUnavailable).toBe(true));
    expect(result.current.instances).toEqual(instances);
    expect(captureException).not.toHaveBeenCalled();
  });

  it("reports a failed refetch only once the loaded list is more than a day old", async () => {
    // The clock stands still, so the list's load time is exactly LOADED_AT
    const now = vi.spyOn(Date, "now").mockReturnValue(LOADED_AT);
    const instances = [{ id: 1 }];
    fetchInstances.mockResolvedValueOnce(instances);
    const { result } = renderHook(() => useUpcomingInstances(), { wrapper });
    await waitFor(() => expect(result.current.instances).toEqual(instances));
    expect(
      queryClient.getQueryState(["map", "location", "upcomingInstances"]),
    ).toMatchObject({ dataUpdatedAt: LOADED_AT });

    // Exactly a day later: still recent enough to skip
    now.mockReturnValue(LOADED_AT + ONE_DAY_MS);
    fetchInstances.mockRejectedValueOnce(new Error("Failed to fetch"));
    await act(async () => {
      await queryClient.refetchQueries();
    });
    await waitFor(() => expect(result.current.isUnavailable).toBe(true));
    expect(captureException).not.toHaveBeenCalled();

    // A millisecond past a day: reported
    now.mockReturnValue(LOADED_AT + ONE_DAY_MS + 1);
    const error = new Error("Failed to fetch");
    fetchInstances.mockRejectedValueOnce(error);
    await act(async () => {
      await queryClient.refetchQueries();
    });

    await waitFor(() => expect(captureException).toHaveBeenCalledTimes(1));
    expect(result.current.instances).toEqual(instances);
    expect(captureException).toHaveBeenCalledWith(error, {
      event: "map.upcoming_instances.fetch_failed",
    });
  });

  it("reports a failed first fetch once", async () => {
    const error = new Error("Failed to fetch");
    fetchInstances.mockRejectedValueOnce(error);

    const { result } = renderHook(() => useUpcomingInstances(), { wrapper });

    await waitFor(() => expect(result.current.isUnavailable).toBe(true));
    expect(result.current.instances).toBeUndefined();
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(error, {
      event: "map.upcoming_instances.fetch_failed",
    });
  });
});
