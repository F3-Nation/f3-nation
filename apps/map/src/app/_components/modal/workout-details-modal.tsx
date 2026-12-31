import { Z_INDEX } from "@acme/shared/app/constants";
import { Dialog, DialogContent, DialogHeader } from "@acme/ui/dialog";

import type { DataType, ModalType } from "~/utils/store/modal";
import {
  editableSeries,
  useLocationWorkout,
} from "~/utils/hooks/use-location-workout";
import { appStore } from "~/utils/store/app";
import { closePanel, selectedItemStore } from "~/utils/store/selected-item";
import {
  formatTime,
  getShortDayOfWeek,
  LocationEditButtons,
  resolveAoId,
  useEditableEventId,
} from "../map/location-edit-buttons";
import { WorkoutDetailsContent } from "../workout/workout-details-content";

export const resolveModalEventId = ({
  dataEventId,
  selectedEventId,
  events,
  defaultEventId = events?.[0]?.id,
}: {
  defaultEventId?: number | null;
  dataEventId: unknown;
  selectedEventId: number | null;
  events: { id: number }[] | undefined;
}): number | null => {
  if (typeof dataEventId === "number") return dataEventId;
  if (selectedEventId != null && selectedEventId < 0) return selectedEventId;
  if (events?.some((e) => e.id === selectedEventId)) return selectedEventId;
  return defaultEventId ?? selectedEventId ?? null;
};

export const WorkoutDetailsModal = ({
  data,
}: {
  data: DataType[ModalType.WORKOUT_DETAILS];
}) => {
  const selectedLocationId = selectedItemStore.use.locationId();
  const selectedEventId = selectedItemStore.use.eventId();
  const mode = appStore.use.mode();
  const providedLocationId =
    typeof data.locationId === "number" ? data.locationId : -1;
  const locationId = selectedLocationId ?? providedLocationId;
  const { data: results } = useLocationWorkout({
    locationId,
    enabled: locationId >= 0,
  });
  const location = results?.location;
  const events = editableSeries(location);
  const modalEventId = resolveModalEventId({
    dataEventId: data.eventId,
    selectedEventId,
    events,
    defaultEventId:
      location?.events[0]?.id ??
      (location?.instanceOrgs[0] ? -location.instanceOrgs[0].instanceId : null),
  });
  const modalAOIds = events?.map((e) => e.aoId);

  const editableEventId = useEditableEventId({
    selectedEventId: modalEventId,
    events,
  });

  // Label the edit buttons with the event they actually act on, which for a
  // temporary change is the resolved parent series rather than the instance.
  const selectedEvent = events?.find((event) => event.id === editableEventId);
  const eventName = selectedEvent?.name ?? "Workout";
  const aoName = results?.location?.parentName ?? "AO";
  const aoId = resolveAoId({
    selectedEventAoId: selectedEvent?.aoId,
    eventAoIds: modalAOIds,
  });

  const showEditButtons = aoId != null;

  // Format time display
  const shortDayOfWeek = getShortDayOfWeek(selectedEvent?.dayOfWeek);
  const formattedTime = formatTime(selectedEvent?.startTime);
  const timeDisplay =
    shortDayOfWeek && formattedTime ? `${shortDayOfWeek} ${formattedTime}` : "";

  return (
    // closePanel drops this dialog and the panel's copy of the workout, which
    // stays set when the window narrows with a workout open; otherwise
    // widening again would bring back a workout already closed here.
    <Dialog open={true} onOpenChange={(open) => !open && closePanel()}>
      <DialogContent
        style={{ zIndex: Z_INDEX.WORKOUT_DETAILS_MODAL }}
        className="mb-40 max-h-[85dvh] max-w-[95vw] overflow-y-auto rounded-lg px-4 sm:px-6"
      >
        <DialogHeader className="flex flex-row flex-wrap items-center justify-start gap-x-2">
          {/* Empty DialogHeader to maintain structure */}
        </DialogHeader>

        {/* Edit buttons - only in edit mode */}
        {mode === "edit" && locationId > 0 && showEditButtons && (
          <div className="mb-4">
            <LocationEditButtons
              locationId={locationId}
              eventId={editableEventId}
              aoId={aoId}
              aoName={aoName}
              eventName={eventName}
              timeDisplay={timeDisplay}
              eventCount={events?.length ?? 0}
            />
          </div>
        )}

        <WorkoutDetailsContent
          locationId={locationId}
          providedEventId={modalEventId}
        />

        <div className="h-2" />
        <div className="flex w-full flex-col justify-center gap-4">
          <button
            className="flex h-10 cursor-pointer flex-row items-center justify-center gap-2 rounded-full border border-input text-xs font-bold tracking-wider uppercase hover:bg-muted"
            onClick={closePanel}
          >
            Close
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
};
