import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SELECTED_ITEM_DEBOUNCE_TIME_MS } from "@acme/shared/app/constants";

import type { DayOfWeek } from "@acme/shared/app/enums";

const h = vi.hoisted(() => ({
  query: vi.fn<(options: unknown) => Promise<unknown>>(),
  setSelectedItem: vi.fn(),
  events: Array<{ id: number; dayOfWeek: DayOfWeek | null }>(),
  mapEvent: { current: "idle" },
  selectedItem: {
    current: {},
  },
}));

vi.mock("~/orpc/react", () => ({
  getQueryClient: () => ({ query: h.query }),
  orpc: {
    map: {
      location: {
        locationWorkout: {
          queryOptions: (options: unknown) => ({ queryKey: options }),
        },
      },
    },
  },
}));
vi.mock("~/utils/store/map", () => ({
  mapStore: { use: { event: () => h.mapEvent.current } },
}));
vi.mock("~/utils/store/selected-item", () => ({
  setSelectedItem: h.setSelectedItem,
  selectedItemStore: { use: { hideSelectedItem: () => false } },
}));
vi.mock("~/app/_components/map/use-selected-item", () => ({
  useSelectedItem: () => h.selectedItem.current,
}));
vi.mock("~/app/_components/map/filtered-map-results-provider", () => ({
  useFilteredMapResults: () => ({
    filteredLocationMarkers: [
      { id: 2, events: [{ id: 8, dayOfWeek: "friday" }] },
      { id: 7, events: h.events },
    ],
  }),
}));

import SelectedItemWrapper from "~/app/_components/map/desktop-selected-item";

describe("SelectedItemWrapper (desktop)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    h.setSelectedItem.mockClear();
    h.query.mockReset().mockResolvedValue({});
    h.events = [
      { id: 3, dayOfWeek: "friday" },
      { id: 4, dayOfWeek: "friday" },
      { id: 5, dayOfWeek: "saturday" },
    ];
    h.mapEvent.current = "idle";
    h.selectedItem.current = {
      selectedLocation: { id: 7 },
      selectedEvent: {
        id: 3,
        name: "River Run",
        dayOfWeek: "friday",
        eventTypes: [],
      },
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows only the other Friday workout and opens the displayed workout on click", () => {
    render(<SelectedItemWrapper />);
    expect(screen.getByText("+1")).toBeVisible();
    expect(screen.getByText("more workout on Friday")).toBeVisible();
    fireEvent.click(screen.getByText("Click to see all"));
    expect(h.setSelectedItem).toHaveBeenCalledWith({
      locationId: 7,
      eventId: 3,
      showPanel: true,
    });
  });

  it("includes one-offs and updates the hint when filters narrow the results", () => {
    h.events.push({ id: -6, dayOfWeek: "friday" });
    const { rerender } = render(<SelectedItemWrapper />);
    expect(screen.getByText("+2")).toBeVisible();
    expect(screen.getByText("more workouts on Friday")).toBeVisible();

    h.events = [
      { id: 3, dayOfWeek: "friday" },
      { id: 5, dayOfWeek: "saturday" },
    ];
    rerender(<SelectedItemWrapper />);
    expect(screen.queryByText(/more workouts?/)).toBeNull();
    expect(screen.queryByText("Click to see all")).toBeNull();
    expect(screen.getByText("River Run")).toBeVisible();
  });

  it("does not advertise matches for a preview outside the filtered pin", () => {
    h.events = [
      { id: 4, dayOfWeek: "friday" },
      { id: 6, dayOfWeek: "friday" },
    ];
    render(<SelectedItemWrapper />);
    expect(screen.getByText("River Run")).toBeVisible();
    expect(screen.queryByText("Click to see all")).toBeNull();
  });

  it("keeps the preview without a hint when both workouts lack a weekday", () => {
    h.events = [
      { id: 3, dayOfWeek: null },
      { id: 4, dayOfWeek: null },
    ];
    h.selectedItem.current = {
      selectedLocation: { id: 7 },
      selectedEvent: {
        id: 3,
        name: "River Run",
        dayOfWeek: null,
        eventTypes: [],
      },
    };

    render(<SelectedItemWrapper />);
    expect(screen.getByText("River Run")).toBeVisible();
    expect(screen.queryByText("+1")).toBeNull();
    expect(screen.queryByText("Click to see all")).toBeNull();
  });

  it("prefetches the selected location's workouts and swallows prefetch errors", async () => {
    const failed = Promise.reject(new Error("offline"));
    const catchSpy = vi.spyOn(failed, "catch");
    h.query.mockReturnValue(failed);

    render(<SelectedItemWrapper />);

    expect(h.query).toHaveBeenCalledWith({
      queryKey: { input: { locationId: 7 } },
    });
    expect(catchSpy).toHaveBeenCalledOnce();
    await expect(catchSpy.mock.results[0]?.value).resolves.toBeUndefined();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SELECTED_ITEM_DEBOUNCE_TIME_MS);
    });
    expect(screen.getByText("River Run")).toBeInTheDocument();
  });

  it("neither prefetches nor renders while the map is moving", () => {
    h.mapEvent.current = "drag";

    render(<SelectedItemWrapper />);

    expect(h.query).not.toHaveBeenCalled();
    expect(screen.queryByText("River Run")).toBeNull();
  });
});
