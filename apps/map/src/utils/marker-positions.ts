import { toast } from "@acme/ui/toast";

import { client } from "~/orpc/client";
import { getQueryClient, orpc } from "~/orpc/react";
import { reportQueryError } from "./report-query-error";
import type { MarkerDraft } from "./store/map";
import { mapStore, markerDraftToastId } from "./store/map";

type Position = google.maps.LatLngLiteral;

// A form opened before the map refreshes must not resubmit the old position.
function updateLocationCache(locationId: number, { lat, lng }: Position) {
  const queryClient = getQueryClient();
  const queryKey = orpc.map.location.locationWorkout.queryKey({
    input: { locationId },
  });
  void queryClient.cancelQueries({ queryKey, exact: true });
  queryClient.setQueryData(queryKey, (data) =>
    data?.location
      ? { ...data, location: { ...data.location, lat, lon: lng } }
      : data,
  );
}

export function applyMarkerPosition(
  id: number,
  position: Position,
  draft?: MarkerDraft,
) {
  const saved = mapStore.get("savedLocationMarkers");
  const drafts = mapStore.get("modifiedLocationMarkers");
  // Every drag creates a distinct draft, even at identical coordinates.
  if (draft ? drafts[id] !== draft : !saved[id]) return;

  updateLocationCache(id, position);
  const remaining = { ...drafts };
  if (draft) delete remaining[id];
  mapStore.setState({
    modifiedLocationMarkers: remaining,
    savedLocationMarkers: { ...saved, [id]: position },
  });
  if (draft) toast.dismiss(markerDraftToastId(id));
}

async function readPosition(locationId: number, signal: AbortSignal) {
  const { location } = await client.map.location.locationWorkout(
    { locationId },
    { signal },
  );
  return location && { lat: location.lat, lng: location.lon };
}

// A map snapshot may be older than the save or may already include a
// subsequent edit. Only the uncached location read can distinguish the two.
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
      const live = await readPosition(id, signal);
      if (signal.aborted || live?.lat !== lat || live.lng !== lon) return;
      if (mapStore.get("savedLocationMarkers")[id] !== position) return;
      updateLocationCache(id, live);
    }
    const remaining = { ...mapStore.get("savedLocationMarkers") };
    delete remaining[id];
    mapStore.setState({ savedLocationMarkers: remaining });
  } catch (error) {
    if (!signal.aborted && error instanceof Error)
      reportQueryError(error, "map.marker_position.fetch_failed");
  }
}

// An admin may correct either coordinate. A change to the pin alone does
// not establish whether this submitter's request was approved.
export async function checkMarkerRequest(
  locationId: number,
  draft: MarkerDraft,
  signal: AbortSignal,
) {
  if (!draft.requestId) return;
  try {
    const status = await client.request.myLocationEditStatus(
      { id: draft.requestId, locationId },
      { signal },
    );
    signal.throwIfAborted();
    if (status === "approved") {
      const position = await readPosition(locationId, signal);
      if (position && !signal.aborted)
        applyMarkerPosition(locationId, position, draft);
      return;
    }
    if (status === "rejected") {
      const drafts = mapStore.get("modifiedLocationMarkers");
      if (drafts[locationId] === draft) {
        mapStore.setState({
          modifiedLocationMarkers: {
            ...drafts,
            [locationId]: { lat: draft.lat, lng: draft.lng },
          },
        });
      }
    }
  } catch (error) {
    if (!signal.aborted && error instanceof Error)
      reportQueryError(error, "map.marker_request.fetch_failed");
  }
}
