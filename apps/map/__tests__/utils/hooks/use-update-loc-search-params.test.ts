import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { useUpdateLocSearchParams } from "~/utils/hooks/use-update-loc-search-params";

import {
  modalStore,
  openModal,
  closeModal,
  ModalType,
} from "~/utils/store/modal";

const state = vi.hoisted(() => ({
  center: { lat: 0, lng: 0 },
  zoom: 14,
  panel: null as number | null,
  event: null as number | null,
}));
vi.mock("~/utils/store/map", () => ({
  mapStore: { use: { center: () => state.center, zoom: () => state.zoom } },
}));
vi.mock("~/utils/store/selected-item", () => ({
  selectedItemStore: {
    use: {
      panelLocationId: () => state.panel,
      panelEventId: () => state.event,
    },
  },
}));
beforeEach(() => {
  state.center = { lat: 0, lng: 0 };
  modalStore.setState({ modals: [] });
  state.zoom = 14;
  state.panel = null;
  state.event = null;
  history.replaceState(null, "", "/?lat=0&lng=0&zoom=14&embed=1#map");
});

it("updates a zoom-only change in place without adding a history entry", () => {
  const length = history.length;
  const { rerender } = renderHook(useUpdateLocSearchParams);
  expect(location.search).toBe("?lat=0&lng=0&zoom=14&embed=1");
  state.zoom = 15;
  rerender();
  expect(location.search).toBe("?lat=0.000000&lng=0.000000&zoom=15&embed=1");
  state.zoom = 14;
  rerender();
  expect(location.search).toBe("?lat=0.000000&lng=0.000000&zoom=14&embed=1");
  expect(location.hash).toBe("#map");
  expect(history.length).toBe(length);
});

it("leaves an open workout link alone, then shares the latest view on close", () => {
  history.replaceState(null, "", "/?locationId=1&eventId=2&lon=8");
  state.panel = 1;
  const { rerender } = renderHook(useUpdateLocSearchParams);
  state.center = { lat: 12, lng: -50 };
  rerender();
  expect(location.search).toBe("?locationId=1&eventId=2&lon=8");
  state.event = 2;
  state.panel = null;
  rerender();
  expect(location.search).toBe("?locationId=1&eventId=2&lon=8");
  state.event = null;
  rerender();
  expect(location.search).toBe("?lat=12.000000&lng=-50.000000&zoom=14");
});

it("clears a workout link when the panel closes without moving the map", () => {
  history.replaceState(null, "", "/?locationId=1&eventId=2");
  state.panel = 1;
  state.event = 2;
  const { rerender } = renderHook(useUpdateLocSearchParams);
  expect(location.search).toBe("?locationId=1&eventId=2");
  state.panel = null;
  state.event = null;
  rerender();
  expect(location.search).toBe("?lat=0.000000&lng=0.000000&zoom=14");
});

it("updates a pan at the same zoom", () => {
  const { rerender } = renderHook(useUpdateLocSearchParams);
  state.center = { lat: 0, lng: 5 };
  rerender();
  expect(location.search).toBe("?lat=0.000000&lng=5.000000&zoom=14&embed=1");
  state.center = { lat: 3, lng: 5 };
  rerender();
  expect(location.search).toBe("?lat=3.000000&lng=5.000000&zoom=14&embed=1");
});

it("keeps a mobile workout link through zoom and pan until its modal closes", () => {
  history.replaceState(null, "", "/?locationId=1&eventId=2");
  openModal(ModalType.WORKOUT_DETAILS, { locationId: 1, eventId: 2 });
  openModal(ModalType.INFO);
  const { rerender, unmount } = renderHook(useUpdateLocSearchParams);
  state.zoom = 15;
  rerender();
  expect(location.search).toBe("?locationId=1&eventId=2");
  state.center = { lat: 1, lng: 5 };
  rerender();
  expect(location.search).toBe("?locationId=1&eventId=2");
  act(() => closeModal(false, ModalType.WORKOUT_DETAILS));
  expect(location.search).toBe("?lat=1.000000&lng=5.000000&zoom=15");
  unmount();
});
