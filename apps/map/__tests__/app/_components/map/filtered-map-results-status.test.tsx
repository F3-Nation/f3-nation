import { ORPCError } from "@orpc/client";
import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import dayjs from "dayjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { captureException, invalidateQueries } = vi.hoisted(() => ({
  captureException: vi.fn(),
  invalidateQueries: vi.fn(),
}));
vi.mock("posthog-js", () => ({ default: { captureException } }));
vi.mock("~/env", () => ({ env: { NEXT_PUBLIC_POSTHOG_KEY: "phc_test" } }));

const { queryStates, readStatus, readLocation, dismiss } = vi.hoisted(() => ({
  readStatus: vi.fn(),
  readLocation: vi.fn(),
  dismiss: vi.fn(),
  queryStates: new Map<string, { data?: unknown }>(),
}));

vi.mock("~/orpc/client", () => ({
  client: {
    request: { myLocationEditStatus: readStatus },
    map: { location: { locationWorkout: readLocation } },
  },
}));
vi.mock("@acme/ui/toast", () => ({ toast: { dismiss } }));
const cache = new QueryClient();
vi.mock("~/orpc/react", () => {
  const queryOptions = (key: string) => () => ({ key });
  return {
    getQueryClient: () => cache,
    invalidateQueries,
    useQuery: ({ key }: { key: string }) => ({
      data: queryStates.get(key)?.data,
      isError: false,
      isLoading: false,
      error: null,
    }),
    orpc: {
      map: {
        location: {
          locationWorkout: { queryKey: () => ["location", 10] },
          eventsAndLocations: {
            queryOptions: queryOptions("eventsAndLocations"),
          },
          upcomingInstances: {
            queryOptions: queryOptions("upcomingInstances"),
          },
        },
      },
    },
  };
});

import { mapStore } from "~/utils/store/map";
import {
  FilteredMapResultsProvider,
  useFilteredMapResults,
} from "~/app/_components/map/filtered-map-results-provider";

function EventReadout() {
  const { allLocationMarkersWithLatLngAndFilterData } = useFilteredMapResults();
  const event = allLocationMarkersWithLatLngAndFilterData?.[0]?.events[0];
  return <pre data-testid="event">{JSON.stringify(event ?? null)}</pre>;
}

const marker = [
  10,
  "The Roost",
  null,
  35.5,
  -80.5,
  "123 Main St",
  [
    [
      7,
      "The Roost",
      "thursday",
      "0515",
      [{ id: 1, name: "Bootcamp" }],
      "The Roost",
      null,
      "2026-01-01",
      null,
    ],
  ],
];

const instance = (overrides: Record<string, unknown>) => ({
  id: 50,
  seriesId: 7,
  locationId: 10,
  startTime: "0515",
  endTime: "0600",
  highlight: false,
  name: "The Roost",
  description: null,
  lat: 35.5,
  lon: -80.5,
  aoName: "The Roost",
  aoLogo: null,
  fullAddress: "123 Main St",
  eventTypes: [{ id: 1, name: "Bootcamp" }],
  ...overrides,
});

describe("FilteredMapResultsProvider status details", () => {
  beforeEach(() => {
    queryStates.clear();
    queryStates.set("eventsAndLocations", { data: [marker] });
  });

  it("puts a time change's own start time on the series row", () => {
    const date = dayjs().add(7, "day").format("YYYY-MM-DD");
    queryStates.set("upcomingInstances", {
      data: [
        instance({
          startDate: date,
          startTime: "0700",
          seriesException: "different-time",
        }),
      ],
    });
    render(
      <FilteredMapResultsProvider>
        <EventReadout />
      </FilteredMapResultsProvider>,
    );
    const event = JSON.parse(screen.getByTestId("event").textContent) as {
      mapStatus: string;
      statusDetail: {
        status: string;
        kind: string;
        date: string;
        startTime: string;
        closedThrough: null;
      };
    };
    expect(event.mapStatus).toBe("different-time");
    expect(event.statusDetail).toEqual({
      status: "different-time",
      kind: "instance",
      date,
      startTime: "0700",
      closedThrough: null,
    });
  });

  it("extends a closure through the later of two weekly closed dates", () => {
    const date = dayjs().add(7, "day").format("YYYY-MM-DD");
    const later = dayjs().add(14, "day").format("YYYY-MM-DD");
    queryStates.set("upcomingInstances", {
      data: [
        instance({
          id: 51,
          startDate: date,
          seriesException: "closed",
        }),
        instance({
          id: 52,
          startDate: later,
          seriesException: "closed",
        }),
      ],
    });
    render(
      <FilteredMapResultsProvider>
        <EventReadout />
      </FilteredMapResultsProvider>,
    );
    const event = JSON.parse(screen.getByTestId("event").textContent) as {
      statusDetail: { closedThrough: string };
    };
    expect(event.statusDetail.closedThrough).toBe(later);
  });
});

describe("approved marker positions", () => {
  const pin = { lat: 36, lng: -81, dragId: "drag-10" };
  const draft = { ...pin, requestId: "request-10" };
  const confirmed = {
    id: 10,
    lat: 37,
    lon: -82,
    locationAddress: "456 Main St",
    events: [{ aoName: "New AO" }],
  };
  const live = { location: confirmed };
  const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const minute = 60_000;

  beforeEach(() => {
    readStatus.mockReset().mockResolvedValue("pending");
    readLocation
      .mockReset()
      .mockResolvedValue({ location: { id: 10, lat: 36, lon: -81 } });
    dismiss.mockClear();
    captureException.mockClear();
    invalidateQueries.mockClear();
    cache.setQueryData(["location", 10], {
      location: {
        id: 10,
        lat: 35.5,
        lon: -80.5,
        locationAddress: "123 Main St",
        events: [{ aoName: "Old AO" }],
      },
    });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    cache.clear();
    mapStore.setState({
      savedLocationMarkers: {},
      modifiedLocationMarkers: {},
    });
    queryStates.clear();
  });

  function Pin() {
    const pin =
      useFilteredMapResults().allLocationMarkersWithLatLngAndFilterData?.[0];
    return (
      <span>
        {pin?.lat},{pin?.lon}
      </span>
    );
  }
  function view(lat: number, lon: number) {
    const row = [...marker];
    row[3] = lat;
    row[4] = lon;
    queryStates.set("eventsAndLocations", { data: [row] });
    return (
      <FilteredMapResultsProvider>
        <Pin />
      </FilteredMapResultsProvider>
    );
  }
  it("releases a saved position when a newer one is confirmed without seeing the intermediate save", async () => {
    mapStore.setState({ savedLocationMarkers: { 10: { lat: 36, lng: -81 } } });
    const { rerender } = render(view(35.5, -80.5));
    expect(screen.getByText("36,-81")).toBeInTheDocument();
    readLocation.mockResolvedValue(live);
    rerender(view(37, -82));
    expect(await screen.findByText("37,-82")).toBeInTheDocument();
    expect(mapStore.get("savedLocationMarkers")).toEqual({});
    expect(cache.getQueryData(["location", 10])).toEqual(live);
  });

  it.each(["stale", "empty"])(
    "caches the full admin correction when approving with a %s cache",
    async (initial) => {
      if (initial === "empty") cache.clear();
      mapStore.setState({ modifiedLocationMarkers: { 10: draft } });
      const { rerender } = render(view(35.5, -80.5));
      await waitFor(() =>
        expect(readStatus).toHaveBeenCalledWith(
          {
            id: draft.requestId,
            locationId: 10,
          },
          expect.anything(),
        ),
      );
      expect(dismiss).not.toHaveBeenCalled();
      readStatus.mockResolvedValue("approved");
      readLocation.mockResolvedValue(live);
      rerender(view(37, -82));
      await waitFor(() =>
        expect(dismiss).toHaveBeenCalledWith("marker-draft-10"),
      );
      expect(mapStore.get("modifiedLocationMarkers")).toEqual({});
      expect(cache.getQueryData(["location", 10])).toEqual(live);
    },
  );

  it.each(["pending", "rejected", null])(
    "keeps a draft when another editor moves the pin and its status is %s",
    async (status) => {
      vi.useFakeTimers();
      readStatus.mockResolvedValue(status);
      mapStore.setState({ modifiedLocationMarkers: { 10: draft } });
      render(view(37, -82));
      await advance(0);
      expect(mapStore.get("modifiedLocationMarkers")[10]).toEqual(
        status === "pending" ? draft : pin,
      );
      await advance(minute);
      expect(readStatus).toHaveBeenCalledTimes(status === "pending" ? 2 : 1);
      expect(dismiss).not.toHaveBeenCalled();
    },
  );

  it.each([
    { ...pin, dragId: "second-drag" },
    { ...pin, requestId: "second-submission" },
  ])(
    "protects a newer draft or submission from a delayed approval (%o)",
    async (newer) => {
      let resolve!: (status: string) => void;
      const response = new Promise<string>((done) => {
        resolve = done;
      });
      readStatus.mockReturnValueOnce(response);
      mapStore.setState({ modifiedLocationMarkers: { 10: draft } });
      render(view(37, -82));
      await waitFor(() => expect(readStatus).toHaveBeenCalled());
      await act(async () => {
        mapStore.setState({ modifiedLocationMarkers: { 10: newer } });
        resolve("approved");
        await response;
      });
      expect(mapStore.get("modifiedLocationMarkers")[10]).toBe(newer);
      expect(dismiss).not.toHaveBeenCalled();
    },
  );

  it("keeps the saved pin on a failed read and retries on refresh", async () => {
    mapStore.setState({ savedLocationMarkers: { 10: { lat: 36, lng: -81 } } });
    readLocation.mockRejectedValueOnce(
      new ORPCError("SERVICE_UNAVAILABLE", { status: 503 }),
    );
    const { rerender } = render(view(37, -82));
    await waitFor(() => expect(readLocation).toHaveBeenCalledTimes(1));
    expect(captureException).not.toHaveBeenCalled();
    expect(screen.getByText("36,-81")).toBeInTheDocument();
    readLocation.mockResolvedValue(live);
    rerender(view(37, -82));
    expect(await screen.findByText("37,-82")).toBeInTheDocument();
  });

  it("ignores a late location read after another save", async () => {
    let finish!: () => void;
    const delayed = new Promise((resolve) => {
      finish = () => resolve(live);
    });
    const next = { lat: 38, lng: -83 };
    readLocation.mockReturnValueOnce(delayed);
    mapStore.setState({ savedLocationMarkers: { 10: { lat: 36, lng: -81 } } });
    render(view(37, -82));
    expect(readLocation).toHaveBeenCalledTimes(1);
    await act(async () => {
      mapStore.setState({ savedLocationMarkers: { 10: next } });
      finish();
      await delayed;
    });
    expect(screen.getByText("38,-83")).toBeInTheDocument();
    expect(mapStore.get("savedLocationMarkers")[10]).toBe(next);
    expect(cache.getQueryData(["location", 10])).not.toMatchObject({
      location: { lat: confirmed.lat, lon: confirmed.lon },
    });
  });

  it("retries a status outage without reporting it and stops after approval", async () => {
    vi.useFakeTimers();
    readStatus
      .mockRejectedValueOnce(
        new ORPCError("SERVICE_UNAVAILABLE", { status: 503 }),
      )
      .mockResolvedValue("approved");
    readLocation.mockResolvedValue(live);
    mapStore.setState({ modifiedLocationMarkers: { 10: draft } });
    render(view(35.5, -80.5));
    await advance(minute);
    expect(dismiss).not.toHaveBeenCalled();
    expect(captureException).not.toHaveBeenCalled();
    await advance(minute);
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(screen.getByText("37,-82")).toBeInTheDocument();
    await advance(minute);
    expect(readStatus).toHaveBeenCalledTimes(2);
  });

  it("backs off on repeated 401s, reports once, and resumes normal checks after sign-in", async () => {
    vi.useFakeTimers();
    readStatus.mockImplementation(async () => {
      throw new ORPCError("UNAUTHORIZED", { status: 401 });
    });
    mapStore.setState({ modifiedLocationMarkers: { 10: draft } });
    render(view(35.5, -80.5));
    await advance(0);
    for (const [index, minutes] of [2, 4, 8, 15, 15].entries()) {
      await advance(minutes * minute - 1);
      expect(readStatus).toHaveBeenCalledTimes(index + 1);
      await advance(1);
      expect(readStatus).toHaveBeenCalledTimes(index + 2);
    }
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(dismiss).not.toHaveBeenCalled();
    readStatus
      .mockResolvedValueOnce("pending")
      .mockResolvedValueOnce("approved");
    await advance(15 * minute);
    expect(dismiss).not.toHaveBeenCalled();
    await advance(minute);
    expect(dismiss).toHaveBeenCalledWith("marker-draft-10");
  });

  it("keeps a failing pin's retry delay across a refresh without delaying other pins", async () => {
    vi.useFakeTimers();
    readStatus.mockImplementation(
      async ({ locationId }: { locationId: number }) => {
        if (locationId === 10) throw new ORPCError("UNAUTHORIZED");
        return "pending";
      },
    );
    const other = { ...pin, dragId: "drag-11", requestId: "request-11" };
    mapStore.setState({ modifiedLocationMarkers: { 10: draft, 11: other } });
    const { rerender } = render(view(35.5, -80.5));
    await advance(0);
    await advance(minute);
    expect(readStatus).toHaveBeenCalledTimes(3);
    expect(readStatus).toHaveBeenLastCalledWith(
      { id: other.requestId, locationId: 11 },
      expect.anything(),
    );
    rerender(view(37, -82));
    await advance(0);
    expect(readStatus).toHaveBeenCalledTimes(4);
    expect(readStatus).toHaveBeenLastCalledWith(
      { id: other.requestId, locationId: 11 },
      expect.anything(),
    );
    await advance(minute);
    expect(readStatus).toHaveBeenCalledTimes(6);
    expect(captureException).toHaveBeenCalledTimes(1);
  });

  it("does not poll while hidden and resumes when visible", async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    try {
      mapStore.setState({ modifiedLocationMarkers: { 10: draft } });
      render(view(35.5, -80.5));
      await advance(minute);
      expect(readStatus).not.toHaveBeenCalled();
      hidden.mockReturnValue(false);
      await advance(minute);
      expect(readStatus).toHaveBeenCalledTimes(1);
    } finally {
      hidden.mockRestore();
    }
  });

  it("clears an approved pin with no current workouts and refreshes the map", async () => {
    vi.useFakeTimers();
    readStatus.mockResolvedValue("approved");
    readLocation.mockResolvedValue({ location: null });
    mapStore.setState({ modifiedLocationMarkers: { 10: draft } });
    render(view(35.5, -80.5));
    await advance(0);
    expect(mapStore.get("modifiedLocationMarkers")).toEqual({});
    expect(dismiss).toHaveBeenCalledWith("marker-draft-10");
    expect(invalidateQueries).toHaveBeenCalledWith("map");
    await advance(minute);
    expect(readStatus).toHaveBeenCalledTimes(1);
  });

  it("ignores stale map data until a refresh confirms the saved position", () => {
    mapStore.setState({ savedLocationMarkers: { 10: { lat: 36, lng: -81 } } });
    const { rerender } = render(view(35.5, -80.5));
    expect(screen.getByText("36,-81")).toBeInTheDocument();
    rerender(view(36, -80.5));
    expect(screen.getByText("36,-81")).toBeInTheDocument();
    rerender(view(36, -81));
    expect(mapStore.get("savedLocationMarkers")).toEqual({});
    rerender(view(37, -82));
    expect(screen.getByText("37,-82")).toBeInTheDocument();
  });
});
