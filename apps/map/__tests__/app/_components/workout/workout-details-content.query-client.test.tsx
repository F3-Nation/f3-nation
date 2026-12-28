/**
 * The panel's schedule-changes warning reads the same query whose failure puts
 * it on screen. These run the panel through a real TanStack QueryClient, since
 * a mocked `useQuery` can't show a mount starting a request.
 */

import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { ORPCError } from "@orpc/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RETRY_BASE_MS } from "@acme/ui/api-unavailable";

const { captureException, fetchInstances } = vi.hoisted(() => ({
  captureException: vi.fn(),
  fetchInstances: vi.fn<() => Promise<unknown[]>>(),
}));

vi.mock("posthog-js", () => ({ default: { captureException } }));
vi.mock("~/env", () => ({ env: { NEXT_PUBLIC_POSTHOG_KEY: "phc_test" } }));
vi.mock("~/utils/hooks/use-update-event-search-params", () => ({
  useUpdateEventSearchParams: vi.fn(),
}));

vi.mock("~/orpc/react", async () => {
  const { useQuery } = await import("@tanstack/react-query");
  const procedure = (name: string, queryFn: () => Promise<unknown>) => ({
    queryOptions: (options: Record<string, unknown>) => ({
      ...options,
      queryKey: [name],
      queryFn,
    }),
  });
  const location = {
    id: 10,
    locationName: "The Park",
    fullAddress: "123 Main St, Charlotte, NC",
    lat: 35.5,
    lon: -80.5,
    parentId: 5,
    parentName: "Alpha AO",
    regionId: 2,
    regionName: "Metro",
    instanceOrgs: [],
    events: [
      {
        id: 1,
        name: "Monday Bootcamp",
        dayOfWeek: "monday",
        startTime: "0530",
        endTime: "0615",
        eventTypes: [{ id: 1, name: "Bootcamp" }],
        aoId: 5,
        aoName: "Alpha AO",
      },
    ],
  };
  return {
    useQuery,
    useMutation: vi.fn(),
    getQueryData: vi.fn(),
    invalidateQueries: vi.fn(),
    orpc: {
      map: {
        location: {
          locationWorkout: procedure("locationWorkout", () =>
            Promise.resolve({ location }),
          ),
          upcomingInstances: procedure("upcomingInstances", () =>
            fetchInstances(),
          ),
        },
      },
      event: { byId: procedure("eventById", () => Promise.resolve(null)) },
    },
  };
});

import { ApiOutageBanner } from "~/app/_components/api-outage-banner";
import { WorkoutDetailsContent } from "~/app/_components/workout/workout-details-content";
import { createQueryClient } from "~/orpc/query-client";
import { clearQueryErrorReport } from "~/utils/report-query-error";

const RESPONSE_MS = 10;

const failWith = (code: string, status: number) => () =>
  new Promise<never>((_resolve, reject) => {
    setTimeout(() => reject(new ORPCError(code, { status })), RESPONSE_MS);
  });

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

const warning = () =>
  screen.queryByText("Some workouts and schedule changes may be missing");

describe("WorkoutDetailsContent when upcoming changes fail to load", () => {
  let queryClient: ReturnType<typeof createQueryClient>;

  beforeEach(() => {
    vi.useFakeTimers();
    // Pin the banner's retry jitter to exactly the base delay.
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    captureException.mockReset().mockReturnValue({ uuid: "captured-event" });
    // The query client logs each failure; let anything else through.
    const logError = console.error;
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      if (args[0] !== "map.query_failed") logError(...args);
    });
    clearQueryErrorReport("map.upcoming_instances.fetch_failed");
    fetchInstances
      .mockReset()
      .mockImplementation(failWith("SERVICE_UNAVAILABLE", 503));
    queryClient = createQueryClient();
  });

  const renderPanel = (eventId = 1) =>
    render(
      <QueryClientProvider client={queryClient}>
        <WorkoutDetailsContent locationId={10} providedEventId={eventId} />
        <ApiOutageBanner />
      </QueryClientProvider>,
    );

  afterEach(() => {
    cleanup();
    queryClient.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // A negative id names a dated workout, found only in the list that failed.
  it.each([
    ["above the workout", 1],
    ["in place of a workout it can't find", -42],
  ])("keeps the warning %s instead of asking over and over", async (_, id) => {
    renderPanel(id);
    await advance(RESPONSE_MS - 1);
    expect(warning()).toBeNull();
    await advance(RETRY_BASE_MS / 2);

    // The panel's request, then one more from the warning mounting.
    expect(fetchInstances).toHaveBeenCalledTimes(2);
    expect(warning()).not.toBeNull();
    expect(captureException).toHaveBeenCalledTimes(1);
  });

  it("keeps the warning up while the banner retries, and drops it once the list loads", async () => {
    renderPanel();
    await advance(RETRY_BASE_MS / 2);
    fetchInstances.mockClear();

    let succeed: (instances: unknown[]) => void = () => undefined;
    fetchInstances.mockImplementation(
      () =>
        new Promise((resolve) => {
          succeed = resolve;
        }),
    );
    await advance(RETRY_BASE_MS);
    expect(fetchInstances).toHaveBeenCalledTimes(1);
    expect(warning()).not.toBeNull();

    succeed([]);
    await advance(0);
    expect(warning()).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // The banner retries outages only.
  it("stops after its retries when the API refuses, and asks again when a panel opens", async () => {
    fetchInstances.mockImplementation(failWith("TOO_MANY_REQUESTS", 429));
    const { unmount } = renderPanel();
    await advance(60_000);
    // Four tries for the panel, then four from the warning mounting.
    expect(fetchInstances).toHaveBeenCalledTimes(8);
    await advance(5 * 60_000);
    expect(fetchInstances).toHaveBeenCalledTimes(8);
    expect(warning()).not.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();

    unmount();
    fetchInstances.mockResolvedValue([]);
    renderPanel();
    await advance(0);
    expect(fetchInstances).toHaveBeenCalledTimes(9);
    expect(warning()).toBeNull();
  });
});
