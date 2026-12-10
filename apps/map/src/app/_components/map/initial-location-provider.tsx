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

import {
  DEFAULT_CENTER,
  DEFAULT_ZOOM,
  USER_LOCATION_ZOOM,
} from "@acme/shared/app/constants";
import { isApiUnavailableError } from "@acme/shared/common/api-availability";
import { safeParseFloat, safeParseInt } from "@acme/shared/common/functions";

import { getQueryData, orpc, useQuery } from "~/orpc/react";
import {
  clearQueryErrorReport,
  reportQueryError,
} from "~/utils/report-query-error";
import { setView } from "~/utils/set-view";
import { mapStore } from "~/utils/store/map";
import { setSelectedItem } from "~/utils/store/selected-item";
import { getInitialZoom, parseZoomParam } from "~/utils/user-location-zoom";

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

    // eventsAndLocations only holds locations with recurring workouts, so a
    // standalone event's location can be missing from it.
    const needsLocationLookup =
      !queryParamCenter && queryLocationId != null && queryLocationId >= 0;
    // The link's zoom: street level unless the URL sets one.
    const linkZoom = getInitialZoom({
      queryZoom,
      hasQueryLocation:
        !!queryLocationId || (queryLat != null && queryLon != null),
      storedZoom: mapStore.get("zoom"),
    });

    return {
      center: queryParamCenter ?? mapStore.get("center"),
      // A location still being looked up is the intended center, so the first
      // jump to the visitor's GPS must not win while it resolves.
      didSetQueryParamLocation: !!queryParamCenter || needsLocationLookup,
      needsLocationLookup,
      // Read once: the URL drops locationId when the panel closes.
      lookupLocationId: queryLocationId,
      linkZoom,
      // The GPS first jump's zoom, read before the map rewrites `zoom`.
      gpsZoom: queryZoom ?? USER_LOCATION_ZOOM,
      // Until the lookup centers the map, don't zoom the remembered center
      // (another city) to street level.
      zoom: needsLocationLookup
        ? getInitialZoom({
            queryZoom,
            hasQueryLocation: false,
            storedZoom: mapStore.get("zoom"),
          })
        : linkZoom,
    };
  });

  const hasSyncedInitialMapState = useRef(false);

  // Same query (and cache entry) the details panel uses, so this adds no
  // request: it covers every location a shared link can select. A failure
  // has its own fallback, so it must not throw into the global error page
  // and replace the map. Skipping that throw also skips its error capture.
  const {
    data: lookedUpLocation,
    isError: lookupFailed,
    isSuccess: lookupSucceeded,
    error: lookupError,
  } = useQuery(
    orpc.map.location.locationWorkout.queryOptions({
      input: { locationId: initialLocation.lookupLocationId ?? -1 },
      enabled: initialLocation.needsLocationLookup,
      throwOnError: false,
    }),
  );
  const map = mapStore.use.map();
  const hasCenteredOnLookedUpLocation = useRef(false);

  const lookupReportKey = `map.location_workout.fetch_failed:${initialLocation.lookupLocationId}`;

  useEffect(() => {
    reportQueryError(
      lookupError,
      "map.location_workout.fetch_failed",
      lookupReportKey,
    );
  }, [lookupError, lookupReportKey]);

  useEffect(() => {
    if (lookupSucceeded) clearQueryErrorReport(lookupReportKey);
  }, [lookupSucceeded, lookupReportKey]);

  // Sync the derived initial state into the external stores in an effect.
  // Writing to these stores during render updates other subscribed components
  // (e.g. the ancestor UserLocationProvider) mid-render, which React flags.
  // Declared before the lookup effect: when the map and a cached lookup both
  // exist at mount, this write has to land first or the lookup's center is
  // overwritten in the same commit.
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

  useEffect(() => {
    if (!initialLocation.needsLocationLookup) return;
    if (hasCenteredOnLookedUpLocation.current) return;
    const location = lookedUpLocation?.location;
    // Wait for the map too: setView retries only once if it isn't ready.
    if (!map) return;

    if (location) {
      // Latch only a final answer. An outage can succeed on refetch; latching
      // the failure would leave the map on the remembered city.
      hasCenteredOnLookedUpLocation.current = true;
      setView({
        lat: location.lat,
        lng: location.lon,
        zoom: initialLocation.linkZoom,
        // Late data must not pull the map away from where the visitor went.
        options: { onlyIfNotMovedMap: true },
      });
      return;
    }

    // Still waiting on the request. An outage is retried by the banner, so
    // the link keeps the camera until a location comes back. Jumping to GPS
    // would mark the map moved and that recovery could not take it back.
    // Any other failure, a rate limit included, has nothing left to retry
    // it, so holding the camera would leave the map on the remembered city.
    if (!lookupFailed && lookedUpLocation === undefined) return;
    if (lookupFailed && isApiUnavailableError(lookupError)) return;

    // Confirmed miss, or an exhausted error nothing retries. Hand the camera
    // to the GPS first jump. A miss will not start returning a location, so
    // it is final. An error is not: a later success can still center if
    // the visitor has not moved. If GPS resolved while the lookup was in
    // flight, it already stood down, so make that jump here.
    if (!lookupFailed) {
      hasCenteredOnLookedUpLocation.current = true;
    }
    mapStore.setState({ didSetQueryParamLocation: false });
    const gps = mapStore.get("userGpsLocation");
    if (gps) {
      setView({
        lat: gps.latitude,
        lng: gps.longitude,
        zoom: initialLocation.gpsZoom,
        options: { onlyIfNotMovedMap: true },
      });
    }
  }, [initialLocation, lookedUpLocation, lookupError, lookupFailed, map]);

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
