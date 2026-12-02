"use client";

import type { ReactNode } from "react";
import {
  createContext,
  Suspense,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useSearchParams } from "next/navigation";

import { DEFAULT_CENTER, DEFAULT_ZOOM } from "@acme/shared/app/constants";
import { safeParseFloat, safeParseInt } from "@acme/shared/common/functions";

import { getQueryData, orpc, useQuery } from "~/orpc/react";
import { setView } from "~/utils/set-view";
import { mapStore } from "~/utils/store/map";
import { getInitialZoom, parseZoomParam } from "~/utils/user-location-zoom";
import { setSelectedItem } from "~/utils/store/selected-item";

const InitialLocationContext = createContext<{
  initialCenter: google.maps.LatLngLiteral;
  initialZoom: number;
}>({
  initialCenter: {
    lat: DEFAULT_CENTER[0],
    lng: DEFAULT_CENTER[1],
  },
  initialZoom: DEFAULT_ZOOM,
});

export const InitialLocationProvider = (params: { children: ReactNode }) => {
  return (
    <Suspense>
      <SuspendedInitialLocationProvider {...params} />
    </Suspense>
  );
};

const SuspendedInitialLocationProvider = (params: { children: ReactNode }) => {
  const searchParams = useSearchParams();
  const queryLat = safeParseFloat(searchParams.get("lat"));
  const queryLon = safeParseFloat(
    searchParams.get("lon") ?? searchParams.get("lng"),
  );
  const queryZoom = parseZoomParam(searchParams.get("zoom"));
  const queryLocationId = safeParseInt(searchParams.get("locationId"));
  const queryEventId = safeParseInt(searchParams.get("eventId"));

  const [initialLocation] = useState(() => {
    const locationLatLng = getQueryData(
      orpc.map.location.eventsAndLocations.queryKey({
        input: undefined,
      }),
    )?.find((location) => location[0] === queryLocationId);

    const locLat = locationLatLng?.[3];
    const locLon = locationLatLng?.[4];

    const queryParamCenter =
      locLat != null && locLon != null
        ? { lat: locLat, lng: locLon }
        : queryLat != null && queryLon != null
          ? { lat: queryLat, lng: queryLon }
          : null;

    return {
      center: queryParamCenter ?? mapStore.get("center"),
      // A shared locationId is the intended center even before its coordinates
      // resolve below, so the first jump to the visitor's GPS must not win.
      didSetQueryParamLocation: !!queryParamCenter || queryLocationId != null,
      // eventsAndLocations only holds locations with recurring workouts, so a
      // standalone event's location can be missing from it (#1846).
      needsLocationLookup:
        !queryParamCenter && queryLocationId != null && queryLocationId >= 0,
      // Read once: the URL drops locationId when the panel closes.
      lookupLocationId: queryLocationId,
      zoom: getInitialZoom({
        queryZoom,
        hasQueryLocation:
          !!queryLocationId || (queryLat != null && queryLon != null),
        storedZoom: mapStore.get("zoom"),
      }),
    };
  });

  const hasSyncedInitialMapState = useRef(false);

  // Same query (and cache entry) the details panel uses, so this adds no
  // request: it covers every location a shared link can select.
  const { data: lookedUpLocation } = useQuery(
    orpc.map.location.locationWorkout.queryOptions({
      input: { locationId: initialLocation.lookupLocationId ?? -1 },
      enabled: initialLocation.needsLocationLookup,
    }),
  );
  const map = mapStore.use.map();
  const hasCenteredOnLookedUpLocation = useRef(false);

  useEffect(() => {
    if (!initialLocation.needsLocationLookup) return;
    if (hasCenteredOnLookedUpLocation.current) return;
    const location = lookedUpLocation?.location;
    // Wait for the map too: setView retries only once if it isn't ready.
    if (!location || !map) return;
    hasCenteredOnLookedUpLocation.current = true;
    setView({
      lat: location.lat,
      lng: location.lon,
      zoom: initialLocation.zoom,
      // Late data must not pull the map away from where the visitor went.
      options: { onlyIfNotMovedMap: true },
    });
  }, [initialLocation, lookedUpLocation, map]);

  // Sync the derived initial state into the external stores in an effect.
  // Writing to these stores during render updates other subscribed components
  // (e.g. the ancestor UserLocationProvider) mid-render, which React flags.
  useEffect(() => {
    // Once per mount: later URL changes mirror map state and must not re-select.
    if (hasSyncedInitialMapState.current) return;
    hasSyncedInitialMapState.current = true;

    mapStore.setState({
      didSetQueryParamLocation: initialLocation.didSetQueryParamLocation,
      nearbyLocationCenter: {
        ...initialLocation.center,
        name: "",
        type: "default",
      },
    });

    if (queryLocationId != null) {
      setSelectedItem({
        locationId: queryLocationId,
        eventId: queryEventId,
        showPanel: true,
      });
    }
  }, [initialLocation, queryLocationId, queryEventId]);

  return (
    <InitialLocationContext.Provider
      value={{
        initialCenter: initialLocation.center,
        initialZoom: initialLocation.zoom,
      }}
    >
      {params.children}
    </InitialLocationContext.Provider>
  );
};

export const useInitialLocation = () => {
  return useContext(InitialLocationContext);
};
