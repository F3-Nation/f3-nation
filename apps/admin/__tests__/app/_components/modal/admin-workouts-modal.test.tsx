import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { Z_INDEX } from "@acme/shared/app/constants";
import { toast } from "@acme/ui/toast";

import { invalidateQueries, ORPCError } from "~/orpc/react";
import AdminWorkoutsModal from "~/app/_components/modal/admin-workouts-modal";
import type * as ModalStore from "~/utils/store/modal";

const mocks = vi.hoisted(() => ({
  byId: vi.fn<(input: unknown) => Promise<unknown>>(),
  save: vi.fn<(input: unknown) => Promise<unknown>>(),
  orgs: vi.fn<(input: { orgTypes: string[] }) => Promise<unknown>>(),
  locations: vi.fn<() => Promise<unknown>>(),
  eventTypes: vi.fn<() => Promise<unknown>>(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("~/utils/store/modal", async (original) => ({
  ...(await original<typeof ModalStore>()),
  closeModal: vi.fn(),
  openModal: vi.fn(),
}));
vi.mock("@acme/ui/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@acme/ui/dialog", () => ({
  Dialog: ({ children }: { children: ReactNode }) => <>{children}</>,
  DialogContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DialogHeader: ({ children }: { children: ReactNode }) => <>{children}</>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}));
vi.mock("@acme/ui/virtualized-combobox", () => ({
  VirtualizedCombobox: ({
    options,
    onSelect,
    isMulti,
  }: {
    options: { value: string; label: string }[];
    onSelect: (value: string | string[]) => void;
    isMulti: boolean;
  }) =>
    options.map(({ value, label }) => (
      <button
        key={value}
        type="button"
        onClick={() => onSelect(isMulti ? [value] : value)}
      >
        {label}
      </button>
    )),
}));
vi.mock("~/orpc/react", async () => ({
  ...(await import("@tanstack/react-query")),
  ORPCError: (await import("@orpc/client")).ORPCError,
  invalidateQueries: vi.fn(),
  orpc: {
    event: {
      byId: {
        queryOptions: ({
          input,
          enabled,
        }: {
          input: unknown;
          enabled: boolean;
        }) => ({
          queryKey: ["event", input],
          queryFn: () => mocks.byId(input),
          enabled,
        }),
      },
      crupdate: {
        mutationOptions: (options: object) => ({
          ...options,
          mutationFn: mocks.save,
        }),
      },
    },
  },
}));
vi.mock("~/orpc/client", () => ({
  client: {
    org: { all: mocks.orgs },
    location: { all: mocks.locations },
    eventType: { all: mocks.eventTypes },
  },
}));

const clients: QueryClient[] = [];
function mount(id?: number) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <AdminWorkoutsModal data={{ id }} />
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {
        /* no-op */
      }
      unobserve() {
        /* no-op */
      }
      disconnect() {
        /* no-op */
      }
    },
  );
  Object.assign(Element.prototype, { scrollIntoView: vi.fn() });
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.save.mockResolvedValue({});
  mocks.orgs.mockResolvedValue({ orgs: [], total: 0 });
  mocks.locations.mockResolvedValue({ locations: [], totalCount: 0 });
  mocks.eventTypes.mockResolvedValue({ eventTypes: [], totalCount: 0 });
});
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.clear());
});

describe("AdminWorkoutsModal", () => {
  // React deduplicates this warning, so check it before other event loads.
  it("keeps the disabled ID and selects controlled after the event loads", async () => {
    let resolveEvent!: (value: unknown) => void;
    const eventLookup = new Promise((resolve) => {
      resolveEvent = resolve;
    });
    mocks.byId.mockReturnValue(eventLookup);
    const consoleError = vi.spyOn(console, "error");
    const consoleWarn = vi.spyOn(console, "warn");

    try {
      mount(12);
      await act(async () => {
        resolveEvent({
          event: {
            id: 12,
            name: "The Grind",
            locationId: null,
            email: null,
            startTime: "0530",
            endTime: "0615",
            startDate: "2026-01-05",
            endDate: null,
            dayOfWeek: "monday",
            isActive: true,
            highlight: false,
            regions: [{ regionId: 5 }],
            aos: [{ aoId: 8 }],
            eventTypes: [{ eventTypeId: 3 }],
            meta: null,
          },
        });
        await eventLookup;
      });

      const id = await screen.findByPlaceholderText<HTMLInputElement>("ID");
      await waitFor(() => expect(id.value).toBe("12"));
      expect(id.disabled).toBe(true);
      expect(consoleError.mock.calls.flat().join("\n")).not.toMatch(
        /uncontrolled input to be controlled|controlled input to be uncontrolled/,
      );
      expect(screen.getByLabelText("Day of Week").textContent).toBe("Monday");
      expect(consoleWarn.mock.calls.flat().join("\n")).not.toMatch(
        /Select is changing from uncontrolled to controlled/,
      );
    } finally {
      consoleError.mockRestore();
      consoleWarn.mockRestore();
    }
  });

  it("keeps an unsaved edit when the event refetches", async () => {
    const event = {
      id: 12,
      name: "The Grind",
      locationId: null,
      email: "grind@example.com",
      startTime: "0530",
      endTime: "0615",
      startDate: "2026-01-05",
      endDate: null,
      dayOfWeek: "monday",
      isActive: true,
      highlight: false,
      regions: [{ regionId: 5 }],
      aos: [{ aoId: 8 }],
      eventTypes: [{ eventTypeId: 3 }],
      meta: null,
    };
    mocks.byId.mockResolvedValue({ event });
    mount(12);
    const name = () => screen.getByPlaceholderText<HTMLInputElement>("Name");
    await waitFor(() => expect(name().value).toBe("The Grind"));

    fireEvent.change(name(), { target: { value: "Unsaved Name" } });

    mocks.byId.mockResolvedValue({
      event: {
        ...event,
        name: "Renamed Elsewhere",
        email: "site-q@example.com",
      },
    });
    await act(async () => {
      await clients[0]?.refetchQueries();
    });

    // Untouched fields pick up the refetched values; the edited one stays.
    await waitFor(() =>
      expect(screen.getByPlaceholderText<HTMLInputElement>("Email").value).toBe(
        "site-q@example.com",
      ),
    );
    expect(name().value).toBe("Unsaved Name");
  });

  it("keeps the AO pick's region and location when the event refetches", async () => {
    const orgs = [
      { id: 5, name: "Region A", orgType: "region", parentId: 1 },
      { id: 6, name: "Region B", orgType: "region", parentId: 1 },
      { id: 8, name: "AO A", orgType: "ao", parentId: 5 },
      { id: 9, name: "AO B", orgType: "ao", parentId: 6 },
    ];
    mocks.orgs.mockImplementation(({ orgTypes }) => {
      const matching = orgs.filter((org) => orgTypes.includes(org.orgType));
      return Promise.resolve({ orgs: matching, total: matching.length });
    });
    const locations = [
      { id: 20, locationName: "Park A", regionId: 5 },
      { id: 30, locationName: "Park B", regionId: 6 },
    ];
    mocks.locations.mockResolvedValue({
      locations,
      totalCount: locations.length,
    });
    const event = {
      id: 12,
      name: "The Grind",
      locationId: 20,
      email: "grind@example.com",
      startTime: "0530",
      endTime: "0615",
      startDate: "2026-01-05",
      endDate: null,
      dayOfWeek: "monday",
      isActive: true,
      highlight: false,
      regions: [{ regionId: 5 }],
      aos: [{ aoId: 8 }],
      eventTypes: [{ eventTypeId: 3 }],
      meta: null,
    };
    mocks.byId.mockResolvedValue({ event });
    mount(12);
    // These selects aren't wired to their labels, so find each trigger by
    // the label next to it.
    const trigger = (label: string) =>
      within(
        screen.getByText(label, { selector: "label" }).parentElement!,
      ).getByRole("combobox");
    const ao = () => trigger("AO");
    const location = () => trigger("Location");
    await waitFor(() => expect(location().textContent).toBe("Park A"));
    expect(ao().textContent).toBe("AO A");

    // Move to region B, then pick its AO; that pick moves the location too.
    fireEvent.click(await screen.findByRole("button", { name: "Region B" }));
    fireEvent.keyDown(ao(), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "AO B" }));
    await waitFor(() => expect(location().textContent).toBe("Park B"));

    mocks.byId.mockResolvedValue({
      event: { ...event, email: "site-q@example.com" },
    });
    await act(async () => {
      await clients[0]?.refetchQueries();
    });

    // The untouched email refreshes; the AO pick and what it filled in stay.
    await waitFor(() =>
      expect(screen.getByPlaceholderText<HTMLInputElement>("Email").value).toBe(
        "site-q@example.com",
      ),
    );
    expect(ao().textContent).toBe("AO B");
    expect(location().textContent).toBe("Park B");

    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({ regionId: 6, aoId: 9, locationId: 30 }),
        expect.anything(),
      ),
    );
  });

  describe("saving an existing event", () => {
    const loadEvent = async (
      lastAnnualReview: string | null,
      meta: Record<string, unknown> | null = null,
      endDate: string | null = null,
    ) => {
      const event = {
        id: 12,
        name: "The Grind",
        locationId: null,
        email: null,
        startTime: "0530",
        endTime: "0615",
        startDate: "2026-01-05",
        endDate,
        dayOfWeek: "monday",
        isActive: true,
        highlight: false,
        isPrivate: false,
        description: null,
        regions: [{ regionId: 5 }],
        aos: [{ aoId: 8 }],
        eventTypes: [{ eventTypeId: 3 }],
        meta,
        lastAnnualReview,
      };
      mocks.byId.mockResolvedValue({ event });
      mount(12);
      const id = await screen.findByPlaceholderText<HTMLInputElement>("ID");
      await waitFor(() => expect(id.value).toBe("12"));
      return event;
    };
    const save = () =>
      fireEvent.click(screen.getByRole("button", { name: /save/i }));

    const toggleEnd = () =>
      screen.getByRole("checkbox", { name: "Set an end date" });

    it("refreshes cached events and explains how to recover from a conflict", async () => {
      await loadEvent(null);
      mocks.save.mockRejectedValueOnce(new ORPCError("CONFLICT"));
      save();
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          "This event changed. Reopen it and try again.",
        ),
      );
      expect(invalidateQueries).toHaveBeenCalledWith("event");
    });

    it("blocks a second save while the first request is pending", async () => {
      await loadEvent(null);
      mocks.save.mockReturnValueOnce(new Promise(() => undefined));
      save();
      await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
      expect(
        screen.getByRole("button", { name: /sav/i }).hasAttribute("disabled"),
      ).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: /sav/i }));
      expect(mocks.save).toHaveBeenCalledTimes(1);
    });

    it("keeps an ongoing workout open-ended on unrelated edits", async () => {
      await loadEvent(null);
      expect(toggleEnd().getAttribute("aria-checked")).toBe("false");
      expect(screen.queryByLabelText("End Date")).toBeNull();
      fireEvent.change(screen.getByPlaceholderText("Name"), {
        target: { value: "North" },
      });
      save();
      await waitFor(() => expect(mocks.save).toHaveBeenCalled());
      expect(mocks.save.mock.calls[0]?.[0]).toMatchObject({
        name: "North",
        endDate: null,
      });
    });

    it("requires a date after opting in but allows opting back out", async () => {
      await loadEvent(null);
      fireEvent.click(toggleEnd());
      expect(screen.queryByText("End Date")).toBeNull();
      expect(screen.getByLabelText<HTMLInputElement>("End Date").value).toBe(
        "",
      );
      save();
      await screen.findByText("Choose an end date or uncheck Set an end date.");
      expect(mocks.save).not.toHaveBeenCalled();
      fireEvent.click(toggleEnd());
      save();
      await waitFor(() => expect(mocks.save).toHaveBeenCalled());
      expect(mocks.save.mock.calls[0]?.[0]).toMatchObject({ endDate: null });
    });

    it("only saves the date explicitly confirmed, preserving edits on cancel", async () => {
      await loadEvent(null);
      fireEvent.change(screen.getByPlaceholderText("Name"), {
        target: { value: "North" },
      });
      fireEvent.click(toggleEnd());
      const date = screen.getByLabelText("End Date");
      fireEvent.change(date, { target: { value: "2026-12-07" } });
      save();
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog.textContent).toContain("December 7, 2026");
      const overlay = dialog.previousElementSibling as HTMLElement;
      expect(Number(overlay.style.zIndex)).toBeGreaterThan(
        Z_INDEX.HOW_TO_JOIN_MODAL,
      );
      expect(Number(dialog.style.zIndex)).toBeGreaterThan(
        Number(overlay.style.zIndex),
      );
      expect(mocks.save).not.toHaveBeenCalled();
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Keep editing" }),
      );
      expect(mocks.save).not.toHaveBeenCalled();
      fireEvent.change(date, { target: { value: "2026-12-31" } });
      save();
      const next = await screen.findByRole("alertdialog");
      expect(next.textContent).toContain("December 31, 2026");
      fireEvent.click(
        within(next).getByRole("button", { name: "Confirm end date" }),
      );
      await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
      expect(mocks.save.mock.calls[0]?.[0]).toMatchObject({
        name: "North",
        expectedEndDate: null,
        endDate: "2026-12-31",
      });
    });

    it("keeps a failed confirmed save editable and lets the editor retry", async () => {
      await loadEvent(null);
      mocks.save.mockRejectedValueOnce(new Error("Save failed"));
      fireEvent.click(toggleEnd());
      fireEvent.change(screen.getByLabelText("End Date"), {
        target: { value: "2026-12-31" },
      });
      const confirm = async () => {
        save();
        const dialog = await screen.findByRole("alertdialog");
        expect(dialog.textContent).toContain("December 31, 2026");
        fireEvent.click(
          within(dialog).getByRole("button", { name: "Confirm end date" }),
        );
      };
      await confirm();
      await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
      expect(mocks.save).toHaveBeenCalledTimes(1);
      await confirm();
      await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
      expect(mocks.save.mock.calls[1]?.[0]).toMatchObject({
        endDate: "2026-12-31",
      });
    });

    it.each(["2026-12-31", null])(
      "saves an unchanged or removed end date (%s) without confirmation",
      async (expected) => {
        await loadEvent(null, null, "2026-12-31");
        expect(toggleEnd().getAttribute("aria-checked")).toBe("true");
        expect(screen.getByLabelText<HTMLInputElement>("End Date").value).toBe(
          "2026-12-31",
        );
        if (expected === null) {
          fireEvent.click(toggleEnd());
          expect(screen.queryByLabelText("End Date")).toBeNull();
        }
        save();
        await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
        expect(mocks.save.mock.calls[0]?.[0]).toMatchObject({
          expectedEndDate: "2026-12-31",
          endDate: expected,
        });
      },
    );

    it("keeps the original date precondition when a refetch races a clear", async () => {
      const event = await loadEvent(null, null, "2026-12-31");
      fireEvent.click(toggleEnd());
      mocks.byId.mockResolvedValue({
        event: { ...event, endDate: "2027-01-31", name: "Changed" },
      });
      await act(async () => {
        await clients[0]?.refetchQueries();
      });
      await screen.findByDisplayValue("Changed");
      expect(screen.queryByLabelText("End Date")).toBeNull();
      save();
      await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
      expect(mocks.save.mock.calls[0]?.[0]).toMatchObject({
        endDate: null,
        expectedEndDate: "2026-12-31",
      });
    });

    it("checks date order before asking to change a stored end date", async () => {
      await loadEvent(null, null, "2026-12-31");
      const date = screen.getByLabelText("End Date");
      fireEvent.change(date, { target: { value: "2026-01-04" } });
      save();
      await waitFor(() =>
        expect(date.getAttribute("aria-invalid")).toBe("true"),
      );
      expect(screen.queryByRole("alertdialog")).toBeNull();
      fireEvent.change(date, { target: { value: "2026-01-05" } });
      save();
      expect((await screen.findByRole("alertdialog")).textContent).toContain(
        "January 5, 2026",
      );
      expect(mocks.save).not.toHaveBeenCalled();
    });

    it.each(["UNAUTHORIZED", "BAD_REQUEST", "INTERNAL_SERVER_ERROR"])(
      "explains a rejected series edit: %s",
      async (code) => {
        await loadEvent(null);
        const message =
          "Reactivate Test AO before restoring workouts on 2027-01-04.";
        mocks.save.mockRejectedValueOnce(new ORPCError(code, { message }));
        save();
        await waitFor(() =>
          expect(toast.error).toHaveBeenCalledWith(
            code === "INTERNAL_SERVER_ERROR"
              ? "Failed to update event"
              : message,
          ),
        );
      },
    );

    it("leaves stored metadata out of a workout rename", async () => {
      await loadEvent(null, { mapSeed: true, note: "keep" });

      fireEvent.change(screen.getByPlaceholderText("Name"), {
        target: { value: "The Grind North" },
      });
      save();

      await waitFor(() => expect(mocks.save).toHaveBeenCalled());
      const sent = mocks.save.mock.calls[0]?.[0];
      expect(sent).toMatchObject({ id: 12, name: "The Grind North" });
      expect(sent).not.toHaveProperty("meta");
    });

    describe("Is everything accurate?", () => {
      const reviewBox = () =>
        screen.getByRole("checkbox", { name: "Is everything accurate?" });

      afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllEnvs();
      });

      it("starts unchecked and shows the stored review date", async () => {
        await loadEvent("2025-01-01");

        expect(reviewBox().getAttribute("aria-checked")).toBe("false");
        expect(
          screen.getByText(
            `Last reviewed: ${new Date(2025, 0, 1).toLocaleDateString()}`,
          ),
        ).toBeTruthy();
      });

      it("says a workout was never reviewed", async () => {
        await loadEvent(null);

        expect(screen.getByText("Never reviewed")).toBeTruthy();
      });

      it("saves the admin's local date when checked", async () => {
        // Late evening west of UTC, when the UTC date is already tomorrow.
        vi.stubEnv("TZ", "America/Los_Angeles");
        vi.useFakeTimers({ toFake: ["Date"] });
        const lateEvening = new Date(2026, 5, 1, 23, 30);
        expect(lateEvening.toISOString().slice(0, 10)).toBe("2026-06-02");
        vi.setSystemTime(lateEvening);
        await loadEvent("2025-01-01");

        fireEvent.click(reviewBox());
        save();

        await waitFor(() =>
          expect(mocks.save).toHaveBeenCalledWith(
            expect.objectContaining({
              id: 12,
              lastAnnualReview: "2026-06-01",
            }),
            expect.anything(),
          ),
        );
      });

      it("doesn't carry a checked box over to another workout shown in the same window", async () => {
        mocks.byId.mockImplementation((input) => {
          const id = (input as { id: number }).id;
          return Promise.resolve({
            event: {
              id,
              name: id === 12 ? "The Grind" : "The Forge",
              locationId: null,
              email: null,
              startTime: "0530",
              endTime: "0615",
              startDate: "2026-01-05",
              endDate: id === 12 ? "2027-01-01" : null,
              dayOfWeek: "monday",
              isActive: true,
              highlight: false,
              isPrivate: false,
              description: null,
              regions: [{ regionId: 5 }],
              aos: [{ aoId: 8 }],
              eventTypes: [{ eventTypeId: 3 }],
              meta: null,
              lastAnnualReview: "2025-01-01",
            },
          });
        });
        const client = new QueryClient({
          defaultOptions: { queries: { retry: false } },
        });
        clients.push(client);
        const show = (id: number) => (
          <QueryClientProvider client={client}>
            <AdminWorkoutsModal data={{ id }} />
          </QueryClientProvider>
        );
        const idField = () =>
          screen.getByPlaceholderText<HTMLInputElement>("ID");
        const { rerender } = render(show(12));
        await waitFor(() => expect(idField().value).toBe("12"));
        fireEvent.click(reviewBox());
        expect(reviewBox().getAttribute("aria-checked")).toBe("true");

        fireEvent.change(screen.getByLabelText("End Date"), {
          target: { value: "2027-03-01" },
        });
        rerender(show(14));
        await waitFor(() => expect(idField().value).toBe("14"));
        expect(screen.queryByLabelText("End Date")).toBeNull();
        expect(reviewBox().getAttribute("aria-checked")).toBe("false");
        save();

        await waitFor(() => expect(mocks.save).toHaveBeenCalled());
        const sent = mocks.save.mock.calls[0]?.[0];
        expect(sent).toMatchObject({
          id: 14,
          endDate: null,
          expectedEndDate: null,
        });
        expect(sent).not.toHaveProperty("lastAnnualReview");
      });

      it("leaves the review date out of the save when unchecked", async () => {
        await loadEvent("2025-01-01");

        fireEvent.change(screen.getByPlaceholderText("Name"), {
          target: { value: "The Grind North" },
        });
        save();

        await waitFor(() => expect(mocks.save).toHaveBeenCalled());
        const sent = mocks.save.mock.calls[0]?.[0];
        expect(sent).toMatchObject({ id: 12, name: "The Grind North" });
        expect(sent).not.toHaveProperty("lastAnnualReview");
      });
    });
  });

  it("starts an ID-less workout with no end date and no existing event lookup", async () => {
    mount();
    await screen.findByText("Add Event");
    expect(mocks.byId).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("End Date")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Set an end date" }));
    expect(screen.getByLabelText<HTMLInputElement>("End Date").value).toBe("");
  });

  it("doesn't offer the review checkbox when adding a workout", async () => {
    mount(-1);
    await screen.findByText("Add Event");

    expect(
      screen.queryByRole("checkbox", { name: "Is everything accurate?" }),
    ).toBeNull();
  });

  it("keeps the default map seed value for a new workout", async () => {
    mocks.orgs.mockImplementation(({ orgTypes }) =>
      Promise.resolve({
        orgs: orgTypes.includes("region")
          ? [{ id: 5, name: "Test Region" }]
          : [{ id: 8, name: "Test AO", parentId: 5 }],
        total: 1,
      }),
    );
    mocks.eventTypes.mockResolvedValue({
      eventTypes: [{ id: 3, name: "Bootcamp", eventCategory: "test" }],
      totalCount: 1,
    });
    mount(-1);
    expect(screen.queryByLabelText("End Date")).toBeNull();

    fireEvent.change(screen.getByPlaceholderText("Name"), {
      target: { value: "The Grind" },
    });
    fireEvent.change(screen.getByLabelText("Start Time"), {
      target: { value: "05:30" },
    });
    fireEvent.change(screen.getByLabelText("End Time"), {
      target: { value: "06:15" },
    });
    fireEvent.change(screen.getByPlaceholderText("Start Date"), {
      target: { value: "2026-01-05" },
    });

    fireEvent.click(await screen.findByRole("button", { name: "Test Region" }));
    fireEvent.keyDown(screen.getByText("Select an AO"), { key: "ArrowDown" });
    fireEvent.keyDown(await screen.findByRole("option", { name: "Test AO" }), {
      key: "Enter",
    });
    fireEvent.keyDown(screen.getByLabelText("Day of Week"), {
      key: "ArrowDown",
    });
    fireEvent.keyDown(await screen.findByRole("option", { name: "Monday" }), {
      key: "Enter",
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Bootcamp (test)" }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));

    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "The Grind",
          meta: { mapSeed: false },
          endDate: null,
        }),
        expect.anything(),
      ),
    );
    expect(mocks.save.mock.calls[0]?.[0]).not.toHaveProperty("expectedEndDate");
  });
});
