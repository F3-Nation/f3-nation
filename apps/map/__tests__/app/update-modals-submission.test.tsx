import { CancelledError, QueryClient } from "@tanstack/react-query";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { applyMarkerPosition } from "~/utils/marker-positions";
import { openRequestModal } from "~/utils/open-request-modal";
import { modalStore, ModalType } from "~/utils/store/modal";
import type { DataType } from "~/utils/store/modal";
import { mapStore } from "~/utils/store/map";
import { renderWithProviders } from "../setup";
import {
  aoFields,
  base,
  eventFields,
  locationFields,
} from "../utils/request-schema-fixtures";

// --- Hoisted spies --------------------------------------------------------
const { stub, clientCalls, clientRequest, closeModal, toast, refresh } =
  vi.hoisted(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const calls: Record<string, ReturnType<typeof vi.fn<any>>> = {};
    return {
      stub: (name: string) => () => <div data-testid={name} />,
      clientCalls: calls,
      // Lazily create + cache a resolved spy per `submit*` method so tests can
      // assert which one a modal invoked.
      clientRequest: new Proxy(
        {},
        {
          get: (_t, prop) => {
            const key = String(prop);
            calls[key] ??= vi.fn().mockResolvedValue({ status: "pending" });
            return calls[key];
          },
        },
      ),
      closeModal: vi.fn(),
      toast: { dismiss: vi.fn(), success: vi.fn(), error: vi.fn() },
      refresh: vi.fn(),
    };
  });

// Keep the real location inputs and SubmitSection to exercise edits and submission.
vi.mock("~/app/_components/forms/dev-debug-component", () => ({
  FormDebugData: stub("form-debug"),
  DevLoadTestData: stub("dev-load-test"),
}));
vi.mock("~/app/_components/forms/form-inputs/ao-details-form", () => ({
  AODetailsForm: stub("ao-details"),
}));
vi.mock("~/app/_components/forms/form-inputs/contact-details-form", () => ({
  ContactDetailsForm: stub("contact-details"),
}));
vi.mock("~/app/_components/forms/form-inputs/delete-ao-form", () => ({
  DeleteAoForm: stub("delete-ao"),
}));
vi.mock("~/app/_components/forms/form-inputs/delete-event-form", () => ({
  DeleteEventForm: stub("delete-event"),
}));
vi.mock("~/app/_components/forms/form-inputs/event-details-form", () => ({
  EventDetailsForm: stub("event-details"),
}));
vi.mock(
  "~/app/_components/forms/form-inputs/existing-location-picker-form",
  () => ({
    ExistingLocationPickerForm: stub("existing-location-picker"),
  }),
);
vi.mock("~/app/_components/forms/form-inputs/in-region-form", () => ({
  InRegionForm: stub("in-region"),
}));
vi.mock("~/app/_components/modal/country-select", () => ({
  CountrySelect: stub("country-select"),
}));
vi.mock("~/app/_components/forms/form-inputs/region-and-ao-selector", () => ({
  RegionAndAOSelector: stub("region-and-ao"),
}));
vi.mock("~/app/_components/forms/form-inputs/region-ao-event-selector", () => ({
  RegionAOEventSelector: stub("region-ao-event"),
}));
vi.mock("~/app/_components/forms/form-inputs/region-selector", () => ({
  RegionSelector: stub("region"),
}));

vi.mock("~/orpc/client", () => ({
  client: { request: clientRequest },
}));

// SubmitSection's data hooks – no permission check, no real mutation.
const cache = new QueryClient();
const locationKey = (id: number) => ["locationWorkout", id];
vi.mock("next-auth/react", () => ({
  getSession: () => Promise.resolve({ email: base.submittedBy }),
}));
vi.mock("~/orpc/react", () => ({
  getQueryClient: () => cache,
  getQueryData: (key: readonly unknown[]) => cache.getQueryData(key),
  useQuery: () => ({ data: { results: [] } }),
  useMutation: () => ({ mutateAsync: vi.fn() }),
  invalidateQueries: vi.fn(),
  orpc: {
    map: {
      location: {
        locationWorkout: {
          queryKey: ({ input }: { input: { locationId: number } }) =>
            locationKey(input.locationId),
        },
      },
    },
    request: {
      canEditRegions: { queryOptions: () => ({}) },
      rejectSubmission: { mutationOptions: () => ({}) },
    },
  },
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@acme/ui/toast", () => ({ toast }));

// Keep the real modal store but spy closeModal (called after a successful submit).
vi.mock("~/utils/store/modal", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, closeModal };
});

import { CreateAOAndLocationAndEventModal } from "~/app/_components/modal/update/create-ao-and-location-and-event-modal";
import { CreateEventModal } from "~/app/_components/modal/update/create-event-modal";
import { DeleteAoModal } from "~/app/_components/modal/update/delete-ao-modal";
import { DeleteEventModal } from "~/app/_components/modal/update/delete-event-modal";
import { EditAoAndLocationModal } from "~/app/_components/modal/update/edit-ao-and-location-modal";
import { EditEventModal } from "~/app/_components/modal/update/edit-event-modal";
import { MoveAOToDifferentLocationModal } from "~/app/_components/modal/update/move-ao-to-different-location-modal";
import { MoveAOToDifferentRegionModal } from "~/app/_components/modal/update/move-ao-to-different-region-modal";
import { MoveAOToNewLocationModal } from "~/app/_components/modal/update/move-ao-to-new-location-modal";
import { MoveEventToDifferentAoModal } from "~/app/_components/modal/update/move-event-to-different-ao-modal";
import { MoveEventToNewAoModal } from "~/app/_components/modal/update/move-event-to-new-ao-modal";
import { MoveEventToNewLocationModal } from "~/app/_components/modal/update/move-event-to-new-location-modal";

// Valid form data per modal (built from the shared schema fixtures) so
// react-hook-form's zod validation passes and the success path runs.
const cases: {
  name: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  Modal: (props: { data: any }) => React.JSX.Element;
  buttonText: string;
  clientMethod: string;
  data: Record<string, unknown>;
}[] = [
  {
    name: "CreateAOAndLocationAndEvent",
    Modal: CreateAOAndLocationAndEventModal,
    buttonText: "Create New Location, AO & Workout",
    clientMethod: "submitCreateAOAndLocationAndEventRequest",
    data: {
      ...base,
      ...eventFields,
      ...aoFields,
      ...locationFields,
      requestType: "create_ao_and_location_and_event",
    },
  },
  {
    name: "CreateEvent",
    Modal: CreateEventModal,
    buttonText: "Create New Event",
    clientMethod: "submitCreateEventRequest",
    data: {
      ...base,
      ...eventFields,
      requestType: "create_event",
      originalAoId: 30,
      originalLocationId: 10,
    },
  },
  {
    name: "DeleteAo",
    Modal: DeleteAoModal,
    buttonText: "Delete AO",
    clientMethod: "submitDeleteAORequest",
    data: { ...base, requestType: "delete_ao", originalAoId: 30 },
  },
  {
    name: "DeleteEvent",
    Modal: DeleteEventModal,
    buttonText: "Delete Event",
    clientMethod: "submitDeleteEventRequest",
    data: { ...base, requestType: "delete_event", originalEventId: 20 },
  },
  {
    name: "EditAoAndLocation",
    Modal: EditAoAndLocationModal,
    buttonText: "Update AO and Location",
    clientMethod: "submitEditAOAndLocationRequest",
    data: {
      ...base,
      ...aoFields,
      ...locationFields,
      requestType: "edit_ao_and_location",
      originalAoId: 30,
      originalLocationId: 10,
      currentValues: {},
    },
  },
  {
    name: "EditEvent",
    Modal: EditEventModal,
    buttonText: "Edit Workout Details",
    clientMethod: "submitEditEventRequest",
    data: {
      ...base,
      requestType: "edit_event",
      originalEventId: 20,
      currentValues: {},
    },
  },
  {
    name: "MoveAOToDifferentLocation",
    Modal: MoveAOToDifferentLocationModal,
    buttonText: "Move AO to Different Location",
    clientMethod: "submitMoveAOToDifferentLocationRequest",
    data: {
      ...base,
      requestType: "move_ao_to_different_location",
      originalAoId: 30,
      originalLocationId: 10,
      newLocationId: 11,
    },
  },
  {
    name: "MoveAOToDifferentRegion",
    Modal: MoveAOToDifferentRegionModal,
    buttonText: "Move AO to Different Region",
    clientMethod: "submitMoveAOToDifferentRegionRequest",
    data: {
      ...base,
      requestType: "move_ao_to_different_region",
      newRegionId: 6,
      originalAoId: 30,
    },
  },
  {
    name: "MoveAOToNewLocation",
    Modal: MoveAOToNewLocationModal,
    buttonText: "Move AO to New Location",
    clientMethod: "submitMoveAOToNewLocationRequest",
    data: {
      ...base,
      ...locationFields,
      requestType: "move_ao_to_new_location",
      originalAoId: 30,
      originalLocationId: 10,
      currentValues: {},
    },
  },
  {
    name: "MoveEventToDifferentAo",
    Modal: MoveEventToDifferentAoModal,
    buttonText: "Move Event to Different AO",
    clientMethod: "submitMoveEventToDifferentAoRequest",
    data: {
      ...base,
      requestType: "move_event_to_different_ao",
      originalEventId: 20,
      originalAoId: 30,
      newAoId: 31,
    },
  },
  {
    name: "MoveEventToNewAo",
    Modal: MoveEventToNewAoModal,
    buttonText: "Move Event to New AO",
    clientMethod: "submitMoveEventToNewAoRequest",
    data: {
      ...base,
      ...eventFields,
      ...aoFields,
      ...locationFields,
      requestType: "move_event_to_new_ao",
      originalEventId: 20,
      originalAoId: 30,
      originalLocationId: 10,
      newLocationId: 11,
    },
  },
  {
    name: "MoveEventToNewLocation",
    Modal: MoveEventToNewLocationModal,
    buttonText: "Move Event to New Location",
    clientMethod: "submitMoveEventToNewLocationRequest",
    data: {
      ...base,
      ...locationFields,
      requestType: "move_event_to_new_location",
      originalEventId: 20,
      originalLocationId: 10,
      currentValues: {},
    },
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  Object.keys(clientCalls).forEach((k) => delete clientCalls[k]);
});

describe("update modal submission", () => {
  it.each(cases)(
    "$name submits valid data via the correct client method",
    async ({ Modal, buttonText, clientMethod, data }) => {
      renderWithProviders(<Modal data={data} />);

      fireEvent.click(screen.getByRole("button", { name: buttonText }));

      await waitFor(() => expect(clientCalls[clientMethod]).toHaveBeenCalled());

      // Submitted with the request type echoed back, then success feedback shown.
      expect(clientCalls[clientMethod]).toHaveBeenCalledWith(
        expect.objectContaining({ requestType: data.requestType }),
      );
      expect(toast.success).toHaveBeenCalled();
      expect(closeModal).toHaveBeenCalled();
    },
  );

  it("submits a workout edit whose location has a short stored address", async () => {
    const stored = { locationAddress: "123", locationZip: "1" };
    const data = {
      ...base,
      ...eventFields,
      ...aoFields,
      ...locationFields,
      ...stored,
      requestType: "edit_event" as const,
      originalEventId: 20,
      currentValues: {},
    };
    renderWithProviders(<EditEventModal data={data} />);

    fireEvent.click(
      screen.getByRole("button", { name: "Edit Workout Details" }),
    );

    await waitFor(() =>
      expect(clientCalls.submitEditEventRequest).toHaveBeenCalledWith(
        expect.objectContaining(stored),
      ),
    );
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe("marker draft notice", () => {
  const draft = { lat: 35.5, lng: -80.5, dragId: "first" };
  const other = { lat: 38, lng: -82, dragId: "other" };
  const submit = vi.fn();

  beforeEach(() => {
    mapStore.setState({ modifiedLocationMarkers: { 10: draft, 11: other } });
    cache.setQueryData(locationKey(10), {
      location: {
        id: 10,
        regionId: 5,
        lat: 31,
        lon: -79,
        events: [{ id: 20, ...aoFields, eventTypes: [] }],
        ...locationFields,
      },
    });
    clientCalls.submitEditAOAndLocationRequest = submit;
  });

  afterEach(() => {
    cache.clear();
    modalStore.setState({ modals: [] });
    mapStore.setState({
      modifiedLocationMarkers: {},
      savedLocationMarkers: {},
    });
  });

  async function openEditor() {
    await openRequestModal({
      type: "edit_ao_and_location",
      locationId: 10,
      aoId: 30,
      eventId: 20,
    });
    const modal = modalStore.get("modals").at(-1);
    expect(modal?.type).toBe(ModalType.EDIT_AO_AND_LOCATION);
    return modal?.data as DataType[ModalType.EDIT_AO_AND_LOCATION];
  }

  const save = () =>
    fireEvent.click(
      screen.getByRole("button", { name: "Update AO and Location" }),
    );

  it.each([35.5, 36])(
    "keeps the approved latitude %s on the map and in the next edit",
    async (lat) => {
      submit.mockResolvedValue({ status: "approved" });
      renderWithProviders(<EditAoAndLocationModal data={await openEditor()} />);
      const input = screen.getByDisplayValue("35.5");
      if (lat !== draft.lat)
        fireEvent.change(input, { target: { value: String(lat) } });
      save();
      await waitFor(() => expect(closeModal).toHaveBeenCalled());
      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({ locationLat: lat, locationLng: draft.lng }),
      );
      expect(mapStore.get("modifiedLocationMarkers")).toEqual({ 11: other });
      expect(toast.dismiss).toHaveBeenCalledWith("marker-draft-10");
      expect(await openEditor()).toMatchObject({
        locationLat: lat,
        locationLng: draft.lng,
      });
      expect(mapStore.get("savedLocationMarkers")[10]).toEqual({
        lat,
        lng: draft.lng,
      });
    },
  );

  it("prevents an in-flight location read from reverting the next submission", async () => {
    const queryKey = locationKey(10);
    const stale = cache.getQueryData(queryKey);
    let finishRead!: () => void;
    const oldRead = new Promise((resolve) => {
      finishRead = () => resolve(stale);
    });
    const fetching = cache
      .query({ queryKey, queryFn: () => oldRead })
      .catch((error: unknown) => {
        expect(error).toBeInstanceOf(CancelledError);
      });

    submit.mockResolvedValue({ status: "approved" });
    applyMarkerPosition(10, { lat: draft.lat, lng: draft.lng }, draft);
    finishRead();
    await fetching;

    renderWithProviders(<EditAoAndLocationModal data={await openEditor()} />);
    save();
    await waitFor(() => expect(closeModal).toHaveBeenCalled());
    expect(submit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        locationLat: draft.lat,
        locationLng: draft.lng,
      }),
    );
    expect(toast.dismiss).toHaveBeenCalledTimes(1);
  });

  it("links a pending request to the submitted draft only", async () => {
    submit.mockResolvedValue({
      status: "pending",
      updateRequest: { id: "request-10" },
    });
    renderWithProviders(<EditAoAndLocationModal data={await openEditor()} />);
    save();
    await waitFor(() => expect(closeModal).toHaveBeenCalled());
    expect(mapStore.get("modifiedLocationMarkers")).toEqual({
      10: { ...draft, requestId: "request-10" },
      11: other,
    });
    expect(toast.dismiss).not.toHaveBeenCalled();
  });

  it.each(["rejected", "offline"])(
    "keeps the draft when the request is %s",
    async (status) => {
      if (status === "offline") submit.mockRejectedValue(new Error("Offline"));
      else submit.mockResolvedValue({ status });
      renderWithProviders(<EditAoAndLocationModal data={await openEditor()} />);
      save();
      await waitFor(() => expect(toast.error).toHaveBeenCalled());
      expect(submit).toHaveBeenCalled();
      expect(toast.dismiss).not.toHaveBeenCalled();
      expect(mapStore.get("modifiedLocationMarkers")[10]).toEqual(draft);
      expect(mapStore.get("savedLocationMarkers")).toEqual({});
    },
  );

  it.each([
    ["rejected", "approved"],
    ["rejected", "pending"],
    ["approved", "approved"],
    ["approved", "pending"],
  ])(
    "tracks the open form when a prior request is %s before a new %s response",
    async (previous, status) => {
      const queued = { ...draft, requestId: "previous" };
      mapStore.setState({ modifiedLocationMarkers: { 10: queued, 11: other } });
      submit.mockResolvedValue({ status, updateRequest: { id: "next" } });
      renderWithProviders(<EditAoAndLocationModal data={await openEditor()} />);
      // The status poll settles without a new drag while the editor is open.
      if (previous === "approved") {
        mapStore.setState({
          modifiedLocationMarkers: { 11: other },
          savedLocationMarkers: { 10: { lat: 36, lng: -81 } },
        });
      } else {
        mapStore.setState({
          modifiedLocationMarkers: { 10: { ...draft }, 11: other },
        });
      }
      fireEvent.change(screen.getByDisplayValue("35.5"), {
        target: { value: "36.5" },
      });
      save();
      await waitFor(() => expect(closeModal).toHaveBeenCalled());
      if (status === "approved") {
        expect(mapStore.get("modifiedLocationMarkers")).toEqual({ 11: other });
        expect(mapStore.get("savedLocationMarkers")[10]).toEqual({
          lat: 36.5,
          lng: draft.lng,
        });
        expect(toast.dismiss).toHaveBeenCalledWith("marker-draft-10");
      } else {
        expect(mapStore.get("modifiedLocationMarkers")).toEqual({
          10: { ...draft, requestId: "next" },
          11: other,
        });
        expect(toast.dismiss).not.toHaveBeenCalled();
      }
    },
  );

  it("updates a saved pin on a second edit without another drag", async () => {
    submit.mockResolvedValue({ status: "approved" });
    const first = renderWithProviders(
      <EditAoAndLocationModal data={await openEditor()} />,
    );
    save();
    await waitFor(() => expect(closeModal).toHaveBeenCalled());
    first.unmount();

    renderWithProviders(<EditAoAndLocationModal data={await openEditor()} />);
    fireEvent.change(screen.getByDisplayValue("35.5"), {
      target: { value: "36.5" },
    });
    save();
    await waitFor(() => expect(closeModal).toHaveBeenCalledTimes(2));
    expect(mapStore.get("savedLocationMarkers")[10]).toEqual({
      lat: 36.5,
      lng: -80.5,
    });
    expect(await openEditor()).toMatchObject({ locationLat: 36.5 });
  });

  it("does not create a saved position for a normal edit without a marker move", async () => {
    mapStore.setState({ modifiedLocationMarkers: { 11: other } });
    submit.mockResolvedValue({ status: "approved" });
    renderWithProviders(<EditAoAndLocationModal data={await openEditor()} />);
    save();
    await waitFor(() => expect(closeModal).toHaveBeenCalled());
    expect(mapStore.get("savedLocationMarkers")).toEqual({});
    expect(toast.dismiss).not.toHaveBeenCalled();
  });

  it.each([
    { status: "approved", lat: 36, lng: -81 },
    { status: "approved", lat: draft.lat, lng: draft.lng },
    { status: "pending", lat: 36, lng: -81 },
    { status: "pending", lat: draft.lat, lng: draft.lng },
  ])(
    "keeps a newer drag to $lat, $lng while a $status response is in flight",
    async ({ status, lat, lng }) => {
      const newer = { lat, lng, dragId: "newer" };
      let finish!: () => void;
      const response = new Promise((resolve) => {
        finish = () => resolve({ status, updateRequest: { id: "request-10" } });
      });
      submit.mockReturnValue(response);
      renderWithProviders(<EditAoAndLocationModal data={await openEditor()} />);
      save();
      await waitFor(() => expect(submit).toHaveBeenCalled());
      mapStore.setState({ modifiedLocationMarkers: { 10: newer, 11: other } });
      finish();
      await waitFor(() => expect(closeModal).toHaveBeenCalled());
      expect(mapStore.get("modifiedLocationMarkers")).toEqual({
        10: newer,
        11: other,
      });
      expect(toast.dismiss).not.toHaveBeenCalled();
    },
  );
});
