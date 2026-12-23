import { useEffect, useRef } from "react";

export const useUpdateEventSearchParams = (
  locationId: number | null,
  eventId: number | null,
) => {
  const lastLocationId = useRef<number | null>(null);
  const lastEventId = useRef<number | null>(null);

  useEffect(() => {
    if (locationId == null) return;

    if (
      lastLocationId.current === locationId &&
      lastEventId.current === eventId
    ) {
      return;
    }

    lastLocationId.current = locationId;
    lastEventId.current = eventId;

    const url = new URL(window.location.href);
    const params = url.searchParams;
    if (eventId != null) {
      params.set("eventId", eventId.toString());
    } else {
      params.delete("eventId");
    }
    params.set("locationId", locationId.toString());
    params.delete("lat");
    params.delete("lng");
    params.delete("lon");
    params.delete("zoom");

    // Opening and closing must both update the URL synchronously so a late
    // navigation cannot restore a workout the visitor already closed.
    window.history.replaceState(null, "", url);
  }, [locationId, eventId]);
};
