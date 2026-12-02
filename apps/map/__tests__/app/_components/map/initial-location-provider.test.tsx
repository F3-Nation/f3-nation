import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CLOSE_ZOOM } from "@acme/shared/app/constants";

import {
  InitialLocationProvider,
  useInitialLocation,
} from "~/app/_components/map/initial-location-provider";
import { mapStore } from "~/utils/store/map";
import { setSelectedItem } from "~/utils/store/selected-item";

vi.mock("~/utils/store/selected-item", () => ({ setSelectedItem: vi.fn() }));

interface LocationWorkoutOptions {
  input: { locationId: number };
  enabled: boolean;
}

const h = vi.hoisted(() => ({
  search: "",
  eventsAndLocations: undefined as unknown[] | undefined,
  locationWorkout: undefined as
    { location: { lat: number; lon: number } | null } | undefined,
  queryOptions: [] as { input: { locationId: number }; enabled: boolean }[],
  setView: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(h.search),
}));
vi.mock("~/utils/set-view", () => ({ setView: h.setView }));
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
  useQuery: (options: LocationWorkoutOptions) => ({
    data: options.enabled ? h.locationWorkout : undefined,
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
    mapStore.setState({ zoom: 7 });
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

  it("opens a URL locationId at street level when there is no zoom", () => {
    expect(initialZoom("?locationId=5")).toBe(CLOSE_ZOOM);
  });

  it("falls back to the stored zoom", () => {
    expect(initialZoom("")).toBe(7);
  });
});

// Wichita: where the visitor last left the map (the remembered center).
const WICHITA = { lat: 37.69, lng: -97.33 };
// Christmas Convergence: standalone instance 2238431 at location 52667, which
// eventsAndLocations (recurring workouts only) doesn't contain.
const CHARLESTON = { lat: 32.78688, lon: -79.935692 };
const SHARED_STANDALONE_LINK = "?locationId=52667&eventId=-2238431";

const ShowCenter = () => {
  const { initialCenter } = useInitialLocation();
  return (
    <span data-testid="center">{`${initialCenter.lat},${initialCenter.lng}`}</span>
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
    mapStore.setState({
      center: WICHITA,
      zoom: 7,
      map: null,
      hasMovedMap: false,
      didSetQueryParamLocation: false,
    });
  });

  it("centers a standalone event's link on its location when eventsAndLocations lacks it", () => {
    h.locationWorkout = { location: CHARLESTON };
    renderProvider(SHARED_STANDALONE_LINK);
    // Waits for the map rather than relying on setView's single retry.
    expect(h.setView).not.toHaveBeenCalled();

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

  it("leaves the map put when the link's location no longer exists", () => {
    h.locationWorkout = { location: null };
    renderProvider(SHARED_STANDALONE_LINK);
    mapReady();

    expect(screen.getByTestId("center").textContent).toBe(
      `${WICHITA.lat},${WICHITA.lng}`,
    );
    expect(h.setView).not.toHaveBeenCalled();
  });

  it("uses explicit URL coordinates without looking the location up", () => {
    h.locationWorkout = { location: CHARLESTON };
    renderProvider(`${SHARED_STANDALONE_LINK}&lat=36.2&lng=-81.66`);
    mapReady();

    expect(screen.getByTestId("center").textContent).toBe("36.2,-81.66");
    expect(h.setView).not.toHaveBeenCalled();
  });
});
