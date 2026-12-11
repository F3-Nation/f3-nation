import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("~/orpc/react", () => ({
  useQuery: () => ({ data: undefined }),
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
  useEditableEventId: () => null,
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
