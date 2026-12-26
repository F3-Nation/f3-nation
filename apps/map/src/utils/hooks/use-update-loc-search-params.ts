import { useEffect, useRef } from "react";

import { mapStore } from "../store/map";
import { modalStore, ModalType } from "../store/modal";
import { selectedItemStore } from "../store/selected-item";

export const useUpdateLocSearchParams = () => {
  const center = mapStore.use.center();
  const zoom = mapStore.use.zoom();
  const panelLocationId = selectedItemStore.use.panelLocationId();
  const panelEventId = selectedItemStore.use.panelEventId();
  const workoutOpen = modalStore.use
    .modals()
    .some((modal) => modal.type === ModalType.WORKOUT_DETAILS);
  const lastView = useRef<{ center: typeof center; zoom: number } | null>({
    center,
    zoom,
  });

  useEffect(() => {
    if (workoutOpen || panelLocationId != null || panelEventId != null) {
      lastView.current = null;
      return;
    }

    if (
      center.lat === lastView.current?.center.lat &&
      center.lng === lastView.current.center.lng &&
      zoom === lastView.current.zoom
    ) {
      return;
    }
    lastView.current = { center, zoom };

    const url = new URL(window.location.href);
    const params = url.searchParams;

    // Shared links may use lon, which takes precedence over lng on load.
    params.delete("lon");
    params.set("lat", center.lat.toFixed(6));
    params.set("lng", center.lng.toFixed(6));
    params.set("zoom", zoom.toString());

    params.delete("eventId");
    params.delete("locationId");

    // Panning and zooming only change the share link. A router navigation
    // can reload the document if its server request fails.
    window.history.replaceState(null, "", url);
  }, [center, panelEventId, panelLocationId, workoutOpen, zoom]);
};
