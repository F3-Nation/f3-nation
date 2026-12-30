"use client";

import { SELECTED_ITEM_DEBOUNCE_TIME_MS } from "~/map-constants";
import { useEffect, useMemo, useState } from "react";
import cloneDeep from "lodash/cloneDeep";
import debounce from "lodash/debounce";

import { Z_INDEX } from "@acme/shared/app/constants";
import { cn } from "@acme/ui";

import { getQueryClient, orpc } from "~/orpc/react";
import { mapStore } from "~/utils/store/map";
import { selectedItemStore } from "~/utils/store/selected-item";
import { useFilteredMapResults } from "./filtered-map-results-provider";
import { SelectedItem } from "./selected-item";
import { useSelectedItem } from "./use-selected-item";

const SelectedItemWrapper = () => {
  const hideSelectedItem = selectedItemStore.use.hideSelectedItem();
  const mapEvent = mapStore.use.event();
  const { filteredLocationMarkers } = useFilteredMapResults();
  const selectedItem = useSelectedItem();

  const [debouncedSelectedItem, setDebouncedSelectedItem] = useState<
    typeof selectedItem | undefined
  >(selectedItem);

  // Clear the stored item when it should no longer be displayed.
  if (
    (mapEvent !== "idle" || selectedItem.selectedLocation?.id == null) &&
    debouncedSelectedItem !== undefined
  ) {
    setDebouncedSelectedItem(undefined);
  }

  const debouncedSetSelectedItem = useMemo(
    () =>
      debounce((newPosition: typeof selectedItem) => {
        setDebouncedSelectedItem(cloneDeep(newPosition));
      }, SELECTED_ITEM_DEBOUNCE_TIME_MS),
    [],
  );

  useEffect(() => {
    if (mapEvent !== "idle" || selectedItem.selectedLocation?.id == null) {
      return;
    }

    if (typeof selectedItem.selectedLocation.id === "number") {
      void getQueryClient()
        .query(
          orpc.map.location.locationWorkout.queryOptions({
            input: { locationId: selectedItem.selectedLocation.id },
          }),
        )
        .catch(() => undefined);
    }

    debouncedSetSelectedItem(selectedItem);

    return () => {
      debouncedSetSelectedItem.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- selectedItem object doesn't change but the properties do
  }, [
    selectedItem.selectedLocation,
    selectedItem.selectedEvent,
    selectedItem.nextException,
    debouncedSetSelectedItem,
    mapEvent,
  ]);

  if (
    !debouncedSelectedItem?.selectedLocation ||
    !debouncedSelectedItem.selectedEvent ||
    mapEvent !== "idle"
  ) {
    return null;
  }

  const { selectedLocation, selectedEvent } = debouncedSelectedItem;
  const sameDay = filteredLocationMarkers
    ?.find((marker) => marker.id === selectedLocation.id)
    ?.events.filter((event) => event.dayOfWeek === selectedEvent.dayOfWeek);

  return (
    <div
      className={cn("absolute hidden md:block", {
        "md:hidden": hideSelectedItem,
      })}
      style={{
        zIndex: Z_INDEX.SELECTED_ITEM_CONTAINER_DESKTOP,
        top: debouncedSelectedItem.pagePosition?.y,
        left: debouncedSelectedItem.pagePosition?.x,
        transform: "translate(-50%, 5px)",
      }}
    >
      <SelectedItem
        device="desktop"
        selectedLocation={selectedLocation}
        selectedEvent={selectedEvent}
        additionalWorkouts={
          sameDay?.some((event) => event.id === selectedEvent.id)
            ? sameDay.length - 1
            : 0
        }
        nextException={debouncedSelectedItem.nextException}
        hideCloseButton
      />
    </div>
  );
};

export default SelectedItemWrapper;
