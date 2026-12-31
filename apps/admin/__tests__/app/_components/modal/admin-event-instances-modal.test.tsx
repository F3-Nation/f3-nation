/**
 * Covers the logic that lives inside `AdminEventInstancesModal` rather than in
 * an extracted helper: the cross-field form validation, the reset-on-load
 * effect that converts stored `HHmm` times into the `HH:mm` the inputs expect,
 * the submit flow that trims and nulls optional fields before calling
 * `crupdate`, and the combobox `onSelect` handlers that keep region, AO,
 * location, series and event types in step as the admin picks them.
 *
 * A flipped inequality in the date/time comparisons, or a broken `length === 5`
 * guard that stops times from being compared at all, would otherwise ship with
 * nothing failing. So would a cross-field handler that leaves the form holding
 * a location in a region the instance no longer belongs to — the exact shape of
 * "move this workout to a different AO for one day".
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ORPCError } from "~/orpc/react";
import type * as ModalStore from "~/utils/store/modal";
import { closeModal, ModalType, openModal } from "~/utils/store/modal";
import AdminEventInstancesModal, {
  EventInstanceFormSchema,
  seriesExceptionOptions,
  seriesOptions,
} from "~/app/_components/modal/admin-event-instances-modal";

const { toastMock, crupdateMutateAsync, instanceState, refDataState } =
  vi.hoisted(() => ({
    toastMock: {
      success: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      warning: vi.fn(),
    },
    crupdateMutateAsync: vi.fn(),
    instanceState: { current: null as Record<string, unknown> | null },
    refDataState: {
      available: true,
      series: null as Record<string, unknown>[] | null,
      locations: null as Record<string, unknown>[] | null,
    },
  }));

/**
 * The reference data the comboboxes offer. Two regions, each with its own AOs
 * and locations, is the minimum that can tell "kept the current location"
 * apart from "reset it to one in the new region".
 */
const REGIONS = [
  { id: 3, name: "Metro" },
  { id: 4, name: "Lakes" },
];
const AOS = [
  { id: 42, name: "Alpha AO", parentId: 3 },
  { id: 43, name: "Charlie AO", parentId: 3 },
  { id: 55, name: "Bravo AO", parentId: 4 },
];
const LOCATIONS = [
  { id: 11, regionId: 3, locationName: "The Park" },
  { id: 12, regionId: 3, locationName: "The Track" },
  { id: 21, regionId: 4, locationName: "Lakeside" },
  { id: 22, regionId: 4, locationName: "Boat Ramp" },
];
const EVENT_TYPES = [
  { id: 2, name: "Bootcamp", eventCategory: null },
  { id: 5, name: "Ruck", eventCategory: null },
];
const SERIES = [
  { id: 200, name: "Monday Bootcamp", highlight: true },
  { id: 201, name: "Saturday Ruck", highlight: false },
];

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("@acme/ui/toast", () => ({ toast: toastMock }));

// Keep the real ModalType/DeleteType enums the component reads as values;
// only the two navigation side effects are stubbed.
vi.mock("~/utils/store/modal", async (importOriginal) => ({
  ...(await importOriginal<typeof ModalStore>()),
  closeModal: vi.fn(),
  openModal: vi.fn(),
}));

// The real combobox virtualizes a popover list, which needs layout jsdom does
// not do. Rendering nothing would also stub out every `onSelect` handler in the
// modal, so this keeps the part of the contract the modal depends on: one
// clickable button per option, a clear button, and `onSelect` called with the
// shape the real component sends — a bare string for single-select, the toggled
// array for multi, an empty array on clear (see `handleSelect` and `onClear` in
// `packages/ui/src/virtualized-combobox.tsx`).
vi.mock("@acme/ui/virtualized-combobox", () => ({
  VirtualizedCombobox: ({
    value,
    options,
    searchPlaceholder,
    onSelect,
    isMulti,
    disabled,
  }: {
    value?: string | string[];
    options: { value: string; label: string }[];
    searchPlaceholder?: string;
    onSelect?: (items: string | string[]) => void;
    isMulti?: boolean;
    disabled?: boolean;
  }) => {
    // Derived from the prop rather than held in state, mirroring the effect
    // that resyncs the real component's selection whenever `value` changes.
    const selected = typeof value === "string" ? [value] : (value ?? []);
    return (
      <div data-testid={`combobox-${searchPlaceholder ?? ""}`}>
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            disabled={disabled}
            data-option={option.value}
            data-testid={`option-${searchPlaceholder}-${option.value}`}
            onClick={() =>
              onSelect?.(
                isMulti
                  ? selected.includes(option.value)
                    ? selected.filter((entry) => entry !== option.value)
                    : [...selected, option.value]
                  : option.value,
              )
            }
          >
            {option.label}
          </button>
        ))}
        <button
          type="button"
          data-testid={`clear-${searchPlaceholder}`}
          onClick={() => onSelect?.([])}
        >
          clear
        </button>
      </div>
    );
  },
}));

vi.mock("~/orpc/react", () => ({
  ORPCError: class ORPCError extends Error {
    code: string;
    data: unknown;
    constructor(code: string, options?: { message?: string; data?: unknown }) {
      super(options?.message ?? code);
      this.code = code;
      this.data = options?.data;
    }
  },
  invalidateQueries: vi.fn(),
  useQuery: (options: { queryKey: unknown[] }) => {
    if (options.queryKey.includes("eventInstance.byId")) {
      return { data: instanceState.current, isLoading: false };
    }
    return { data: undefined, isLoading: false };
  },
  useMutation: ({
    onError,
  }: {
    onError: (err: unknown, input: unknown) => void;
  }) => ({
    mutateAsync: async (input: unknown) => {
      try {
        await crupdateMutateAsync(input);
      } catch (err) {
        onError(err, input);
        throw err;
      }
    },
  }),
  orpc: {
    eventInstance: {
      byId: { queryOptions: () => ({ queryKey: ["eventInstance.byId"] }) },
      crupdate: {
        mutationOptions: (options: object) => ({
          ...options,
          mutationKey: ["eventInstance.crupdate"],
        }),
      },
    },
  },
}));

// The modal's region/AO/location/event-type/event dropdowns all page
// through useFetchAllPages (client.org.all etc.), which itself calls the
// mocked useQuery above via a queryFn that mock never executes -- so the
// hook is mocked directly here instead, keyed off the same queryKey names
// admin-event-instances-modal.tsx uses.
vi.mock("~/utils/hooks/use-fetch-all-pages", () => ({
  useFetchAllPages: (options: { queryKey: unknown[] }) => {
    const [key] = options.queryKey;
    if (!refDataState.available) return { data: undefined };
    if (key === "org.all.everyRegion") return { data: REGIONS };
    if (key === "org.all.everyAo") return { data: AOS };
    if (key === "location.all.everyActive")
      return { data: refDataState.locations ?? LOCATIONS };
    if (key === "eventType.all.everyMatching") return { data: EVENT_TYPES };
    if (key === "event.all.everyMatching") {
      return { data: refDataState.series ?? SERIES };
    }
    return { data: undefined };
  },
}));

const baseInstance = {
  id: 7,
  orgId: 42,
  org: { parentId: 3 },
  locationId: 11,
  startDate: "2026-09-01",
  endDate: null,
  name: "Morning Ruck",
  description: "Bring a sandbag",
  startTime: "0530",
  endTime: "0615",
  eventTypes: [{ eventTypeId: 2 }],
  seriesId: null,
  seriesException: null,
  isPrivate: false,
  highlight: false,
  isActive: true,
};

const renderEditing = (overrides: Record<string, unknown> = {}) => {
  instanceState.current = { ...baseInstance, ...overrides };
  return render(<AdminEventInstancesModal data={{ id: 7 }} />);
};

const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);

// Each combobox is addressed by its search placeholder — the only prop that
// distinguishes them from outside the component.
const selectOption = (placeholder: string, value: string | number) =>
  fireEvent.click(screen.getByTestId(`option-${placeholder}-${value}`));

const clearSelection = (placeholder: string) =>
  fireEvent.click(screen.getByTestId(`clear-${placeholder}`));

const offeredOptions = (placeholder: string) =>
  Array.from(
    screen
      .getByTestId(`combobox-${placeholder}`)
      .querySelectorAll<HTMLButtonElement>("[data-option]"),
  ).map((button) => button.dataset.option);

const save = () =>
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

const submittedPayload = () =>
  crupdateMutateAsync.mock.calls[0]?.[0] as Record<string, unknown>;

const saved = async () => {
  await waitFor(() => {
    expect(crupdateMutateAsync).toHaveBeenCalledTimes(1);
  });
  return submittedPayload();
};

const START_DATE_ERROR = "Start date must be a real date with a 4-digit year";
const END_DATE_ERROR = "End date must be a real date with a 4-digit year";

describe("EventInstanceFormSchema", () => {
  const valid = {
    orgId: 42,
    startDate: "2026-09-01",
    eventTypeIds: [],
    isPrivate: false,
    highlight: false,
    isActive: true,
  };

  const parse = (overrides: Record<string, unknown> = {}) =>
    EventInstanceFormSchema.safeParse({ ...valid, ...overrides });

  const messagesFor = (
    result: ReturnType<typeof parse>,
    path: string,
  ): string[] =>
    result.success
      ? []
      : result.error.issues
          .filter((issue) => issue.path[0] === path)
          .map((issue) => issue.message);

  describe("time ordering", () => {
    it("rejects an end time before the start time", () => {
      const result = parse({ startTime: "07:00", endTime: "06:00" });

      expect(result.success).toBe(false);
      expect(messagesFor(result, "endTime")).toContain(
        "End time must be after start time",
      );
    });

    it("accepts an end time after the start time", () => {
      expect(parse({ startTime: "05:30", endTime: "06:15" }).success).toBe(
        true,
      );
    });

    // The comparison is `startTime > endTime`, so an equal pair is allowed
    // through. Pinned so flipping it to `>=` is a deliberate choice.
    it("accepts an end time equal to the start time", () => {
      expect(parse({ startTime: "05:30", endTime: "05:30" }).success).toBe(
        true,
      );
    });

    // Both guards exist because a partially-typed `<input type="time">` emits
    // short strings, and "7:0" > "06:00" lexically — comparing those would
    // flag an error mid-keystroke on a range that is actually fine.
    it("skips the comparison while a time is still incomplete", () => {
      expect(parse({ startTime: "7:0", endTime: "06:00" }).success).toBe(true);
      expect(parse({ startTime: "07:00", endTime: "6:0" }).success).toBe(true);
    });

    it("skips the comparison when either time is absent", () => {
      expect(parse({ startTime: null, endTime: "06:00" }).success).toBe(true);
      expect(parse({ startTime: "07:00", endTime: null }).success).toBe(true);
      expect(parse({ startTime: "", endTime: "" }).success).toBe(true);
    });
  });

  describe("date ordering", () => {
    it("rejects an end date before the start date", () => {
      const result = parse({
        startDate: "2026-09-01",
        endDate: "2026-08-31",
      });

      expect(result.success).toBe(false);
      expect(messagesFor(result, "endDate")).toContain(
        "End date must be on or after start date",
      );
    });

    // "on or after" — the same day is a one-day instance, not an error.
    it("accepts an end date equal to the start date", () => {
      expect(
        parse({ startDate: "2026-09-01", endDate: "2026-09-01" }).success,
      ).toBe(true);
    });

    it("accepts an end date after the start date", () => {
      expect(
        parse({ startDate: "2026-09-01", endDate: "2026-09-02" }).success,
      ).toBe(true);
    });

    it("skips the comparison when the end date is absent", () => {
      expect(parse({ endDate: null }).success).toBe(true);
      expect(parse({ endDate: undefined }).success).toBe(true);
    });
  });

  describe("date format", () => {
    it.each([
      ["startDate", "20270-01-06", START_DATE_ERROR],
      ["startDate", "2027-02-30", START_DATE_ERROR],
      ["endDate", "20270-01-08", END_DATE_ERROR],
      ["endDate", "2027-02-30", END_DATE_ERROR],
    ])("rejects %s %s", (field, date, message) => {
      expect(messagesFor(parse({ [field]: date }), field)).toEqual([message]);
    });

    it("accepts a cleared end date", () => {
      expect(parse({ endDate: "" }).success).toBe(true);
    });
  });

  describe("required fields", () => {
    // The form seeds orgId to 0 before an AO is picked, so a plain
    // `z.number()` would accept the placeholder as a real organization.
    it("rejects the unselected-organization placeholder", () => {
      const result = parse({ orgId: 0 });

      expect(result.success).toBe(false);
      expect(messagesFor(result, "orgId")).toContain("Select an organization");
    });

    it("rejects a negative orgId", () => {
      expect(parse({ orgId: -1 }).success).toBe(false);
    });

    it("accepts a real orgId", () => {
      expect(parse({ orgId: 1 }).success).toBe(true);
    });

    it("rejects an empty start date", () => {
      const result = parse({ startDate: "" });

      expect(result.success).toBe(false);
      expect(messagesFor(result, "startDate")).toEqual([
        "Start date is required",
      ]);
    });
  });
});

describe("AdminEventInstancesModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    crupdateMutateAsync.mockResolvedValue({ id: 7 });
    instanceState.current = null;
    refDataState.available = true;
    refDataState.series = null;
    refDataState.locations = null;
  });

  describe("reset on load", () => {
    it("converts the instance's stored HHmm times into the HH:mm the inputs expect", async () => {
      renderEditing();

      await waitFor(() => {
        expect(field("Start time (optional)").value).toBe("05:30");
      });
      expect(field("End time (optional)").value).toBe("06:15");
    });

    // A stored time that is not four characters cannot be converted, so the
    // field clears rather than rendering a half-converted value.
    it("leaves a time blank when the stored value is not HHmm", async () => {
      renderEditing({ startTime: "530", endTime: null });

      await waitFor(() => {
        expect(field("Start date").value).toBe("2026-09-01");
      });
      expect(field("Start time (optional)").value).toBe("");
      expect(field("End time (optional)").value).toBe("");
    });

    it("seeds the remaining fields from the loaded instance", async () => {
      renderEditing();

      await waitFor(() => {
        expect(field("Start date").value).toBe("2026-09-01");
      });
      expect(field("End date (optional)").value).toBe("");
      expect(field("Name (optional)").value).toBe("Morning Ruck");
      expect(field("Description (optional)").value).toBe("Bring a sandbag");
    });

    it("titles itself for editing when an instance loads", async () => {
      renderEditing();

      await waitFor(() => {
        expect(screen.getByText("Edit Event Instance")).toBeTruthy();
      });
    });

    it("starts empty when creating", async () => {
      instanceState.current = null;
      render(<AdminEventInstancesModal data={{}} />);

      await waitFor(() => {
        expect(screen.getByText("Add Event Instance")).toBeTruthy();
      });
      expect(field("Start date").value).toBe("");
      expect(field("Name (optional)").value).toBe("");
      expect(field("Start time (optional)").value).toBe("");
    });

    // Region/AO/location now page through useFetchAllPages instead of one
    // unbounded request, so `data` is `undefined` until every page has
    // loaded -- the comboboxes must render with no options rather than
    // throwing, not just once every page is in.
    it("renders empty region, AO and location dropdowns while reference data is still loading", () => {
      refDataState.available = false;
      instanceState.current = null;
      render(<AdminEventInstancesModal data={{}} />);

      expect(offeredOptions("Select a region")).toEqual([]);
      expect(offeredOptions("Select an AO")).toEqual([]);
      expect(offeredOptions("Select a location")).toEqual([]);
    });
  });

  /**
   * `byId` returning null (deleted row) or failing looks identical from here:
   * `data` is nullish once loading settles. Edit mode has to survive it. When it
   * was derived from the loaded instance instead of from `data.id`, the modal
   * silently became an "Add" form and `crupdate` was called with no `id` — the
   * row the admin opened stayed untouched and a duplicate was inserted from
   * whatever the empty form held.
   */
  describe("when the instance fails to load", () => {
    const renderFailedLoad = () => {
      instanceState.current = null;
      return render(<AdminEventInstancesModal data={{ id: 7 }} />);
    };

    it("stays in edit mode rather than falling back to Add", async () => {
      renderFailedLoad();

      await waitFor(() => {
        expect(screen.getByText("Edit Event Instance")).toBeTruthy();
      });
      expect(screen.queryByText("Add Event Instance")).toBeNull();
    });

    it("shows the load error instead of the form", async () => {
      renderFailedLoad();

      await waitFor(() => {
        expect(
          screen.getByText(/Could not load this event instance/),
        ).toBeTruthy();
      });
      expect(screen.queryByLabelText("Start date")).toBeNull();
    });

    it("offers no Save, so crupdate cannot be called without an id", async () => {
      renderFailedLoad();

      await waitFor(() => {
        expect(
          screen.getByText(/Could not load this event instance/),
        ).toBeTruthy();
      });
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
      expect(crupdateMutateAsync).not.toHaveBeenCalled();
    });

    // "Cancel", not "Close": the Dialog primitive already renders an sr-only
    // "Close" button, and two identically-named controls is a worse affordance
    // than reusing the label the form itself uses.
    it("closes from the error state", async () => {
      renderFailedLoad();

      await waitFor(() => {
        expect(
          screen.getByText(/Could not load this event instance/),
        ).toBeTruthy();
      });
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

      expect(vi.mocked(closeModal)).toHaveBeenCalled();
    });

    // A row that did load still submits with its id — the guard above must not
    // block the ordinary edit path.
    it("still sends the id when the instance did load", async () => {
      renderEditing();
      await waitFor(() => {
        expect(field("Start date").value).toBe("2026-09-01");
      });

      save();

      expect(await saved()).toMatchObject({ id: 7 });
    });
  });

  describe("submit", () => {
    it("sends the active default for a new workout", async () => {
      render(<AdminEventInstancesModal data={{}} />);
      selectOption("Select a region", 3);
      selectOption("Select an AO", 42);
      fireEvent.change(field("Start date"), {
        target: { value: "2027-01-04" },
      });
      save();
      expect(await saved()).toMatchObject({ orgId: 42, isActive: true });
    });

    it.each([
      [
        "CONFLICT",
        "This series already has a workout for that date. Choose another date.",
      ],
      ["CONFLICT", "Workout changed. Reload before saving."],
      [
        "BAD_REQUEST",
        "Check the series end date and activate the series and host AO before restoring this workout.",
      ],
      ["INTERNAL_SERVER_ERROR", "Unexpected internal details"],
    ] as const)("handles %s on save: %s", async (code, message) => {
      renderEditing();
      await waitFor(() => expect(field("Start date").value).toBe("2026-09-01"));
      crupdateMutateAsync.mockRejectedValueOnce(
        new ORPCError(code, { message }),
      );
      save();
      await waitFor(() =>
        expect(toastMock.error).toHaveBeenCalledWith(
          code === "INTERNAL_SERVER_ERROR"
            ? "Failed to save event instance"
            : message,
        ),
      );
    });

    it("opens the reserved workout without submitting a reactivation", async () => {
      renderEditing({ seriesId: 200 });
      await waitFor(() => expect(field("Start date").value).toBe("2026-09-01"));
      crupdateMutateAsync.mockRejectedValueOnce(
        new ORPCError("CONFLICT", {
          message: "Inactive workout",
          data: { inactiveWorkoutId: 83 },
        }),
      );
      save();
      await screen.findByRole("button", { name: "Edit existing workout" });
      expect(screen.getByRole("alert").textContent).toContain(
        "September 1, 2026",
      );
      expect(screen.getByRole("alert").textContent).toContain(
        "Status to Active",
      );
      fireEvent.change(field("Start date"), {
        target: { value: "2026-09-02" },
      });
      expect(
        screen.queryByRole("button", { name: "Edit existing workout" }),
      ).toBeNull();
      fireEvent.change(field("Start date"), {
        target: { value: "2026-09-01" },
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Edit existing workout" }),
      );
      expect(openModal).toHaveBeenCalledWith(ModalType.ADMIN_EVENT_INSTANCES, {
        id: 83,
      });
      expect(crupdateMutateAsync).toHaveBeenCalledTimes(1);
    });

    it("explicitly cancels a hidden series workout in one save", async () => {
      renderEditing({ isActive: false, seriesId: 200 });
      await waitFor(() => expect(field("Start date").value).toBe("2026-09-01"));
      fireEvent.click(
        screen.getByLabelText("Keep canceled if the series is extended"),
      );
      save();
      expect(await saved()).toMatchObject({
        isActive: false,
        seriesId: 200,
        keepCanceled: true,
      });
    });

    it("omits unchanged inactive status so a save is not a cancellation", async () => {
      renderEditing({ isActive: false });
      await waitFor(() => expect(field("Start date").value).toBe("2026-09-01"));
      save();
      expect(await saved()).not.toHaveProperty("isActive");
    });

    it("converts the form's HH:mm times back to stored HHmm", async () => {
      renderEditing();
      await waitFor(() => {
        expect(field("Start time (optional)").value).toBe("05:30");
      });

      save();

      await waitFor(() => {
        expect(crupdateMutateAsync).toHaveBeenCalledTimes(1);
      });
      expect(submittedPayload()).toMatchObject({
        id: 7,
        startTime: "0530",
        endTime: "0615",
      });
    });

    it("trims the name and nulls a whitespace-only description", async () => {
      renderEditing({ name: "  Morning Ruck  ", description: "   " });
      await waitFor(() => {
        expect(field("Name (optional)").value).toBe("  Morning Ruck  ");
      });

      save();

      await waitFor(() => {
        expect(crupdateMutateAsync).toHaveBeenCalledTimes(1);
      });
      expect(submittedPayload()).toMatchObject({
        name: "Morning Ruck",
        description: null,
      });
    });

    // The API keeps the stored name only when `name` is omitted; an empty
    // string asks it to regenerate the default.
    it("sends an empty string for a cleared name so the API resets it", async () => {
      renderEditing({ name: "Closed for the holiday" });
      await waitFor(() => {
        expect(field("Name (optional)").value).toBe("Closed for the holiday");
      });

      fireEvent.change(field("Name (optional)"), { target: { value: "  " } });
      save();

      await waitFor(() => {
        expect(crupdateMutateAsync).toHaveBeenCalledTimes(1);
      });
      expect(submittedPayload()).toHaveProperty("name", "");
    });

    it("sends null rather than an empty string for an absent end date", async () => {
      renderEditing({ endDate: null });
      await waitFor(() => {
        expect(field("End date (optional)").value).toBe("");
      });

      save();

      await waitFor(() => {
        expect(crupdateMutateAsync).toHaveBeenCalledTimes(1);
      });
      expect(submittedPayload()).toMatchObject({ endDate: null });
    });

    // `toStoredTime` maps a cleared field to null so the stored time is
    // actually removed rather than silently kept.
    it("clears a time that was emptied instead of keeping the old value", async () => {
      renderEditing();
      await waitFor(() => {
        expect(field("Start time (optional)").value).toBe("05:30");
      });

      fireEvent.change(field("Start time (optional)"), {
        target: { value: "" },
      });
      fireEvent.change(field("End time (optional)"), { target: { value: "" } });
      save();

      await waitFor(() => {
        expect(crupdateMutateAsync).toHaveBeenCalledTimes(1);
      });
      expect(submittedPayload()).toMatchObject({
        startTime: null,
        endTime: null,
      });
    });

    // The schema and the submit path have to agree: a rejected pair must never
    // reach the mutation.
    it("blocks the mutation and shows the message when the times are out of order", async () => {
      renderEditing({ startTime: "0700", endTime: "0600" });
      await waitFor(() => {
        expect(field("Start time (optional)").value).toBe("07:00");
      });

      save();

      await waitFor(() => {
        expect(
          screen.getByText("End time must be after start time"),
        ).toBeTruthy();
      });
      expect(field("End time (optional)").getAttribute("aria-invalid")).toBe(
        "true",
      );
      expect(document.activeElement).toBe(field("End time (optional)"));
      expect(crupdateMutateAsync).not.toHaveBeenCalled();
    });

    it.each([
      ["Start date", "20270-01-06", START_DATE_ERROR],
      ["End date (optional)", "20270-01-08", END_DATE_ERROR],
    ])(
      "blocks the mutation and shows the message when %s is %s",
      async (label, date, message) => {
        renderEditing();
        await waitFor(() => {
          expect(field("Start date").value).toBe("2026-09-01");
        });

        fireEvent.change(field(label), { target: { value: date } });
        save();

        expect(await screen.findByText(message)).toBeTruthy();
        expect(field(label).getAttribute("aria-invalid")).toBe("true");
        expect(crupdateMutateAsync).not.toHaveBeenCalled();
      },
    );

    it("blocks the mutation and shows the message when the dates are out of order", async () => {
      renderEditing({ startDate: "2026-09-01", endDate: "2026-08-31" });
      await waitFor(() => {
        expect(field("End date (optional)").value).toBe("2026-08-31");
      });

      save();

      await waitFor(() => {
        expect(
          screen.getByText("End date must be on or after start date"),
        ).toBeTruthy();
      });
      expect(crupdateMutateAsync).not.toHaveBeenCalled();
    });

    it("blocks the mutation when no organization is selected", async () => {
      renderEditing({ orgId: 0 });
      await waitFor(() => {
        expect(field("Start date").value).toBe("2026-09-01");
      });

      save();

      await waitFor(() => {
        expect(screen.getByText("Select an organization")).toBeTruthy();
      });
      expect(crupdateMutateAsync).not.toHaveBeenCalled();
    });
  });

  /**
   * The comboboxes are not independent: picking one can rewrite the others, and
   * those rewrites are the mechanics of relocating a single occurrence. The
   * baseline instance is Alpha AO (region 3) at location 11 (region 3).
   */
  describe("cross-field selection", () => {
    const loaded = () =>
      waitFor(() => {
        expect(field("Start date").value).toBe("2026-09-01");
      });

    /**
     * Both lists are filtered to the form's region, which is what makes the AO
     * and location handlers' "adopt the selected row's region, then reset a
     * location that region cannot host" branches unreachable from the UI: every
     * offered AO already has `parentId === regionId`, and every offered location
     * already has `regionId === regionId`. Moving regions is the separate step
     * below, and it clears the location before an AO is ever picked.
     */
    it("offers only the current region's AOs, and an AO switch keeps the location", async () => {
      renderEditing();
      await loaded();

      // Region 4's Bravo AO (55) is deliberately absent.
      expect(offeredOptions("Select an AO")).toEqual(["42", "43"]);

      selectOption("Select an AO", 43);
      save();

      expect(await saved()).toMatchObject({ orgId: 43, locationId: 11 });
    });

    it("offers only the current region's locations", async () => {
      renderEditing();
      await loaded();

      // Region 4's Lakeside (21) and Boat Ramp (22) are absent; the rest are
      // sorted by name — The Park (11), then The Track (12).
      expect(offeredOptions("Select a location")).toEqual(["11", "12"]);

      selectOption("Select a location", 12);
      save();

      expect(await saved()).toMatchObject({ locationId: 12 });
    });

    it("distinguishes repeated location names by address and submits the selected ID", async () => {
      refDataState.locations = [
        {
          id: 11,
          regionId: 3,
          locationName: "Hornet",
          addressStreet: "100 Park Road",
          addressStreet2: "North entrance",
          addressCity: "Wichita",
          addressState: "KS",
          addressZip: "67202",
          addressCountry: "US",
        },
        {
          id: 12,
          regionId: 3,
          locationName: "Hornet",
          addressStreet: "200 School Road",
          addressCity: "Wichita",
        },
      ];
      renderEditing();
      await loaded();

      expect(
        screen.getByTestId("option-Select a location-11").textContent,
      ).toBe("Hornet · 100 Park Road, North entrance, Wichita, KS, 67202, US");
      expect(
        screen.getByTestId("option-Select a location-12").textContent,
      ).toBe("Hornet · 200 School Road, Wichita");
      selectOption("Select a location", 12);
      save();
      expect(await saved()).toMatchObject({ locationId: 12 });
    });

    it("uses location IDs when addresses are missing or identical", async () => {
      refDataState.locations = [
        { id: 11, regionId: 3, locationName: "Hornet", addressStreet: "   " },
        { id: 12, regionId: 3, locationName: "Hornet" },
        { id: 13, regionId: 3, locationName: "Park", addressCity: "Wichita" },
        {
          id: 14,
          regionId: 3,
          locationName: " park ",
          addressCity: " Wichita ",
        },
      ];
      renderEditing();
      await loaded();

      expect(
        screen.getByTestId("option-Select a location-11").textContent,
      ).toBe("Hornet · ID 11");
      expect(
        screen.getByTestId("option-Select a location-12").textContent,
      ).toBe("Hornet · ID 12");
      expect(
        screen.getByTestId("option-Select a location-13").textContent,
      ).toBe("Park · Wichita · ID 13");
      expect(
        screen.getByTestId("option-Select a location-14").textContent,
      ).toBe("park · Wichita · ID 14");
      expect(offeredOptions("Select a location")).toHaveLength(4);
    });

    it("keeps generated ID labels distinct from literal address text", async () => {
      refDataState.locations = [
        { id: 11, regionId: 3, locationName: "Hornet", addressCity: "Wichita" },
        { id: 12, regionId: 3, locationName: "Hornet", addressCity: "Wichita" },
        {
          id: 13,
          regionId: 3,
          locationName: "Hornet",
          addressCity: "Wichita · ID 11",
        },
      ];
      renderEditing();
      await loaded();

      expect(
        screen.getByTestId("option-Select a location-11").textContent,
      ).toBe("Hornet · Wichita · ID 11 · ID 11");
      expect(
        screen.getByTestId("option-Select a location-12").textContent,
      ).toBe("Hornet · Wichita · ID 12");
      expect(
        screen.getByTestId("option-Select a location-13").textContent,
      ).toBe("Hornet · Wichita · ID 11");
    });

    it("labels unnamed locations by their address or ID", async () => {
      refDataState.locations = [
        { id: 11, regionId: 3, locationName: "", addressCity: "Wichita" },
        { id: 12, regionId: 3, locationName: "   " },
      ];
      renderEditing();
      await loaded();

      expect(
        screen.getByTestId("option-Select a location-11").textContent,
      ).toBe("Location · Wichita");
      expect(
        screen.getByTestId("option-Select a location-12").textContent,
      ).toBe("Location · ID 12");
    });

    it("clears the location without disturbing the region", async () => {
      renderEditing();
      await loaded();

      clearSelection("Select a location");
      save();

      expect(await saved()).toMatchObject({ locationId: null });
      expect(offeredOptions("Select an AO")).toEqual(["42", "43"]);
    });

    it("resets the AO, location, event types and series when the region changes", async () => {
      renderEditing({ seriesId: 200 });
      await loaded();

      selectOption("Select a region", 4);
      save();

      // orgId falls back to the 0 placeholder, so the form has to refuse rather
      // than send the old AO alongside the new region.
      await waitFor(() => {
        expect(screen.getByText("Select an organization")).toBeTruthy();
      });
      expect(crupdateMutateAsync).not.toHaveBeenCalled();

      selectOption("Select an AO", 55);
      save();

      expect(await saved()).toMatchObject({
        orgId: 55,
        locationId: null,
        eventTypeIds: [],
        seriesId: null,
      });
    });

    it("takes highlight from a selected series, overwriting the instance's own", async () => {
      renderEditing({ highlight: false });
      await loaded();

      selectOption("Select a series", 200);
      save();

      expect(await saved()).toMatchObject({ seriesId: 200, highlight: true });
    });

    it("takes highlight false from a series that is not highlighted", async () => {
      renderEditing({ highlight: true });
      await loaded();

      selectOption("Select a series", 201);
      save();

      expect(await saved()).toMatchObject({ seriesId: 201, highlight: false });
    });

    it("leaves highlight alone when the series is cleared", async () => {
      renderEditing({ seriesId: 200, highlight: true });
      await loaded();

      clearSelection("Select a series");
      save();

      expect(await saved()).toMatchObject({ seriesId: null, highlight: true });
    });

    it("adds a toggled-on event type to the ids it submits", async () => {
      renderEditing();
      await loaded();

      selectOption("Select event types", 5);
      save();

      expect(await saved()).toMatchObject({ eventTypeIds: [2, 5] });
    });

    it("removes an event type that is toggled off", async () => {
      renderEditing();
      await loaded();

      selectOption("Select event types", 2);
      save();

      expect(await saved()).toMatchObject({ eventTypeIds: [] });
    });

    it("cannot pick event types before a region is chosen", async () => {
      instanceState.current = null;
      render(<AdminEventInstancesModal data={{}} />);

      await waitFor(() => {
        expect(screen.getByText("Add Event Instance")).toBeTruthy();
      });
      // Event types are region-scoped, so the field stays disabled until the
      // region query has something to scope to.
      expect(
        screen.getByTestId<HTMLButtonElement>("option-Select a region first-2")
          .disabled,
      ).toBe(true);
    });
  });

  describe("series options", () => {
    const loaded = () =>
      waitFor(() => {
        expect(field("Start date").value).toBe("2026-09-01");
      });

    const optionLabel = (id: number) =>
      screen.getByTestId(`option-Select a series-${id}`).textContent;

    it("tells same-named series apart by weekday and start time", async () => {
      refDataState.series = [
        {
          id: 300,
          name: "Depot",
          highlight: false,
          dayOfWeek: "monday",
          startTime: "0530",
        },
        {
          id: 301,
          name: "Depot",
          highlight: true,
          dayOfWeek: "thursday",
          startTime: "1800",
        },
      ];
      renderEditing();
      await loaded();

      expect(optionLabel(300)).toBe("Depot (Monday 05:30)");
      expect(optionLabel(301)).toBe("Depot (Thursday 18:00)");
    });

    it("selects the series whose ID was picked, not the one with the same name", async () => {
      refDataState.series = [
        {
          id: 300,
          name: "Depot",
          highlight: false,
          dayOfWeek: "monday",
          startTime: "0530",
        },
        {
          id: 301,
          name: "Depot",
          highlight: true,
          dayOfWeek: "thursday",
          startTime: "1800",
        },
      ];
      renderEditing({ highlight: false });
      await loaded();

      selectOption("Select a series", 301);
      save();

      expect(await saved()).toMatchObject({ seriesId: 301, highlight: true });
    });

    it("falls back to the series ID when same-named series have no schedule to tell them apart", async () => {
      refDataState.series = [
        { id: 300, name: "Depot", highlight: false },
        { id: 301, name: "Depot", highlight: false },
      ];
      renderEditing();
      await loaded();

      expect(offeredOptions("Select a series")).toEqual(["300", "301"]);
      expect(optionLabel(300)).toBe("Depot #300");
      expect(optionLabel(301)).toBe("Depot #301");
    });
  });
});

describe("seriesOptions", () => {
  const options = (series: Parameters<typeof seriesOptions>[0]) =>
    seriesOptions(series).map((option) => option.label);

  it("shows the weekday and start time next to the name", () => {
    expect(
      options([
        { id: 1, name: "Depot", dayOfWeek: "monday", startTime: "0530" },
      ]),
    ).toEqual(["Depot (Monday 05:30)"]);
  });

  it("accepts a start time that already has its colon", () => {
    expect(
      options([
        { id: 1, name: "Depot", dayOfWeek: "friday", startTime: "06:15" },
      ]),
    ).toEqual(["Depot (Friday 06:15)"]);
  });

  it("reads the time from a start time stored with seconds", () => {
    expect(
      options([
        { id: 1, name: "Depot", dayOfWeek: "monday", startTime: "05:30:00" },
        { id: 2, name: "Ruck", dayOfWeek: "monday", startTime: "053000" },
      ]),
    ).toEqual(["Depot (Monday 05:30)", "Ruck (Monday 05:30)"]);
  });

  it("keeps the bare name when a unique series has no schedule", () => {
    expect(options([{ id: 1, name: "Depot" }])).toEqual(["Depot"]);
    expect(
      options([{ id: 1, name: "Depot", dayOfWeek: null, startTime: "" }]),
    ).toEqual(["Depot"]);
  });

  it("shows only what it has when the schedule is partial", () => {
    expect(options([{ id: 1, name: "Depot", dayOfWeek: "monday" }])).toEqual([
      "Depot (Monday)",
    ]);
    expect(options([{ id: 1, name: "Depot", startTime: "0530" }])).toEqual([
      "Depot (05:30)",
    ]);
  });

  it("adds the AO name when two series still read the same", () => {
    expect(
      options([
        {
          id: 1,
          name: "Depot",
          dayOfWeek: "monday",
          startTime: "0530",
          parent: "AO One",
        },
        {
          id: 2,
          name: "Depot",
          dayOfWeek: "monday",
          startTime: "0530",
          parent: "AO Two",
        },
        {
          id: 3,
          name: "Depot",
          dayOfWeek: "tuesday",
          startTime: "0530",
          parent: "AO One",
        },
      ]),
    ).toEqual([
      "Depot (Monday 05:30) - AO One",
      "Depot (Monday 05:30) - AO Two",
      "Depot (Tuesday 05:30)",
    ]);
  });

  it("falls back to the series ID when nothing else tells two series apart", () => {
    expect(
      options([
        {
          id: 1,
          name: "Depot",
          dayOfWeek: "monday",
          startTime: "0530",
          parent: "AO One",
        },
        {
          id: 2,
          name: "Depot",
          dayOfWeek: "monday",
          startTime: "0530",
          parent: "AO One",
        },
      ]),
    ).toEqual([
      "Depot (Monday 05:30) - AO One #1",
      "Depot (Monday 05:30) - AO One #2",
    ]);
  });

  it("keeps every label unique even when one series is named like another's ID label", () => {
    const labels = options([
      { id: 1, name: "Depot" },
      { id: 2, name: "Depot" },
      { id: 3, name: "Depot #1" },
    ]);

    expect(new Set(labels).size).toBe(3);
    expect(labels).toEqual(["Depot #1 (ID 1)", "Depot #2", "Depot #1 (ID 3)"]);
  });

  it("never merges or drops options: one per series, valued by its ID", () => {
    expect(
      seriesOptions([
        { id: 7, name: "Depot" },
        { id: 8, name: "Depot" },
        { id: 9, name: "Ruck" },
      ]).map((option) => option.value),
    ).toEqual(["7", "8", "9"]);
  });
});

describe("seriesExceptionOptions", () => {
  it("offers only the selectable exceptions", () => {
    expect(seriesExceptionOptions(null)).toEqual(["closed", "different-time"]);
    expect(seriesExceptionOptions(undefined)).toEqual([
      "closed",
      "different-time",
    ]);
    expect(seriesExceptionOptions("closed")).toEqual([
      "closed",
      "different-time",
    ]);
  });

  it("keeps a stored value that is no longer offered", () => {
    // Without this the Select has no matching item, so an existing
    // `miscellaneous` row would render as the "None" placeholder and get
    // cleared by any unrelated save.
    expect(seriesExceptionOptions("miscellaneous")).toEqual([
      "closed",
      "different-time",
      "miscellaneous",
    ]);
  });
});
