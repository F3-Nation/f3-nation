import type * as locationHooks from "~/utils/hooks/use-location-workout";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { DesktopLocationPanelContent } from "~/app/_components/map/desktop-location-panel-content";
import { selectedItemStore } from "~/utils/store/selected-item";
import { openRequestModal } from "~/utils/open-request-modal";
import { UpdatePane } from "~/app/_components/map/update-pane";

vi.mock("~/app/_components/workout/workout-details-content", () => ({
  WorkoutDetailsContent: () => null,
}));
vi.mock("~/utils/hooks/use-upcoming-instances", () => ({
  useUpcomingInstances: () => ({ instances: [{ id: 42, seriesId: 2 }] }),
}));

vi.mock("~/utils/open-request-modal", () => ({ openRequestModal: vi.fn() }));
vi.mock("~/utils/store/app", () => ({
  appStore: { use: { mode: () => "edit" } },
}));
vi.mock("~/utils/hooks/use-location-workout", async (importOriginal) => ({
  ...(await importOriginal<typeof locationHooks>()),
  useLocationWorkout: () => ({
    data: {
      location: {
        id: 7,
        events: [],
        datedSeries: [{ id: 2, aoId: 20, name: "Monthly Ruck" }],
        instanceOrgs: [{ instanceId: 42 }],
        regionId: 30,
      },
    },
  }),
}));

it("moves a dated series with its actual AO", async () => {
  selectedItemStore.setState({ panelLocationId: 7, panelEventId: null });
  render(<DesktopLocationPanelContent />);
  fireEvent.pointerDown(screen.getByText(/Edit Workout:/), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(await screen.findByText(/Move to different AO/i));
  expect(openRequestModal).toHaveBeenCalledWith(
    expect.objectContaining({
      eventId: 2,
      meta: { newAoId: 20, newRegionId: 30 },
    }),
  );
});

vi.mock("@vis.gl/react-google-maps", () => ({
  AdvancedMarker: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("~/utils/store/map", () => ({
  mapStore: { use: { updateLocation: () => ({ lat: 35, lng: -80 }) } },
}));
vi.mock("~/app/_components/map/filtered-map-results-provider", () => ({
  useFilteredMapResults: () => ({
    locationOrderedLocationMarkers: [{ id: 7 }],
  }),
}));

it.each([
  ["Move existing AO here", "move_ao_to_new_location"],
  ["Move existing event here", "move_event_to_new_location"],
])("prefills the dated AO for %s", (label, type) => {
  render(<UpdatePane />);
  fireEvent.click(screen.getByText(label));
  expect(openRequestModal).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type,
      meta: { originalAoId: 20, originalRegionId: 30, originalLocationId: 7 },
    }),
  );
});
