import { isApiUnavailableError } from "@acme/shared/common/api-availability";
import { toast } from "@acme/ui/toast";

import { client } from "~/orpc/client";
import { getQueryClient, invalidateQueries, orpc } from "~/orpc/react";
import { reportQueryError } from "./report-query-error";
import type { MarkerDraft } from "./store/map";
import { mapStore, markerDraftToastId } from "./store/map";
import type { F3Marker } from "./types";

type Position = google.maps.LatLngLiteral;

// Direct submissions return no location. A live read also carries the
// reviewer's changes to the address, AO and workouts.
function updateLocationCache(
  locationId: number,
  position: Position | null,
  live?: F3Marker,
) {
  const queryClient = getQueryClient();
  const queryKey = orpc.map.location.locationWorkout.queryKey({
    input: { locationId },
  });
  void queryClient.cancelQueries({ queryKey, exact: true });
  if (live) {
    queryClient.setQueryData(queryKey, live);
  } else if (position) {
    queryClient.setQueryData(queryKey, (data) =>
      data?.location
        ? {
            ...data,
            location: {
              ...data.location,
              lat: position.lat,
              lon: position.lng,
            },
          }
        : data,
    );
  }
}

export function applyMarkerPosition(
  id: number,
  position: Position | null,
  draft?: MarkerDraft,
  live?: F3Marker,
) {
  const saved = mapStore.get("savedLocationMarkers");
  const drafts = mapStore.get("modifiedLocationMarkers");
  const current = drafts[id];
  // A status change can replace or retire the draft while the form is open.
  // Only a new drag supersedes that form's position.
  if (current && current.dragId !== draft?.dragId) return;
  if (!current && !saved[id] && !draft?.requestId) return;

  updateLocationCache(id, position, live);
  const remaining = { ...drafts };
  delete remaining[id];
  const positions = { ...saved };
  if (position) positions[id] = position;
  else delete positions[id];
  mapStore.setState({
    modifiedLocationMarkers: remaining,
    savedLocationMarkers: positions,
  });
  if (draft) toast.dismiss(markerDraftToastId(id));
  if (!position) void invalidateQueries("map");
}

// The map dataset may lag behind a save or skip it entirely. Confirm a
// different position against the current location before releasing the pin.
export async function reconcileSavedMarker(
  id: number,
  position: Position,
  lat: number,
  lon: number,
  signal: AbortSignal,
) {
  if (mapStore.get("savedLocationMarkers")[id] !== position) return;
  try {
    if (position.lat !== lat || position.lng !== lon) {
      const live = await client.map.location.locationWorkout(
        { locationId: id },
        { signal },
      );
      if (
        signal.aborted ||
        live.location?.lat !== lat ||
        live.location.lon !== lon
      )
        return;
      if (mapStore.get("savedLocationMarkers")[id] !== position) return;
      updateLocationCache(id, null, live);
    }
    const remaining = { ...mapStore.get("savedLocationMarkers") };
    delete remaining[id];
    mapStore.setState({ savedLocationMarkers: remaining });
  } catch (error) {
    if (
      !signal.aborted &&
      error instanceof Error &&
      !isApiUnavailableError(error)
    )
      reportQueryError(error, "map.marker_position.fetch_failed");
  }
}

// A later submission can belong to the same drag. Its request ID also has
// to match before a background check can settle it.
function isCurrentRequest(locationId: number, draft: MarkerDraft) {
  const current = mapStore.get("modifiedLocationMarkers")[locationId];
  return (
    current?.dragId === draft.dragId && current.requestId === draft.requestId
  );
}

async function checkMarkerRequest(
  locationId: number,
  draft: MarkerDraft,
  signal: AbortSignal,
) {
  if (!draft.requestId) return;
  const status = await client.request.myLocationEditStatus(
    { id: draft.requestId, locationId },
    { signal },
  );
  signal.throwIfAborted();
  if (!isCurrentRequest(locationId, draft)) return;
  if (status === "approved") {
    const live = await client.map.location.locationWorkout(
      { locationId },
      { signal },
    );
    if (signal.aborted || !isCurrentRequest(locationId, draft)) return;
    const location = live.location;
    applyMarkerPosition(
      locationId,
      location && { lat: location.lat, lng: location.lon },
      draft,
      live,
    );
  } else if (status === "rejected" || status === null) {
    const { lat, lng, dragId } = draft;
    mapStore.setState({
      modifiedLocationMarkers: {
        ...mapStore.get("modifiedLocationMarkers"),
        [locationId]: { lat, lng, dragId },
      },
    });
  }
}

export interface MarkerRetry {
  delay: number;
  retryAt: number;
  reported: boolean;
}

const POLL_MS = 60_000;
const MAX_DELAY_MS = 15 * POLL_MS;

// Keep retry state across map refreshes so they cannot restart a failed
// request every minute. Other pins keep their own schedule.
export function watchMarkerRequest(
  locationId: number,
  draft: MarkerDraft,
  retry: MarkerRetry,
) {
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout>;
  async function poll() {
    if (!document.hidden) {
      try {
        await checkMarkerRequest(locationId, draft, signal);
        if (signal.aborted || !isCurrentRequest(locationId, draft)) return;
        retry.delay = POLL_MS;
        retry.retryAt = 0;
      } catch (error) {
        if (signal.aborted || !isCurrentRequest(locationId, draft)) return;
        if (
          !retry.reported &&
          error instanceof Error &&
          !isApiUnavailableError(error)
        ) {
          reportQueryError(error, "map.marker_request.fetch_failed");
          retry.reported = true;
        }
        retry.delay = Math.min((retry.delay || POLL_MS) * 2, MAX_DELAY_MS);
        retry.retryAt = Date.now() + retry.delay;
      }
    }
    timer = setTimeout(
      () => void poll(),
      Math.max(POLL_MS, retry.retryAt - Date.now()),
    );
  }
  const wait = retry.retryAt - Date.now();
  if (wait > 0) timer = setTimeout(() => void poll(), wait);
  else void poll();
  return () => {
    controller.abort();
    clearTimeout(timer);
  };
}
