import { CLOSE_ZOOM, RERENDER_LOGS } from "~/map-constants";
import { useEffect, useMemo, useState } from "react";
import { useMap } from "@vis.gl/react-google-maps";
import debounce from "lodash/debounce";

import { useLocationWorkout } from "~/utils/hooks/use-location-workout";
import { dateToDayOfWeek } from "~/utils/date";
import { findNextExceptionNotice } from "~/utils/event-status-map";
import { useUpcomingInstances } from "~/utils/hooks/use-upcoming-instances";
import { formatTagDate } from "~/utils/status-tag";
import { instanceNotes } from "~/utils/instance-notes";
import { mapStore } from "~/utils/store/map";
import { selectedItemStore } from "~/utils/store/selected-item";

export const useSelectedItem = () => {
  RERENDER_LOGS && console.log("useSelectedItem rerender");
  const map = useMap();
  const bounds = map?.getBounds();
  const zoom = mapStore.use.zoom();
  const isClose = zoom >= CLOSE_ZOOM;
  const debounceAmount = isClose ? 0 : 300;
  const locationId = selectedItemStore.use.locationId();
  const eventId = selectedItemStore.use.eventId();
  const modifiedLocationMarkers = mapStore.use.modifiedLocationMarkers();
  const [debouncedLocationId, setDebouncedLocationId] = useState(locationId);
  // A failed lookup leaves selectedLocation undefined and sets isUnavailable,
  // so the mobile card can say so instead of loading forever.
  const { data, isError } = useLocationWorkout({
    locationId: debouncedLocationId ?? -1,
    enabled: typeof debouncedLocationId === "number",
  });

  const {
    instances: upcomingInstancesData,
    isUnavailable: instancesUnavailable,
  } = useUpcomingInstances();

  const selectedLocation = useMemo(() => {
    if (debouncedLocationId !== locationId) return undefined;

    const selectedLocation = data?.location;
    if (!selectedLocation) return undefined;

    const modifiedLocationMarker = modifiedLocationMarkers[selectedLocation.id];
    if (!modifiedLocationMarker) return selectedLocation;

    return {
      ...selectedLocation,
      lat: modifiedLocationMarker.lat,
      lon: modifiedLocationMarker.lng,
    };
  }, [debouncedLocationId, locationId, data, modifiedLocationMarkers]);

  const position = useMemo(() => {
    const ne = bounds?.getNorthEast();
    const sw = bounds?.getSouthWest();
    if (
      typeof selectedLocation?.lat !== "number" ||
      typeof selectedLocation.lon !== "number" ||
      !ne ||
      !sw ||
      // Outside of the bounds
      selectedLocation.lat > ne.lat() ||
      selectedLocation.lon > ne.lng() ||
      selectedLocation.lat < sw.lat() ||
      selectedLocation.lon < sw.lng()
    ) {
      return undefined;
    }
    const projection = mapStore.get("projection");

    const point = projection?.fromLatLngToContainerPixel({
      lat: selectedLocation.lat,
      lng: selectedLocation.lon,
    });
    return { x: point?.x, y: point?.y ?? 0 };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- zoom is not a dependency but we need to monitor its changes
  }, [selectedLocation?.lat, selectedLocation?.lon, map, zoom, bounds]);

  const selectedEvent = useMemo(() => {
    if (!selectedLocation) return undefined;
    if (eventId === null && selectedLocation.events.length) {
      return selectedLocation.events[0];
    }

    const realEvent = selectedLocation.events.find(
      (event) => event.id == eventId,
    );
    if (realEvent) return realEvent;

    const instance = upcomingInstancesData?.find(
      (i) =>
        i.locationId === selectedLocation.id &&
        (eventId != null && eventId < 0
          ? i.id === -eventId
          : i.cadence && (eventId === null || i.seriesId === eventId)),
    );
    if (instance) {
      return {
        id: -instance.id,
        datedLabel: instance.cadence
          ? `${instance.seriesException === "closed" ? "Closed " : ""}${formatTagDate(instance.startDate)}`
          : null,
        name: instance.name,
        dayOfWeek: dateToDayOfWeek(instance.startDate),
        startTime:
          instance.seriesException === "closed" ? null : instance.startTime,
        endTime:
          instance.seriesException === "closed" ? null : instance.endTime,
        description: instance.seriesDescription ?? instanceNotes(instance),
        eventTypes: instance.eventTypes,
        startDate: null,
        endDate: null,
        aoId: null,
        aoName: instance.aoName,
        aoLogo: instance.aoLogo,
        aoWebsite: null,
        recurrencePattern: null,
        recurrenceInterval: null,
        indexWithinInterval: null,
      };
    }

    return undefined;
  }, [selectedLocation, eventId, upcomingInstancesData]);

  // The hover card shows one schedule, so an upcoming change to it has to be
  // called out here — a reader who never opens the modal has no other chance to
  // see the real time.
  const nextException = useMemo(
    () => findNextExceptionNotice(selectedEvent, upcomingInstancesData),
    [selectedEvent, upcomingInstancesData],
  );

  // Create memoized debounced function
  const debouncedSetSelectedItem = useMemo(
    () =>
      debounce((locationId: number | null) => {
        setDebouncedLocationId(locationId);
      }, debounceAmount),
    [debounceAmount],
  );

  useEffect(() => {
    debouncedSetSelectedItem(locationId);
  }, [debouncedLocationId, locationId, debouncedSetSelectedItem]);

  // useEffect(() => {
  //   if (!selectedLocation || eventId !== null) return;

  //   const firstEvent = selectedLocation.events[0];
  //   if (!firstEvent) return;

  //   setSelectedItem({ eventId: firstEvent.id });
  // }, [eventId, selectedLocation]);

  // TODO: Styles need to be cleaned up a little and I need to come back as a perfectionist to make sure everything looks beautiful
  return {
    locationId,
    eventId,
    // Only a lookup with nothing to show is unavailable: a failed background
    // refresh keeps the location it already loaded on screen.
    scheduleFailed:
      debouncedLocationId === locationId &&
      !!selectedLocation &&
      !selectedEvent &&
      !!instancesUnavailable,
    isUnavailable:
      debouncedLocationId === locationId &&
      ((isError && data === undefined) ||
        data?.location === null ||
        (eventId != null &&
          !!selectedLocation &&
          !selectedEvent &&
          upcomingInstancesData != null)),
    selectedLocation,
    selectedEvent,
    nextException,
    pagePosition: position,
  };
};
