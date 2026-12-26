import { render, screen } from "@testing-library/react";
import dayjs from "dayjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("posthog-js", () => ({ default: { captureException: vi.fn() } }));
vi.mock("~/env", () => ({ env: { NEXT_PUBLIC_POSTHOG_KEY: "phc_test" } }));

const { queryStates } = vi.hoisted(() => ({
  queryStates: new Map<string, { data?: unknown }>(),
}));

vi.mock("~/orpc/react", () => {
  const queryOptions = (key: string) => () => ({ key });
  return {
    useQuery: ({ key }: { key: string }) => ({
      data: queryStates.get(key)?.data,
      isError: false,
      isLoading: false,
      error: null,
    }),
    orpc: {
      map: {
        location: {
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
  afterEach(() => {
    mapStore.setState({ savedLocationMarkers: {} });
    queryStates.clear();
  });

  it("ignores stale map data until a refresh confirms the saved position", () => {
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
