/**
 * Opening a workout re-centers and re-sorts the nearby list while the details
 * hide it, and scrolling a hidden list does nothing. Coming back through the
 * "Nearby workouts" link must start the list at the top, where the workout
 * just opened now sits.
 */

import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const results = vi.hoisted(() => ({
  aoGroupedLocationMarkers: [],
  nearbyLocationCenter: { lat: 35.2, lng: -80.8, name: null },
}));
vi.mock("~/app/_components/map/filtered-map-results-provider", () => ({
  useFilteredMapResults: () => results,
}));
vi.mock("~/app/_components/map/with-love", () => ({ default: () => null }));

import { DesktopNearbyLocations } from "~/app/_components/map/desktop-nearby-locations";

describe("DesktopNearbyLocations", () => {
  const scrollTo = vi.fn();
  const original = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "scrollTo",
  );

  beforeEach(() => {
    scrollTo.mockClear();
    Object.defineProperty(Element.prototype, "scrollTo", {
      value: scrollTo,
      configurable: true,
      writable: true,
    });
  });
  afterEach(() => {
    if (original)
      Object.defineProperty(Element.prototype, "scrollTo", original);
    else Reflect.deleteProperty(Element.prototype, "scrollTo");
  });

  it("scrolls back to the top when the list shows again", () => {
    const { rerender } = render(<DesktopNearbyLocations hidden={false} />);
    rerender(<DesktopNearbyLocations hidden />);
    scrollTo.mockClear();

    rerender(<DesktopNearbyLocations hidden={false} />);

    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "instant" });
  });

  it("doesn't scroll while hidden", () => {
    const { rerender } = render(<DesktopNearbyLocations hidden={false} />);
    scrollTo.mockClear();
    rerender(<DesktopNearbyLocations hidden />);
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
