import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const data: { current: unknown } = { current: undefined };
  const markers: { current: Record<number, { lat: number; lng: number }> } = {
    current: {},
  };
  const eventId: { current: number | null } = { current: null };
  const instances: { current: unknown[] } = { current: [] };
  const isError: { current: boolean } = { current: false };
  const queryCalls: { throwOnError?: unknown }[] = [];
  return { data, markers, eventId, instances, isError, queryCalls };
});

vi.mock("@vis.gl/react-google-maps", () => ({ useMap: () => null }));
vi.mock("~/orpc/react", () => ({
  orpc: {
    map: {
      location: {
        locationWorkout: { queryOptions: (options: unknown) => options },
      },
    },
  },
  useQuery: (options: { throwOnError?: unknown }) => {
    h.queryCalls.push(options);
    return { data: h.data.current, isError: h.isError.current, error: null };
  },
}));
vi.mock("~/utils/hooks/use-upcoming-instances", () => ({
  useUpcomingInstances: () => ({ instances: h.instances.current }),
}));
vi.mock("~/utils/store/map", () => ({
  mapStore: {
    use: {
      zoom: () => 15,
      modifiedLocationMarkers: () => h.markers.current,
    },
    get: () => undefined,
  },
}));
vi.mock("~/utils/store/selected-item", () => ({
  selectedItemStore: {
    use: { locationId: () => 7, eventId: () => h.eventId.current },
  },
}));

import { useSelectedItem } from "~/app/_components/map/use-selected-item";

describe("useSelectedItem", () => {
  beforeEach(() => {
    h.markers.current = {};
    h.eventId.current = null;
    h.instances.current = [];
    h.isError.current = false;
    h.queryCalls.length = 0;
  });

  it("opts the location lookup out of the app-wide throwOnError", () => {
    renderHook(() => useSelectedItem());

    expect(h.queryCalls.length).toBeGreaterThan(0);
    expect(h.queryCalls.every((call) => call.throwOnError === false)).toBe(
      true,
    );
  });

  it.each([9, -42])(
    "resolves monthly link %i only at its current venue",
    (id) => {
      h.data.current = { location: { id: 7, lat: 10, lon: 20, events: [] } };
      h.eventId.current = id;
      const dated = {
        id: 42,
        seriesId: 9,
        locationId: 7,
        cadence: "Monthly",
        startDate: "2026-11-26",
        seriesDescription: "Gate",
        name: "Ruck",
      };
      h.instances.current = [dated];
      const { result, rerender } = renderHook(() => useSelectedItem());
      expect(result.current.selectedEvent).toMatchObject({
        id: -42,
        description: "Gate",
        datedLabel: "Thu Nov 26",
      });
      h.instances.current = [{ ...dated, locationId: 8 }];
      rerender();
      expect(result.current.selectedEvent).toBeUndefined();
      expect(result.current.isUnavailable).toBe(true);
    },
  );

  it("flags a failed lookup so the mobile card can stop loading", () => {
    h.data.current = undefined;
    h.isError.current = true;

    const { result } = renderHook(() => useSelectedItem());

    expect(result.current.selectedLocation).toBeUndefined();
    expect(result.current.isUnavailable).toBe(true);
  });

  it("keeps a loaded location when a background refresh fails", () => {
    h.data.current = { location: { id: 7, lat: 10, lon: 20, events: [] } };
    h.isError.current = true;

    const { result } = renderHook(() => useSelectedItem());

    expect(result.current.isUnavailable).toBe(false);
    expect(result.current.selectedLocation?.id).toBe(7);
  });

  it("gives a one-off instance pin its description, and a series date none", () => {
    h.data.current = { location: { id: 7, lat: 10, lon: 20, events: [] } };
    const instance = (id: number, seriesId: number | null) => ({
      id,
      seriesId,
      locationId: 7,
      name: `Instance ${id}`,
      description: `Note ${id}`,
      startDate: "2026-11-26",
      startTime: "0700",
      endTime: "0800",
      seriesException: null,
      eventTypes: [],
      aoName: "Alpha AO",
      aoLogo: null,
    });
    h.instances.current = [instance(41, null), instance(42, 9)];

    h.eventId.current = -41;
    const { result, rerender } = renderHook(() => useSelectedItem());
    expect(result.current.selectedEvent?.description).toBe("Note 41");

    // A series date's note sits beside its change, not in the hover card's
    // description.
    h.eventId.current = -42;
    rerender();
    expect(result.current.selectedEvent?.description).toBeNull();
  });

  it("shows draft marker coordinates without writing them into cached data", () => {
    const cached = { id: 7, lat: 10, lon: 20, events: [] };
    h.data.current = { location: cached };

    const { result, rerender } = renderHook(() => useSelectedItem());
    expect(result.current.selectedLocation).toMatchObject({ lat: 10, lon: 20 });

    h.markers.current = { 7: { lat: 11, lng: 21 } };
    rerender();
    expect(result.current.selectedLocation).toMatchObject({ lat: 11, lon: 21 });
    expect(cached).toMatchObject({ lat: 10, lon: 20 });

    h.markers.current = {};
    rerender();
    expect(result.current.selectedLocation).toMatchObject({ lat: 10, lon: 20 });
    expect(cached).toMatchObject({ lat: 10, lon: 20 });
  });
});
