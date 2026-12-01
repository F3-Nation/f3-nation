import { ZustandStore } from "@acme/shared/common/classes";
import { isDevelopment } from "@acme/shared/common/constants";

import type { RouterOutputs } from "~/orpc/types";
import { getQueryData, orpc } from "~/orpc/react";
import { appStore } from "./app";
import { filterStore } from "./filter";
import type { DataType } from "./modal";
import { closeModal, modalStore, ModalType, openModal } from "./modal";

// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
export type SelectedItemStore = {
  locationId: number | null;
  eventId: number | null;
  hideSelectedItem: boolean;
  panelLocationId: number | null;
  panelEventId: number | null;
  isEditDragging: boolean;
  pendingDeselectId: number;
};

// TODO Rename to hoveredItemStore
export const selectedItemStore = new ZustandStore<SelectedItemStore>({
  initialState: {
    locationId: null,
    eventId: null,
    hideSelectedItem: false,
    panelLocationId: null,
    panelEventId: null,
    isEditDragging: false,
    pendingDeselectId: 0,
  },
  persistOptions: {
    name: "selected-item-store",
    persistedKeys: [],
    version: 1,
    getStorage: () => localStorage,
  },
});

// Used to prevent deselecting the item when the user is dragging the map
const incrementPendingDeselectId = () => {
  selectedItemStore.setState({
    pendingDeselectId: selectedItemStore.getState().pendingDeselectId + 1,
  });
};

export const clearSelectedItem = () => {
  if (isDevelopment) {
    const stackTrace = new Error().stack;
    const callerInfo =
      stackTrace?.split("\n")[2]?.trim().split("/").slice(-1)[0] ??
      "Unknown caller";
    console.log("clearSelectedItem called by:", callerInfo);
  }
  selectedItemStore.setState({
    locationId: null,
    eventId: null,
    // Don't clear pagePosition so we can reuse it
  });
};

/**
 * if a value is undefined then ignore it
 * null means set it to null
 * number means set it to the number
 */
export const setSelectedItem = (item: {
  locationId?: number | null;
  eventId?: number | null;
  showPanel: boolean;
}) => {
  incrementPendingDeselectId();
  // Get caller information from stack trace
  if (isDevelopment) {
    const stackTrace = new Error().stack;
    const callerInfo =
      stackTrace?.split("\n")[2]?.trim().split("/").slice(-1)[0] ??
      "Unknown caller";
    console.log("setSelectedItem called by:", callerInfo, "with params:", item);
  }

  const currentSelectedItemStore = selectedItemStore.getState();
  const currentLocationId = currentSelectedItemStore.locationId;
  const currentEventId = currentSelectedItemStore.eventId;

  const isMobileDeviceWidth = appStore.get("isMobileDeviceWidth");
  const newSelectedItemStore: Partial<SelectedItemStore> = {
    hideSelectedItem: false,
  };

  // Can be null or a value | undefined means use the current value
  newSelectedItemStore.locationId =
    item.locationId === undefined ? currentLocationId : item.locationId;
  newSelectedItemStore.eventId =
    item.eventId === undefined ? currentEventId : item.eventId;

  // Update selected item always
  if (
    newSelectedItemStore.locationId !== null &&
    newSelectedItemStore.eventId == null
  ) {
    const dataArray = getQueryData<
      RouterOutputs["map"]["location"]["eventsAndLocations"]
    >(
      orpc.map.location.eventsAndLocations.queryKey({
        input: undefined,
      }),
    )?.find((location) => location[0] === item.locationId);
    const events = dataArray?.[6];
    newSelectedItemStore.eventId = events?.[0]?.[0] ?? null;
  }

  if (isMobileDeviceWidth) {
    // on mobile width always have panelIds as null
    newSelectedItemStore.panelLocationId = null;
    newSelectedItemStore.panelEventId = null;
  } else if (item.showPanel) {
    // on desktop show panel if showPanel is true
    newSelectedItemStore.hideSelectedItem = true;
    newSelectedItemStore.panelLocationId = newSelectedItemStore.locationId;
    newSelectedItemStore.panelEventId = newSelectedItemStore.eventId;
    // The panel shows Filters in place of the details, so a row or pin
    // clicked while Filters is open would seem to do nothing. Filters apply
    // as they're picked, so closing them loses nothing.
    if (filterStore.get("allFilters")) {
      filterStore.setState({ allFilters: false });
    }
  }

  selectedItemStore.setState(newSelectedItemStore);

  if (item.showPanel) {
    openModal(ModalType.WORKOUT_DETAILS, {
      locationId: item.locationId,
      eventId: item.eventId,
    });
  }
};

export const closePanel = () => {
  selectedItemStore.setState({
    panelLocationId: null,
    panelEventId: null,
  });
  // setSelectedItem also opens the details modal for the mobile layout, where
  // the panel doesn't exist. Drop it with the panel so resizing below the
  // panel breakpoint can't bring back a workout the visitor already closed.
  if (
    modalStore
      .get("modals")
      .some((modal) => modal.type === ModalType.WORKOUT_DETAILS)
  ) {
    closeModal(undefined, ModalType.WORKOUT_DETAILS);
  }
};

/**
 * Records whether the window is on the phone layout. The phone layout shows a
 * workout in the details modal, which `ModalSwitcher` doesn't draw on the
 * panel layout, so on widening (a phone turned sideways) the open workout
 * moves into the panel instead of disappearing.
 */
export const setPanelLayout = (isMobileDeviceWidth: boolean) => {
  appStore.setState({ isMobileDeviceWidth });
  if (isMobileDeviceWidth || selectedItemStore.get("panelLocationId") != null) {
    return;
  }
  const details = modalStore
    .get("modals")
    .find((modal) => modal.type === ModalType.WORKOUT_DETAILS)?.data as
    DataType[ModalType.WORKOUT_DETAILS] | undefined;
  if (details?.locationId == null) return;
  selectedItemStore.setState({
    hideSelectedItem: true,
    panelLocationId: details.locationId,
    panelEventId: details.eventId ?? null,
  });
};

export const delayedDeselect = () => {
  const currentSelectedItem = selectedItemStore.getState();
  const currentPendingDeselectId = selectedItemStore.get("pendingDeselectId");
  setTimeout(() => {
    const selectedItem = selectedItemStore.getState();
    if (
      currentSelectedItem.locationId === selectedItem.locationId &&
      currentSelectedItem.eventId === selectedItem.eventId &&
      currentPendingDeselectId === selectedItemStore.get("pendingDeselectId")
    ) {
      setSelectedItem({
        locationId: null,
        eventId: null,
        showPanel: false,
      });
    }
  }, 500);
};
