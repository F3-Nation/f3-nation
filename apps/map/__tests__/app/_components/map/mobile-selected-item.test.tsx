import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  state: {
    current: {},
  },
}));

vi.mock("~/utils/hooks/use-upcoming-instances", () => ({
  useUpcomingInstances: () => ({ isUnavailable: true }),
}));
vi.mock("~/app/_components/map/use-selected-item", () => ({
  useSelectedItem: () => h.state.current,
}));
vi.mock("~/app/_components/map/selected-item", () => ({
  SelectedItem: () => <div data-testid="selected-item" />,
}));
vi.mock("~/app/_components/map/selected-item-skeleton", () => ({
  SelectedItemSkeleton: () => <div data-testid="selected-item-skeleton" />,
}));

import { MobileSelectedItem } from "~/app/_components/map/mobile-selected-item";

const warningText = "Location not found or unavailable.";

describe("MobileSelectedItem", () => {
  beforeEach(() => {
    h.state.current = {
      selectedLocation: undefined,
      selectedEvent: undefined,
      nextException: undefined,
      locationId: 7,
      eventId: 3,
      isUnavailable: false,
    };
  });

  it("warns about the failed schedule instead of a missing location", () => {
    h.state.current = { ...h.state.current, scheduleFailed: true };
    render(<MobileSelectedItem />);
    expect(
      screen.getByText("Some workouts and schedule changes may be missing"),
    ).toBeTruthy();
    expect(screen.queryByText(warningText)).toBeNull();
  });
  it("says the location is unavailable instead of loading forever", () => {
    h.state.current = { ...h.state.current, isUnavailable: true };

    render(<MobileSelectedItem />);

    expect(screen.getByText(warningText)).toBeTruthy();
    expect(screen.queryByTestId("selected-item-skeleton")).toBeNull();
    expect(screen.queryByTestId("selected-item")).toBeNull();
  });

  it("shows the skeleton while the lookup is still loading", () => {
    render(<MobileSelectedItem />);

    expect(screen.getByTestId("selected-item-skeleton")).toBeTruthy();
    expect(screen.queryByText(warningText)).toBeNull();
  });
});
