import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  const query: { data: unknown } = { data: undefined };
  return { query, edit: vi.fn(() => null) };
});
vi.mock("~/orpc/react", () => ({
  useQuery: () => ({ data: state.query.data }),
  getQueryData: vi.fn(),
  orpc: {
    map: {
      location: {
        locationWorkout: { queryOptions: () => ({}) },
        eventsAndLocations: { queryKey: () => ["k"] },
      },
    },
  },
}));
vi.mock("~/app/_components/workout/workout-details-content", () => ({
  WorkoutDetailsContent: () => null,
}));
vi.mock("~/app/_components/map/location-edit-buttons", () => ({
  formatTime: () => "",
  getShortDayOfWeek: () => "",
  LocationEditButtons: () => null,
  resolveAoId: () => null,
  useEditableEventId: state.edit,
}));

import { DesktopLocationPanelContent } from "~/app/_components/map/desktop-location-panel-content";
import { selectedItemStore } from "~/utils/store/selected-item";

describe("DesktopLocationPanelContent", () => {
  it("names the back link by its visible label and closes the panel", () => {
    selectedItemStore.setState({ panelLocationId: 4, panelEventId: 9 });
    render(<DesktopLocationPanelContent />);

    // Speech-input users say the words they see.
    fireEvent.click(screen.getByRole("button", { name: /nearby workouts/i }));

    expect(selectedItemStore.get("panelLocationId")).toBeNull();
  });
});

it("uses the first displayed date as the edit target on a location-only link", () => {
  selectedItemStore.setState({ panelLocationId: 4, panelEventId: null });
  state.query.data = {
    location: {
      events: [],
      datedSeries: [{ id: 12 }],
      instanceOrgs: [{ instanceId: 42 }],
    },
  };
  render(<DesktopLocationPanelContent />);
  expect(state.edit).toHaveBeenLastCalledWith({
    selectedEventId: -42,
    events: [{ id: 12 }],
  });
  state.query.data = undefined;
});
