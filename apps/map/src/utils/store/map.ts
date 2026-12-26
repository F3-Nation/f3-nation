import { DEFAULT_ZOOM } from "~/map-constants";
import { DEFAULT_CENTER } from "@acme/shared/app/constants";
import { ZustandStore } from "@acme/shared/common/classes";

export type MarkerDraft = google.maps.LatLngLiteral & {
  dragId: string;
  requestId?: string;
};

type NearbyLocationCenterType =
  "self" | "search" | "manual-update" | "default" | "click" | "random";

const initialState = {
  // selectedItem: null as (GroupedMapData & WorkoutData) | null,
  zoom: DEFAULT_ZOOM,
  userGpsLocation: null as { latitude: number; longitude: number } | null,
  userGpsLocationStatus: "idle" as "loading" | "success" | "error" | "idle",
  userGpsLocationPermissions: "prompt" as PermissionState,

  userInitialIpLocation: null as {
    latitude: number;
    longitude: number;
  } | null,
  // bounds: null as google.maps.LatLngBoundsLiteral | null,
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
  center: {
    lat: DEFAULT_CENTER[0],
    lng: DEFAULT_CENTER[1],
  } as google.maps.LatLngLiteral,
  map: null as google.maps.Map | null,
  projection: null as google.maps.MapCanvasProjection | null,
  // This is updated in the map listener on pan and is used to convert latlng to container point - definitely a hack
  placeResultArea: null as string | null,
  placeResultLocation: null as google.maps.LatLngLiteral | null,
  updateLocation: null as google.maps.LatLngLiteral | null,
  nearbyLocationCenter: null as {
    lat: google.maps.LatLngLiteral["lat"];
    lng: google.maps.LatLngLiteral["lng"];
    name: string | null;
    type: NearbyLocationCenterType;
  } | null,
  modifiedLocationMarkers: {} as Record<number, MarkerDraft>,
  // Approved positions still waiting for the map dataset to catch up.
  savedLocationMarkers: {} as Record<number, google.maps.LatLngLiteral>,
  tiles: "street" as "street" | "hybrid",
  event: "idle" as "idle" | "drag" | "zoom",
  tilesLoaded: false,
  showDebug: false,
  loaded: false,
  hasMovedMap: false,
  // This allows us to be precise with zoom level when clicking on a cluster
  fractionalZoom: false,
  hasTriedInitialShowUserLocation: false,
  didSetQueryParamLocation: false,
};

interface SavedView {
  center: google.maps.LatLngLiteral;
  zoom: number;
}

const isSavedView = (value: unknown): value is SavedView => {
  const view = value as {
    center?: { lat?: unknown; lng?: unknown } | null;
    zoom?: unknown;
  } | null;
  return (
    Number.isFinite(view?.center?.lat) &&
    Number.isFinite(view?.center?.lng) &&
    Number.isFinite(view?.zoom)
  );
};

export const mapStore = new ZustandStore({
  initialState,
  persistOptions: {
    name: "map-store",
    version: 2,
    persistedKeys: ["center", "zoom"],
    getStorage: () => localStorage,
    // A damaged center crashes the page on render, and reloading would restore
    // it again. Center and zoom are one view, so drop both if either is bad.
    merge: (saved, current) =>
      isSavedView(saved)
        ? { ...current, center: saved.center, zoom: saved.zoom }
        : current,
    onRehydrateStorage: (state) => {
      console.log("onRehydrateStorage map", state);
    },
  },
});

export const markerDraftToastId = (locationId: number) =>
  `marker-draft-${locationId}`;
