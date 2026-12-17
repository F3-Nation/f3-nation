/**
 * The phone layout shows a workout in this dialog while the panel ids can
 * still hold it from the panel layout (a window narrowed with a workout
 * open). Closing the dialog must clear both, or widening the window again
 * brings back a workout the visitor already closed.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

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

import { WorkoutDetailsModal } from "~/app/_components/modal/workout-details-modal";
import { appStore } from "~/utils/store/app";
import { modalStore, ModalType } from "~/utils/store/modal";
import {
  selectedItemStore,
  setPanelLayout,
  setSelectedItem,
} from "~/utils/store/selected-item";

describe("WorkoutDetailsModal", () => {
  beforeEach(() => {
    modalStore.setState({ modals: [] });
    // A workout opened on the panel layout, then the window narrowed.
    appStore.setState({ isMobileDeviceWidth: false });
    setSelectedItem({ locationId: 4, eventId: 9, showPanel: true });
    setPanelLayout(true);
  });

  it.each([
    [
      "the Close buttons",
      () => {
        // The dialog's corner X and the Close button at the bottom.
        const buttons = screen.getAllByRole("button", { name: "Close" });
        expect(buttons).toHaveLength(2);
        fireEvent.click(buttons[1]!);
      },
    ],
    [
      "the corner X",
      () =>
        fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]!),
    ],
    [
      "Escape",
      () =>
        fireEvent.keyDown(document.activeElement ?? document.body, {
          key: "Escape",
        }),
    ],
  ])("closing with %s also closes the panel's copy", (_how, close) => {
    render(<WorkoutDetailsModal data={{ locationId: 4, eventId: 9 }} />);

    close();

    expect(
      modalStore
        .get("modals")
        .some((m) => m.type === ModalType.WORKOUT_DETAILS),
    ).toBe(false);
    expect(selectedItemStore.get("panelLocationId")).toBeNull();
    setPanelLayout(false);
    expect(selectedItemStore.get("panelLocationId")).toBeNull();
  });
});
