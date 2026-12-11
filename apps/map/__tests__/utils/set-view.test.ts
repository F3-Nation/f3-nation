import { beforeEach, describe, expect, it, vi } from "vitest";

import { setView } from "~/utils/set-view";
import { mapStore } from "~/utils/store/map";
import { modalStore, ModalType } from "~/utils/store/modal";

describe("setView", () => {
  const map = { setZoom: vi.fn(), setCenter: vi.fn() };

  beforeEach(() => {
    map.setZoom.mockClear();
    map.setCenter.mockClear();
    mapStore.setState({
      map: map as unknown as google.maps.Map,
      zoom: 15,
      hasMovedMap: false,
    });
  });

  it("centers on the location as-is with workout details open", () => {
    // Details sit in the left panel beside the map, not over it, so the map
    // needs no sideways offset to keep the pin in view.
    modalStore.setState({
      modals: [
        {
          open: true,
          type: ModalType.WORKOUT_DETAILS,
          data: { locationId: 4, eventId: 9 },
        },
      ],
    });

    setView({ lat: 35.2, lng: -80.8 });

    expect(map.setCenter).toHaveBeenCalledWith({ lat: 35.2, lng: -80.8 });
    expect(mapStore.get("center")).toEqual({ lat: 35.2, lng: -80.8 });
    expect(mapStore.get("nearbyLocationCenter")).toMatchObject({
      lat: 35.2,
      lng: -80.8,
    });
  });
});
