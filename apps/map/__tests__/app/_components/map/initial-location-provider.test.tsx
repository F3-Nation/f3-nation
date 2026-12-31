import { CLOSE_ZOOM } from "~/map-constants";
import { ORPCError } from "@orpc/client";
import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { USER_LOCATION_ZOOM } from "@acme/shared/app/constants";

import {
  InitialLocationProvider,
  useInitialLocation,
} from "~/app/_components/map/initial-location-provider";
import { clearQueryErrorReport } from "~/utils/report-query-error";
import type { setView as SetView } from "~/utils/set-view";
import { mapStore } from "~/utils/store/map";
import { setSelectedItem } from "~/utils/store/selected-item";

vi.mock("~/utils/store/selected-item", () => ({ setSelectedItem: vi.fn() }));

interface LocationWorkoutOptions {
  input: { locationId: number };
  enabled: boolean;
  throwOnError?: boolean;
}

const h = vi.hoisted(() => ({
  search: "",
  eventsAndLocations: undefined as unknown[] | undefined,
  locationWorkout: undefined as
    { location: { lat: number; lon: number } | null } | undefined,
  lookupFailed: false,
  lookupSucceeded: false,
  lookupError: undefined as Error | undefined,
  captureException: vi.fn(() => ({ uuid: "captured-event" })),
  queryOptions: [] as {
    input: { locationId: number };
    enabled: boolean;
    throwOnError?: boolean;
  }[],
  setView: vi.fn(),
  // Route setView to the real implementation (the map store + a fake map).
  useRealSetView: false,
}));

vi.mock("posthog-js", () => ({
  default: { captureException: h.captureException },
}));
vi.mock("~/env", () => ({ env: { NEXT_PUBLIC_POSTHOG_KEY: "phc_test" } }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(h.search),
}));
vi.mock("~/utils/set-view", async (importOriginal) => {
  const actual = await importOriginal<{ setView: typeof SetView }>();
  return {
    setView: (...args: Parameters<typeof SetView>) => {
      if (h.useRealSetView) actual.setView(...args);
      else h.setView(...args);
    },
  };
});
vi.mock("~/orpc/react", () => ({
  getQueryData: () => h.eventsAndLocations,
  orpc: {
    map: {
      location: {
        eventsAndLocations: { queryKey: () => ["locations"] },
        locationWorkout: {
          queryOptions: (options: LocationWorkoutOptions) => {
            h.queryOptions.push(options);
            return options;
          },
        },
      },
    },
  },
  // React Query keeps cached data when a query is disabled, and reports
  // isError. Hiding either one lets a guard be deleted without a failing test.
  useQuery: () => ({
    data: h.locationWorkout,
    isError: h.lookupFailed,
    isSuccess: h.lookupSucceeded,
    error: h.lookupError,
  }),
}));

const ShowZoom = () => <span>{useInitialLocation().initialZoom}</span>;

const initialZoom = (search: string) => {
  h.search = search;
  render(
    <InitialLocationProvider>
      <ShowZoom />
    </InitialLocationProvider>,
  );
  return Number(screen.getByText(/^\d+(\.\d+)?$/).textContent);
};

describe("InitialLocationProvider initial zoom", () => {
  beforeEach(() => {
    h.eventsAndLocations = undefined;
    h.locationWorkout = undefined;
    h.lookupFailed = false;
    h.lookupSucceeded = false;
    h.lookupError = undefined;
    h.captureException.mockClear();
    for (const id of [52667, 52668]) {
      clearQueryErrorReport(`map.location_workout.fetch_failed:${id}`);
    }
    mapStore.setState({ zoom: 7 });
  });

  it("keeps the remembered camera when a linked map never mounts", () => {
    mapStore.setState({ center: { lat: 1, lng: 2 } });
    expect(initialZoom("?lat=32.802&lng=-79.9&zoom=14")).toBe(14);
    expect(mapStore.get("zoom")).toBe(7);
    expect(mapStore.get("center")).toEqual({ lat: 1, lng: 2 });
    expect(mapStore.get("nearbyLocationCenter")).toMatchObject({
      lat: 32.802,
      lng: -79.9,
    });
  });

  it.each([
    "lat=Infinity&lng=5",
    "lat=4&lon=-Infinity",
    "lat=91&lng=0",
    "lat=0&lng=-181",
  ])("ignores invalid coordinates: %s", (search) => {
    expect(initialZoom(search)).toBe(7);
    expect(mapStore.get("didSetQueryParamLocation")).toBe(false);
  });

  it("keeps zoom=0 from the URL even with a lat/lon", () => {
    expect(initialZoom("?lat=36.2&lon=-81.66&zoom=0")).toBe(0);
  });

  it("clamps an out-of-range zoom from the URL", () => {
    expect(initialZoom("?zoom=1000000000")).toBe(22);
  });

  it("opens a URL location at street level when there is no zoom", () => {
    expect(initialZoom("?lat=36.2&lon=-81.66")).toBe(CLOSE_ZOOM);
  });

  it("opens a known URL locationId at street level when there is no zoom", () => {
    h.eventsAndLocations = [[5, "AO", 0, 35.1, -80.8]];
    expect(initialZoom("?locationId=5")).toBe(CLOSE_ZOOM);
  });

  it("keeps the stored zoom while a URL locationId is looked up", () => {
    expect(initialZoom("?locationId=5")).toBe(7);
  });

  it("falls back to the stored zoom", () => {
    expect(initialZoom("")).toBe(7);
  });
});

// Wichita: where the visitor last left the map (the remembered center).
const WICHITA = { lat: 37.69, lng: -97.33 };
// A standalone instance's location, which eventsAndLocations (recurring
// workouts only) doesn't contain.
const CHARLESTON = { lat: 32.78688, lon: -79.935692 };
const SHARED_STANDALONE_LINK = "?locationId=52667&eventId=-2238431";

const ShowCenter = () => {
  const { initialCenter, initialZoom } = useInitialLocation();
  return (
    <>
      <span data-testid="center">{`${initialCenter.lat},${initialCenter.lng}`}</span>
      <span data-testid="zoom">{initialZoom}</span>
    </>
  );
};

const providerTree = () => (
  <InitialLocationProvider>
    <ShowCenter />
  </InitialLocationProvider>
);

const renderProvider = (search: string) => {
  h.search = search;
  return render(providerTree());
};

const mapReady = () =>
  act(() => {
    mapStore.setState({ map: {} as google.maps.Map });
  });

describe("InitialLocationProvider shared event links (#1846)", () => {
  beforeEach(() => {
    vi.mocked(setSelectedItem).mockClear();
    h.setView.mockReset();
    h.queryOptions = [];
    h.eventsAndLocations = [];
    h.locationWorkout = undefined;
    h.lookupFailed = false;
    h.lookupSucceeded = false;
    h.lookupError = undefined;
    h.captureException.mockClear();
    for (const id of [52667, 52668]) {
      clearQueryErrorReport(`map.location_workout.fetch_failed:${id}`);
    }
    h.useRealSetView = false;
    mapStore.setState({
      center: WICHITA,
      zoom: 7,
      map: null,
      hasMovedMap: false,
      didSetQueryParamLocation: false,
      userGpsLocation: null,
    });
  });

  it("centers a standalone event's link on its location when eventsAndLocations lacks it", () => {
    h.locationWorkout = { location: CHARLESTON };
    renderProvider(SHARED_STANDALONE_LINK);
    // Waits for the map rather than relying on setView's single retry.
    expect(h.setView).not.toHaveBeenCalled();
    // Wichita isn't zoomed to street level while the lookup runs; setView
    // applies the link's zoom when it centers on Charleston.
    expect(screen.getByTestId("zoom").textContent).toBe("7");

    mapReady();

    expect(h.setView).toHaveBeenCalledTimes(1);
    expect(h.setView).toHaveBeenCalledWith({
      lat: CHARLESTON.lat,
      lng: CHARLESTON.lon,
      zoom: CLOSE_ZOOM,
      options: { onlyIfNotMovedMap: true },
    });
    expect(h.queryOptions.at(-1)).toMatchObject({
      input: { locationId: 52667 },
      enabled: true,
      throwOnError: false,
    });
    // The shared event stays selected and the GPS first jump stands down.
    expect(setSelectedItem).toHaveBeenCalledWith({
      locationId: 52667,
      eventId: -2238431,
      showPanel: true,
    });
    expect(mapStore.get("didSetQueryParamLocation")).toBe(true);
  });

  it("centers once the location data arrives after the first render", () => {
    const view = renderProvider(SHARED_STANDALONE_LINK);
    mapReady();
    expect(h.setView).not.toHaveBeenCalled();

    h.locationWorkout = { location: CHARLESTON };
    view.rerender(providerTree());

    expect(h.setView).toHaveBeenCalledTimes(1);
    expect(h.setView.mock.calls[0]?.[0]).toMatchObject({
      lat: CHARLESTON.lat,
      lng: CHARLESTON.lon,
      options: { onlyIfNotMovedMap: true },
    });
  });

  it("centers only once, so later map updates are left alone", () => {
    h.locationWorkout = { location: CHARLESTON };
    const view = renderProvider(SHARED_STANDALONE_LINK);
    mapReady();
    act(() => {
      mapStore.setState({ map: {} as google.maps.Map, hasMovedMap: true });
    });
    view.rerender(providerTree());

    expect(h.setView).toHaveBeenCalledTimes(1);
  });

  it("keeps looking up the link's location after the URL drops it", () => {
    const view = renderProvider(SHARED_STANDALONE_LINK);
    // Closing the panel rewrites the URL to lat/lng/zoom without locationId.
    h.search = "?lat=32.79&lng=-79.94&zoom=15";
    view.rerender(providerTree());

    expect(h.queryOptions.at(-1)).toMatchObject({
      input: { locationId: 52667 },
      enabled: true,
    });
  });

  it("keeps a recurring location's link instant, from eventsAndLocations", () => {
    h.eventsAndLocations = [[52667, "AO", 0, 35.1, -80.8]];
    h.locationWorkout = { location: CHARLESTON };
    renderProvider(SHARED_STANDALONE_LINK);
    mapReady();

    expect(screen.getByTestId("center").textContent).toBe("35.1,-80.8");
    expect(h.setView).not.toHaveBeenCalled();
    expect(h.queryOptions.every((options) => !options.enabled)).toBe(true);
    expect(mapStore.get("didSetQueryParamLocation")).toBe(true);
  });

  it("centers a link after a failed lookup once the location arrives", () => {
    // GPS denied: nothing else moves the map during the outage. The link
    // stays in control so a later success can still center.
    h.lookupFailed = true;
    h.lookupError = Object.assign(new Error("timed out"), {
      name: "TimeoutError",
    });
    const view = renderProvider(SHARED_STANDALONE_LINK);
    mapReady();

    expect(h.setView).not.toHaveBeenCalled();
    expect(mapStore.get("didSetQueryParamLocation")).toBe(true);

    h.lookupFailed = false;
    h.locationWorkout = { location: CHARLESTON };
    view.rerender(providerTree());

    expect(h.setView).toHaveBeenCalledTimes(1);
    expect(h.setView).toHaveBeenCalledWith({
      lat: CHARLESTON.lat,
      lng: CHARLESTON.lon,
      zoom: CLOSE_ZOOM,
      options: { onlyIfNotMovedMap: true },
    });
  });

  it("hands a stale link back to the GPS first jump", () => {
    h.locationWorkout = { location: null };
    renderProvider(SHARED_STANDALONE_LINK);
    mapReady();

    expect(screen.getByTestId("center").textContent).toBe(
      `${WICHITA.lat},${WICHITA.lng}`,
    );
    expect(h.setView).not.toHaveBeenCalled();
    // GPS still pending: UserLocationProvider jumps when it resolves.
    expect(mapStore.get("didSetQueryParamLocation")).toBe(false);
  });

  it("jumps to GPS that resolved while a stale link was being looked up", () => {
    mapStore.setState({
      userGpsLocation: { latitude: 36.2, longitude: -81.66 },
    });
    h.locationWorkout = { location: null };
    renderProvider(SHARED_STANDALONE_LINK);
    mapReady();

    expect(h.setView).toHaveBeenCalledTimes(1);
    expect(h.setView).toHaveBeenCalledWith({
      lat: 36.2,
      lng: -81.66,
      zoom: USER_LOCATION_ZOOM,
      options: { onlyIfNotMovedMap: true },
    });
  });

  it("uses the link's zoom when a stale link falls back to GPS", () => {
    mapStore.setState({
      userGpsLocation: { latitude: 36.2, longitude: -81.66 },
    });
    h.locationWorkout = { location: null };
    renderProvider(`${SHARED_STANDALONE_LINK}&zoom=12`);
    mapReady();

    expect(h.setView).toHaveBeenCalledTimes(1);
    expect(h.setView).toHaveBeenCalledWith({
      lat: 36.2,
      lng: -81.66,
      zoom: 12,
      options: { onlyIfNotMovedMap: true },
    });
  });

  it("clears the query-param guard for a stale link when the map already exists", () => {
    mapStore.setState({ map: {} as google.maps.Map });
    h.locationWorkout = { location: null };
    renderProvider(SHARED_STANDALONE_LINK);

    expect(mapStore.get("didSetQueryParamLocation")).toBe(false);
  });

  it("centers a cached location when the map already exists at mount", () => {
    mapStore.setState({ map: {} as google.maps.Map });
    h.locationWorkout = { location: CHARLESTON };
    renderProvider(SHARED_STANDALONE_LINK);

    expect(h.setView).toHaveBeenCalledTimes(1);
    expect(h.setView).toHaveBeenCalledWith({
      lat: CHARLESTON.lat,
      lng: CHARLESTON.lon,
      zoom: CLOSE_ZOOM,
      options: { onlyIfNotMovedMap: true },
    });
  });

  it("leaves GPS alone for a link with no location to look up", () => {
    h.locationWorkout = { location: CHARLESTON };
    renderProvider("?locationId=-5&eventId=-2238431");
    mapReady();

    expect(h.queryOptions.every((options) => !options.enabled)).toBe(true);
    expect(mapStore.get("didSetQueryParamLocation")).toBe(false);
    expect(h.setView).not.toHaveBeenCalled();
  });

  it("uses explicit URL coordinates without looking the location up", () => {
    h.locationWorkout = { location: CHARLESTON };
    renderProvider(`${SHARED_STANDALONE_LINK}&lat=36.2&lng=-81.66`);
    mapReady();

    expect(screen.getByTestId("center").textContent).toBe("36.2,-81.66");
    expect(h.setView).not.toHaveBeenCalled();
  });

  it("reports a failed location lookup once per outage and again after a success", () => {
    h.lookupFailed = true;
    h.lookupError = new Error("first");
    const view = renderProvider(SHARED_STANDALONE_LINK);

    h.lookupError = new Error("retry");
    view.rerender(providerTree());
    expect(h.captureException).toHaveBeenCalledTimes(1);

    h.lookupFailed = false;
    h.lookupSucceeded = true;
    h.lookupError = undefined;
    view.rerender(providerTree());

    h.lookupFailed = true;
    h.lookupSucceeded = false;
    h.lookupError = new Error("later");
    view.rerender(providerTree());

    expect(h.captureException).toHaveBeenCalledTimes(2);
    expect(h.captureException).toHaveBeenNthCalledWith(2, h.lookupError, {
      event: "map.location_workout.fetch_failed",
    });
  });

  it("reports failed location lookups separately per location id", () => {
    const first = new Error("first location");
    const second = new Error("second location");

    h.lookupFailed = true;
    h.lookupError = first;
    renderProvider("?locationId=52667&eventId=-1");

    h.lookupError = second;
    renderProvider("?locationId=52668&eventId=-2");

    expect(h.captureException).toHaveBeenCalledTimes(2);
    expect(h.captureException).toHaveBeenNthCalledWith(1, first, {
      event: "map.location_workout.fetch_failed",
    });
    expect(h.captureException).toHaveBeenNthCalledWith(2, second, {
      event: "map.location_workout.fetch_failed",
    });
  });
});

describe("InitialLocationProvider late lookup vs. the visitor (#1846)", () => {
  const fakeMap = () => ({ setCenter: vi.fn(), setZoom: vi.fn() });

  beforeEach(() => {
    h.useRealSetView = true;
    h.queryOptions = [];
    h.eventsAndLocations = [];
    h.locationWorkout = undefined;
    h.lookupFailed = false;
    h.lookupSucceeded = false;
    h.lookupError = undefined;
    h.captureException.mockClear();
    for (const id of [52667, 52668]) {
      clearQueryErrorReport(`map.location_workout.fetch_failed:${id}`);
    }
    mapStore.setState({
      center: WICHITA,
      zoom: 7,
      map: null,
      hasMovedMap: false,
      didSetQueryParamLocation: false,
      userGpsLocation: null,
    });
  });

  const openLinkThenResolve = (beforeResolve: () => void) => {
    const map = fakeMap();
    const view = renderProvider(SHARED_STANDALONE_LINK);
    act(() => {
      mapStore.setState({ map: map as unknown as google.maps.Map });
    });
    beforeResolve();
    h.locationWorkout = { location: CHARLESTON };
    view.rerender(providerTree());
    return map;
  };

  it("centers the real map on the event when the visitor hasn't moved it", () => {
    const map = openLinkThenResolve(() => undefined);

    expect(map.setCenter).toHaveBeenCalledWith({
      lat: CHARLESTON.lat,
      lng: CHARLESTON.lon,
    });
    expect(map.setZoom).toHaveBeenCalledWith(CLOSE_ZOOM);
  });

  it("keeps the looked-up center when the map already exists at mount", () => {
    const map = fakeMap();
    mapStore.setState({ map: map as unknown as google.maps.Map });
    h.locationWorkout = { location: CHARLESTON };
    renderProvider(SHARED_STANDALONE_LINK);

    expect(map.setCenter).toHaveBeenCalledWith({
      lat: CHARLESTON.lat,
      lng: CHARLESTON.lon,
    });
    expect(mapStore.get("nearbyLocationCenter")).toMatchObject({
      lat: CHARLESTON.lat,
      lng: CHARLESTON.lon,
    });
  });

  it("does not let a failed lookup jump to GPS before the location recovers", () => {
    h.lookupFailed = true;
    h.lookupError = Object.assign(new Error("timed out"), {
      name: "TimeoutError",
    });
    mapStore.setState({
      userGpsLocation: { latitude: 36.2, longitude: -81.66 },
    });
    const map = fakeMap();
    const view = renderProvider(SHARED_STANDALONE_LINK);
    act(() => {
      mapStore.setState({ map: map as unknown as google.maps.Map });
    });

    expect(map.setCenter).not.toHaveBeenCalled();
    expect(mapStore.get("hasMovedMap")).toBe(false);
    expect(mapStore.get("didSetQueryParamLocation")).toBe(true);

    h.lookupFailed = false;
    h.locationWorkout = { location: CHARLESTON };
    view.rerender(providerTree());

    expect(map.setCenter).toHaveBeenCalledTimes(1);
    expect(map.setCenter).toHaveBeenCalledWith({
      lat: CHARLESTON.lat,
      lng: CHARLESTON.lon,
    });
  });

  it("hands an exhausted rate limit to a GPS fix already in hand", () => {
    h.lookupFailed = true;
    h.lookupError = new ORPCError("TOO_MANY_REQUESTS", { status: 429 });
    mapStore.setState({
      userGpsLocation: { latitude: 36.2, longitude: -81.66 },
    });
    const map = fakeMap();
    renderProvider(SHARED_STANDALONE_LINK);
    act(() => {
      mapStore.setState({ map: map as unknown as google.maps.Map });
    });

    expect(map.setCenter).toHaveBeenCalledTimes(1);
    expect(map.setCenter).toHaveBeenCalledWith({ lat: 36.2, lng: -81.66 });
    expect(mapStore.get("didSetQueryParamLocation")).toBe(false);
  });

  it("does not let a rate limit override a map the visitor already moved", () => {
    h.lookupFailed = true;
    h.lookupError = new ORPCError("TOO_MANY_REQUESTS", { status: 429 });
    mapStore.setState({
      userGpsLocation: { latitude: 36.2, longitude: -81.66 },
      hasMovedMap: true,
    });
    const map = fakeMap();
    renderProvider(SHARED_STANDALONE_LINK);
    act(() => {
      mapStore.setState({ map: map as unknown as google.maps.Map });
    });

    expect(map.setCenter).not.toHaveBeenCalled();
    expect(mapStore.get("didSetQueryParamLocation")).toBe(false);
  });

  it("doesn't pull the map back once the visitor has moved it", () => {
    const map = openLinkThenResolve(() => {
      // What MapEventListener records on dragstart / center_changed.
      mapStore.setState({ hasMovedMap: true });
    });

    expect(map.setCenter).not.toHaveBeenCalled();
    expect(map.setZoom).not.toHaveBeenCalled();
  });
});
