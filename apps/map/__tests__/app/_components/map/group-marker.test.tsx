import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  toast: { warning: vi.fn(), success: vi.fn() },
  groupMarkerClick: vi.fn(() => Promise.resolve()),
  panelLocationId: { current: null as number | null },
  selectedEventId: { current: null as number | null },
}));

vi.mock("@acme/ui/toast", () => ({ toast: h.toast }));
vi.mock("@vis.gl/react-google-maps", () => ({
  useMap: () => null,
  AdvancedMarker: ({
    children,
    onClick,
    onDragEnd,
  }: {
    children: ReactNode;
    onDragEnd?: (e: {
      stop: () => void;
      latLng: { lat: () => number; lng: () => number };
    }) => void;
    onClick?: (e: { stop: () => void }) => void;
  }) => (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div
      data-testid="marker"
      onDragEnd={() =>
        onDragEnd?.({
          stop: () => undefined,
          latLng: { lat: () => 35, lng: () => -80 },
        })
      }
      onClick={() => onClick?.({ stop: () => undefined })}
    >
      {children}
    </div>
  ),
  useAdvancedMarkerRef: () => [() => undefined, null],
}));
vi.mock("~/utils/actions/group-marker-click", () => ({
  groupMarkerClick: h.groupMarkerClick,
}));
vi.mock("~/utils/touch-device-provider", () => ({
  useTouchDevice: () => ({ isTouchDevice: false }),
}));
vi.mock("~/utils/store/selected-item", () => ({
  selectedItemStore: {
    use: {
      locationId: () => null,
      eventId: () => h.selectedEventId.current,
      panelLocationId: () => h.panelLocationId.current,
      panelEventId: () => null,
    },
  },
  setSelectedItem: vi.fn(),
  delayedDeselect: vi.fn(),
}));
vi.mock("~/app/_components/map/filtered-map-results-provider", () => ({
  useFilteredMapResults: () => ({
    filteredLocationMarkers: [
      {
        id: 5,
        lat: 34,
        lon: -81,
        aoName: "The Roost",
        // Days arrive out of week order, so the label must sort them.
        events: [
          {
            id: 2,
            dayOfWeek: "thursday",
            mapStatus: null,
            aoName: "The Roost",
          },
          { id: 3, dayOfWeek: "saturday", mapStatus: null, aoName: "Havoc" },
          { id: 1, dayOfWeek: "tuesday", mapStatus: null, aoName: "The Roost" },
          {
            id: 4,
            dayOfWeek: "thursday",
            mapStatus: "closed",
            aoName: "Havoc",
          },
        ],
      },
    ],
  }),
}));

vi.mock("~/utils/hooks/use-map-viewport", () => ({
  useMapViewport: () => ({ bbox: [-82, 33, -80, 35], zoom: 14 }),
}));

import { ClusteredMarkers } from "~/app/_components/marker-clusters/clustered-markers";
import { mapStore } from "~/utils/store/map";
import { FeatureMarker } from "~/app/_components/map/group-marker";

const renderMarker = (showDayLabels: boolean) =>
  render(
    <FeatureMarker
      featureId="5"
      position={{ lat: 34, lng: -81 }}
      showDayLabels={showDayLabels}
    />,
  );

describe("workout markers", () => {
  afterEach(() => {
    cleanup();
    mapStore.setState({ modifiedLocationMarkers: {} });
  });

  beforeEach(() => {
    h.groupMarkerClick.mockClear();
    h.panelLocationId.current = null;
    h.selectedEventId.current = null;
  });

  it("keeps a dismissible warning for the unsaved pin instead of confirming a save", () => {
    renderMarker(false);
    fireEvent.dragEnd(screen.getByTestId("marker"));
    expect(h.toast.success).not.toHaveBeenCalled();
    expect(h.toast.warning).toHaveBeenCalledWith(
      expect.stringMatching(/not saved/i),
      expect.objectContaining({
        id: "marker-draft-5",
        duration: Infinity,
        closeButton: true,
        description:
          'Select "Edit AO" → "Edit AO details" → "Update AO and Location" to submit the change.',
      }),
    );
  });

  it("assigns a new drag ID even if the pin lands at the same coordinates", () => {
    renderMarker(false);
    fireEvent.dragEnd(screen.getByTestId("marker"));
    const first = mapStore.get("modifiedLocationMarkers")[5];
    expect(first?.dragId).toBeTruthy();
    fireEvent.dragEnd(screen.getByTestId("marker"));
    const second = mapStore.get("modifiedLocationMarkers")[5];
    expect(second?.dragId).not.toBe(first?.dragId);
  });

  it("is a plain pin below the day-label zoom", () => {
    renderMarker(false);
    expect(screen.getByRole("img", { name: "The Roost" })).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();

    fireEvent.click(screen.getByTestId("marker"));
    expect(h.groupMarkerClick).toHaveBeenCalledWith({
      locationId: 5,
      eventId: 2,
    });
  });

  it("shows each workout day once, in week order, from the day-label zoom", () => {
    renderMarker(true);
    const days = screen.getAllByRole("button");
    expect(days.map((d) => d.textContent)).toEqual(["Tu", "Th", "Sa"]);
    // Thursday has a closed workout, so it takes the closed color.
    expect(days[1]?.className).toContain("bg-gray-500");
    expect(days[0]?.className).toContain("bg-primary");
  });

  it("opens the first workout on the day that was clicked", () => {
    renderMarker(true);
    fireEvent.click(screen.getByRole("button", { name: "Sa" }));
    expect(h.groupMarkerClick).toHaveBeenCalledWith({
      locationId: 5,
      eventId: 3,
    });
  });

  it("keeps the selected workout when its pin or day is clicked", () => {
    // Thursday's second workout is selected (hovered in the list).
    h.selectedEventId.current = 4;
    const { unmount } = renderMarker(false);
    fireEvent.click(screen.getByTestId("marker"));
    expect(h.groupMarkerClick).toHaveBeenLastCalledWith({
      locationId: 5,
      eventId: 4,
    });
    unmount();

    renderMarker(true);
    fireEvent.click(screen.getByRole("button", { name: "Th" }));
    expect(h.groupMarkerClick).toHaveBeenLastCalledWith({
      locationId: 5,
      eventId: 4,
    });
  });

  it("opens Thursday's first workout when another day's is selected", () => {
    h.selectedEventId.current = 3;
    renderMarker(true);
    fireEvent.click(screen.getByRole("button", { name: "Th" }));
    expect(h.groupMarkerClick).toHaveBeenLastCalledWith({
      locationId: 5,
      eventId: 2,
    });
  });

  it("renders weekday labels on the first linked view despite a remembered zoom of 2.9", () => {
    const previousZoom = mapStore.get("zoom");
    mapStore.setState({ zoom: 2.9 });
    try {
      render(<ClusteredMarkers />);
      expect(
        screen.getAllByRole("button").map((day) => day.textContent),
      ).toEqual(["Tu", "Th", "Sa"]);
    } finally {
      mapStore.setState({ zoom: previousZoom });
    }
  });
});
