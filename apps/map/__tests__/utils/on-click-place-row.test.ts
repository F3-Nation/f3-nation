/**
 * Picking a search result moves the map to a new place. On the panel layout
 * the details of a workout opened earlier fill the same panel as the nearby
 * list, so they must close, or the new place's list stays hidden behind them.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/orpc/react", () => ({
  getQueryData: vi.fn(),
  orpc: {
    map: { location: { eventsAndLocations: { queryKey: () => ["k"] } } },
  },
}));
vi.mock("~/utils/places-details", () => ({
  placesDetails: vi.fn(() => new Promise(() => undefined)),
}));
vi.mock("~/utils/set-view", () => ({ setView: vi.fn() }));

import { onClickPlaceRowF3Location } from "~/app/_components/map/place-row-f3-location";
import { onClickPlaceRowMap } from "~/utils/on-click-place-row-map";
import { appStore } from "~/utils/store/app";
import { modalStore } from "~/utils/store/modal";
import {
  selectedItemStore,
  setSelectedItem,
} from "~/utils/store/selected-item";

describe("picking a search result with a workout open", () => {
  beforeEach(() => {
    modalStore.setState({ modals: [] });
    appStore.setState({ isMobileDeviceWidth: false });
    setSelectedItem({ locationId: 4, eventId: 9, showPanel: true });
  });

  it("closes the details for a place", () => {
    expect(selectedItemStore.get("panelLocationId")).toBe(4);
    onClickPlaceRowMap({
      key: "geo-1",
      header: "Boone, NC",
      type: "geo",
      description: "Boone, NC, USA",
      destination: {
        id: "geo-1",
        lat: null,
        lng: null,
        item: null,
        placeId: "place-1",
      },
    });
    expect(selectedItemStore.get("panelLocationId")).toBeNull();
    expect(selectedItemStore.get("panelEventId")).toBeNull();
  });

  it("closes the details for another workout", () => {
    expect(selectedItemStore.get("panelLocationId")).toBe(4);
    onClickPlaceRowF3Location({
      key: "loc-7",
      header: "The Roost",
      type: "location",
      destination: {
        id: 7,
        lat: 35.2,
        lng: -80.8,
        logo: "",
        item: { eventId: 70, locationId: 7 },
        placeId: null,
        regionName: "Metro",
      },
    });
    expect(selectedItemStore.get("panelLocationId")).toBeNull();
    expect(selectedItemStore.get("panelEventId")).toBeNull();
  });
});
