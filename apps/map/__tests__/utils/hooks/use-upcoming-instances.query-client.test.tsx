/**
 * The same reporting rule as use-upcoming-instances.test.ts, driven through a
 * real TanStack QueryClient instead of a mocked `useQuery`: a failed refetch
 * keeps the loaded list and is not reported, while a failed first fetch is.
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

import {
  STALE_LIST_MS,
  useUpcomingInstances,
} from "~/utils/hooks/use-upcoming-instances";

let queryClient: QueryClient;

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

describe("useUpcomingInstances with a real QueryClient", () => {
  beforeEach(() => {
    vi.resetAllMocks();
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

  it("reports a failed refetch once the loaded list is more than a day old", async () => {
    const instances = [{ id: 1 }];
    fetchInstances.mockResolvedValueOnce(instances);
    const { result } = renderHook(() => useUpcomingInstances(), { wrapper });
    await waitFor(() => expect(result.current.instances).toEqual(instances));

    // The tab sat open for a day and a bit before this refetch.
    const loadedAt = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(loadedAt + STALE_LIST_MS + 60_000);
    const error = new Error("Failed to fetch");
    fetchInstances.mockRejectedValueOnce(error);
    await act(async () => {
      await queryClient.refetchQueries();
    });

    await waitFor(() => expect(result.current.isUnavailable).toBe(true));
    expect(result.current.instances).toEqual(instances);
    expect(captureException).toHaveBeenCalledTimes(1);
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
