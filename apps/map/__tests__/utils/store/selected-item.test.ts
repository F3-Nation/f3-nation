import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/orpc/react", () => ({
  getQueryData: vi.fn(),
  orpc: {
    map: { location: { eventsAndLocations: { queryKey: () => ["k"] } } },
  },
}));

import { appStore } from "~/utils/store/app";
import { filterStore } from "~/utils/store/filter";
import { modalStore, ModalType, openModal } from "~/utils/store/modal";
import {
  closePanel,
  selectedItemStore,
  setPanelLayout,
  setSelectedItem,
} from "~/utils/store/selected-item";

const modalTypes = () => modalStore.get("modals").map((m) => m.type);

describe("closePanel", () => {
  beforeEach(() => {
    modalStore.setState({ modals: [] });
    appStore.setState({ isMobileDeviceWidth: false });
  });

  it("opens the panel on the panel layout and drops its details modal on close", () => {
    setSelectedItem({ locationId: 4, eventId: 9, showPanel: true });
    expect(selectedItemStore.get("panelLocationId")).toBe(4);
    expect(selectedItemStore.get("panelEventId")).toBe(9);
    // The modal is opened for the mobile layout; the switcher hides it here.
    expect(modalTypes()).toContain(ModalType.WORKOUT_DETAILS);

    closePanel();

    expect(selectedItemStore.get("panelLocationId")).toBeNull();
    expect(selectedItemStore.get("panelEventId")).toBeNull();
    // A later resize to the mobile layout must not bring the workout back.
    expect(modalTypes()).not.toContain(ModalType.WORKOUT_DETAILS);
  });

  it("leaves other modals open", () => {
    openModal(ModalType.SETTINGS);
    closePanel();
    expect(modalTypes()).toEqual([ModalType.SETTINGS]);
  });
});

describe("setSelectedItem with Filters open", () => {
  beforeEach(() => {
    modalStore.setState({ modals: [] });
    filterStore.setState({ allFilters: true });
  });

  it("closes Filters so the picked workout's details show in the panel", () => {
    appStore.setState({ isMobileDeviceWidth: false });
    setSelectedItem({ locationId: 4, eventId: 9, showPanel: true });
    expect(selectedItemStore.get("panelLocationId")).toBe(4);
    expect(filterStore.get("allFilters")).toBe(false);
  });

  it("leaves Filters open on hover (no panel)", () => {
    appStore.setState({ isMobileDeviceWidth: false });
    setSelectedItem({ locationId: 4, eventId: 9, showPanel: false });
    expect(filterStore.get("allFilters")).toBe(true);
  });

  it("leaves the phone's Filters screen alone", () => {
    appStore.setState({ isMobileDeviceWidth: true });
    setSelectedItem({ locationId: 4, eventId: 9, showPanel: true });
    expect(filterStore.get("allFilters")).toBe(true);
  });
});

describe("setPanelLayout", () => {
  beforeEach(() => {
    modalStore.setState({ modals: [] });
    selectedItemStore.setState({ panelLocationId: null, panelEventId: null });
  });

  it("moves a workout open on the phone layout into the panel on widening", () => {
    setPanelLayout(true);
    setSelectedItem({ locationId: 4, eventId: 9, showPanel: true });
    expect(selectedItemStore.get("panelLocationId")).toBeNull();

    setPanelLayout(false);

    expect(appStore.get("isMobileDeviceWidth")).toBe(false);
    expect(selectedItemStore.get("panelLocationId")).toBe(4);
    expect(selectedItemStore.get("panelEventId")).toBe(9);
  });

  it("leaves the panel closed when no workout is open", () => {
    setPanelLayout(true);
    openModal(ModalType.SETTINGS);
    setPanelLayout(false);
    expect(selectedItemStore.get("panelLocationId")).toBeNull();
  });

  it("keeps the workout already in the panel", () => {
    setPanelLayout(false);
    setSelectedItem({ locationId: 4, eventId: 9, showPanel: true });
    openModal(ModalType.WORKOUT_DETAILS, { locationId: 6, eventId: 60 });
    setPanelLayout(false);
    expect(selectedItemStore.get("panelLocationId")).toBe(4);
    expect(selectedItemStore.get("panelEventId")).toBe(9);
  });

  it("sets the phone layout flag without touching the panel", () => {
    setPanelLayout(false);
    setSelectedItem({ locationId: 4, eventId: 9, showPanel: true });
    setPanelLayout(true);
    expect(appStore.get("isMobileDeviceWidth")).toBe(true);
    expect(modalTypes()).toContain(ModalType.WORKOUT_DETAILS);
  });
});
