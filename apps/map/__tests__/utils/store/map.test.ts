import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_CENTER } from "@acme/shared/app/constants";

import { DEFAULT_ZOOM } from "~/map-constants";

const defaultView = {
  center: { lat: DEFAULT_CENTER[0], lng: DEFAULT_CENTER[1] },
  zoom: DEFAULT_ZOOM,
};

/** Loads a fresh store, which restores the saved view as it is created. */
const loadViewFrom = async (saved: string) => {
  localStorage.setItem("map-store", saved);
  vi.resetModules();
  const { mapStore } = await import("~/utils/store/map");
  const { center, zoom } = mapStore.getState();
  return { center, zoom };
};

const savedState = (state: unknown) => JSON.stringify({ state, version: 2 });

describe("mapStore saved view", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("restores a valid saved view and keeps the rest of the state", async () => {
    const view = { center: { lat: 35.2271, lng: -80.8431 }, zoom: 13.5 };
    localStorage.setItem("map-store", savedState({ ...view, tiles: "hybrid" }));
    vi.resetModules();
    const { mapStore } = await import("~/utils/store/map");

    expect(mapStore.getState()).toMatchObject({
      ...view,
      tiles: "street",
      loaded: false,
    });
  });

  it("restores a view saved at zero coordinates and zoom", async () => {
    const view = { center: { lat: 0, lng: 0 }, zoom: 0 };

    expect(await loadViewFrom(savedState(view))).toEqual(view);
  });

  it.each([
    ["a null center", { center: null, zoom: 13 }],
    ["no center", { zoom: 13 }],
    ["a missing latitude", { center: { lng: -80.8 }, zoom: 13 }],
    ["a missing longitude", { center: { lat: 35.2 }, zoom: 13 }],
    ["a text latitude", { center: { lat: "35.2", lng: -80.8 }, zoom: 13 }],
    ["a null longitude", { center: { lat: 35.2, lng: null }, zoom: 13 }],
    ["a null zoom", { center: { lat: 35.2, lng: -80.8 }, zoom: null }],
    ["a text zoom", { center: { lat: 35.2, lng: -80.8 }, zoom: "13" }],
    ["a center that is not an object", { center: "35.2,-80.8", zoom: 13 }],
  ])("opens at the default view when it holds %s", async (_name, state) => {
    expect(await loadViewFrom(savedState(state))).toEqual(defaultView);
  });
});
