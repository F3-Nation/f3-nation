import { describe, expect, it, vi } from "vitest";

vi.mock("posthog-js", () => ({ default: { captureException: vi.fn() } }));

import { mergeUpcomingInstancesIntoMarkers } from "~/app/_components/map/filtered-map-results-provider";
import type { LocationMarkerWithDistance } from "~/app/_components/map/filtered-map-results-provider";
import type { SparseF3Marker } from "~/utils/types";

const makeEvent = (
  overrides: Partial<SparseF3Marker["events"][number]> & { id: number },
): SparseF3Marker["events"][number] => {
  const { id, ...rest } = overrides;

  return {
    id,
    name: `Event ${overrides.id}`,
    dayOfWeek: "monday",
    startTime: "0530",
    eventTypes: [],
    startDate: "2026-01-01",
    endDate: null,
    mapStatus: null,
    aoName: "Default AO",
    aoLogo: null,
    ...rest,
  };
};

const makeMarker = (
  overrides: Partial<LocationMarkerWithDistance> & { id: number },
): LocationMarkerWithDistance => {
  const { id, ...rest } = overrides;

  return {
    id,
    lat: 35.5,
    lon: -80.5,
    logo: null,
    aoName: "Default AO",
    fullAddress: "123 Main St",
    events: [],
    distance: 1,
    ...rest,
  };
};

describe("mergeUpcomingInstancesIntoMarkers", () => {
  it("creates a dated pin when the only workout is monthly", () => {
    const locationMarkers: SparseF3Marker[] = [];
    mergeUpcomingInstancesIntoMarkers({
      locationMarkers,
      upcomingInstancesData: [
        {
          id: 23,
          seriesId: 12,
          locationId: 8,
          name: "Ruck",
          aoName: "Alpha",
          aoLogo: null,
          startDate: "2026-11-18",
          startTime: "0530",
          cadence: "Monthly · 3rd Wednesday",
          lat: 35,
          lon: -80,
          fullAddress: null,
          seriesException: null,
          eventTypes: [],
        },
      ],
    });
    expect(locationMarkers).toMatchObject([
      {
        id: 8,
        aoName: "Alpha",
        events: [
          {
            id: -23,
            startDate: "2026-11-18",
            cadence: "Monthly · 3rd Wednesday",
          },
        ],
      },
    ]);
  });

  it("marks a roving series instance with miscellaneous status when it has no series exception", () => {
    const locationMarkers: SparseF3Marker[] = [];

    mergeUpcomingInstancesIntoMarkers({
      locationMarkers,
      upcomingInstancesData: [
        {
          id: 42,
          seriesId: 55,
          locationId: 10,
          startDate: "2026-05-01",
          startTime: "0530",
          seriesException: null,
          name: "Roving AO",
          lat: 35.2,
          lon: -80.8,
          aoName: "Roving AO",
          aoLogo: "roving.png",
          fullAddress: "456 Park Rd",
          eventTypes: [{ id: 1, name: "Beatdown" }],
        },
      ],
    });

    expect(locationMarkers).toHaveLength(1);
    expect(locationMarkers[0]).toEqual(
      expect.objectContaining({
        id: 10,
        aoName: "Roving AO",
        events: [
          expect.objectContaining({
            id: -42,
            name: "Roving AO",
            mapStatus: "event-instance",
            aoName: "Roving AO",
          }),
        ],
      }),
    );
  });

  it("does not duplicate a series event already represented at the same location", () => {
    const locationMarkers: SparseF3Marker[] = [
      makeMarker({
        id: 10,
        events: [makeEvent({ id: 55, name: "Home Event" })],
      }),
    ];

    mergeUpcomingInstancesIntoMarkers({
      locationMarkers,
      upcomingInstancesData: [
        {
          id: 42,
          seriesId: 55,
          locationId: 10,
          startDate: "2026-05-01",
          startTime: "0530",
          seriesException: null,
          name: "Home Event",
          lat: 35.2,
          lon: -80.8,
          aoName: "Home AO",
          aoLogo: "home.png",
          fullAddress: "456 Park Rd",
          eventTypes: [{ id: 1, name: "Beatdown" }],
        },
      ],
    });

    expect(locationMarkers).toHaveLength(1);
    expect(locationMarkers[0]?.events).toHaveLength(1);
    expect(locationMarkers[0]?.events[0]?.id).toBe(55);
  });

  it("adds a series instance marker when the instance is at a different location", () => {
    const locationMarkers: SparseF3Marker[] = [
      makeMarker({
        id: 1,
        aoName: "Home AO",
        events: [makeEvent({ id: 55, name: "Home Event" })],
      }),
    ];

    mergeUpcomingInstancesIntoMarkers({
      locationMarkers,
      upcomingInstancesData: [
        {
          id: 77,
          seriesId: 55,
          locationId: 2,
          startDate: "2026-05-02",
          startTime: "0600",
          seriesException: null,
          name: "Roving Event",
          lat: 35.4,
          lon: -80.9,
          aoName: "Home AO",
          aoLogo: null,
          fullAddress: "789 Field Rd",
          eventTypes: [{ id: 2, name: "Ruck" }],
        },
      ],
    });

    expect(locationMarkers).toHaveLength(2);
    expect(locationMarkers[1]).toEqual(
      expect.objectContaining({
        id: 2,
        events: [
          expect.objectContaining({
            id: -77,
            name: "Roving Event",
            startTime: "0600",
          }),
        ],
      }),
    );
  });

  it("adds a standalone instance (no seriesId) with event-instance status", () => {
    const locationMarkers: SparseF3Marker[] = [];

    mergeUpcomingInstancesIntoMarkers({
      locationMarkers,
      upcomingInstancesData: [
        {
          id: 99,
          seriesId: null,
          locationId: 20,
          startDate: "2026-06-15",
          startTime: "0700",
          seriesException: null,
          name: "Summer Convergence",
          lat: 34.0,
          lon: -81.0,
          aoName: "Convergence AO",
          aoLogo: "convergence.png",
          fullAddress: "100 Stadium Dr",
          eventTypes: [{ id: 3, name: "Convergence" }],
        },
      ],
    });

    expect(locationMarkers).toHaveLength(1);
    expect(locationMarkers[0]).toEqual(
      expect.objectContaining({
        id: 20,
        aoName: "Convergence AO",
        logo: "convergence.png",
        events: [
          expect.objectContaining({
            id: -99,
            name: "Summer Convergence",
            mapStatus: "event-instance",
            startTime: "0700",
            aoName: "Convergence AO",
          }),
        ],
      }),
    );
  });
});
