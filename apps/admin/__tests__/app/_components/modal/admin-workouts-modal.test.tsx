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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { toast } from "@acme/ui/toast";
import { LAST_ANNUAL_REVIEW_REQUIRED_MESSAGE } from "@acme/validators";

import AdminWorkoutsModal from "~/app/_components/modal/admin-workouts-modal";
import type * as ModalStore from "~/utils/store/modal";

const mocks = vi.hoisted(() => ({
  byId: vi.fn<(input: unknown) => Promise<unknown>>(),
  save: vi.fn<(input: unknown) => Promise<unknown>>(),
  orgs: [] as { id: number; name: string; orgType: string; parentId: number }[],
  locations: [] as { id: number; locationName: string; regionId: number }[],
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
// Replace only the virtualized UI so the region can be picked in jsdom.
vi.mock("@acme/ui/virtualized-combobox", () => ({
  VirtualizedCombobox: ({
    value,
    options,
    onSelect,
    searchPlaceholder,
  }: {
    value?: string;
    options: { value: string; label: string }[];
    onSelect: (value: string | string[]) => void;
    searchPlaceholder: string;
  }) => (
    <select
      aria-label={searchPlaceholder}
      value={value ?? ""}
      onChange={(event) => onSelect(event.target.value || [])}
    >
      <option value="">Choose</option>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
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
    org: {
      all: ({ orgTypes }: { orgTypes: string[] }) => {
        const orgs = mocks.orgs.filter((org) => orgTypes.includes(org.orgType));
        return Promise.resolve({ orgs, total: orgs.length });
      },
    },
    location: {
      all: () =>
        Promise.resolve({
          locations: mocks.locations,
          totalCount: mocks.locations.length,
        }),
    },
    eventType: {
      all: () => Promise.resolve({ eventTypes: [], totalCount: 0 }),
    },
  },
}));

const clients: QueryClient[] = [];
function mount(id: number) {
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

beforeEach(() => {
  vi.clearAllMocks();
  mocks.save.mockResolvedValue({});
  mocks.orgs = [];
  mocks.locations = [];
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
    // Radix Select scrolls the picked option into view; jsdom has no scrolling.
    Element.prototype.scrollIntoView = vi.fn();
    mocks.orgs = [
      { id: 5, name: "Region A", orgType: "region", parentId: 1 },
      { id: 6, name: "Region B", orgType: "region", parentId: 1 },
      { id: 8, name: "AO A", orgType: "ao", parentId: 5 },
      { id: 9, name: "AO B", orgType: "ao", parentId: 6 },
    ];
    mocks.locations = [
      { id: 20, locationName: "Park A", regionId: 5 },
      { id: 30, locationName: "Park B", regionId: 6 },
    ];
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
    const region = () =>
      screen.getByLabelText<HTMLSelectElement>("Select a region");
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
    fireEvent.change(region(), { target: { value: "6" } });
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
    expect(region().value).toBe("6");
    expect(ao().textContent).toBe("AO B");
    expect(location().textContent).toBe("Park B");
  });

  describe("Last Annual Review", () => {
    const reviewInput = () =>
      screen.getByPlaceholderText<HTMLInputElement>("Last Annual Review");
    const loadEvent = async (lastAnnualReview: string | null) => {
      mocks.byId.mockResolvedValue({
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
          isPrivate: false,
          description: null,
          regions: [{ regionId: 5 }],
          aos: [{ aoId: 8 }],
          eventTypes: [{ eventTypeId: 3 }],
          meta: null,
          lastAnnualReview,
        },
      });
      mount(12);
      const id = await screen.findByPlaceholderText<HTMLInputElement>("ID");
      await waitFor(() => expect(id.value).toBe("12"));
    };
    const save = () =>
      fireEvent.click(screen.getByRole("button", { name: /save/i }));

    it("shows the stored date and saves a new one", async () => {
      await loadEvent("2025-01-01");
      expect(reviewInput().value).toBe("2025-01-01");

      fireEvent.change(reviewInput(), { target: { value: "2026-06-01" } });
      save();

      await waitFor(() =>
        expect(mocks.save).toHaveBeenCalledWith(
          expect.objectContaining({ id: 12, lastAnnualReview: "2026-06-01" }),
          expect.anything(),
        ),
      );
    });

    it("leaves an untouched stored date out of the save", async () => {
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

    it("refuses to save an emptied stored date", async () => {
      await loadEvent("2025-01-01");

      fireEvent.change(reviewInput(), { target: { value: "" } });
      save();

      expect(
        await screen.findByText(LAST_ANNUAL_REVIEW_REQUIRED_MESSAGE),
      ).toBeTruthy();
      expect(toast.error).toHaveBeenCalledWith(
        LAST_ANNUAL_REVIEW_REQUIRED_MESSAGE,
      );
      expect(mocks.save).not.toHaveBeenCalled();
    });

    it("saves a never-reviewed event without a date", async () => {
      await loadEvent(null);
      expect(reviewInput().value).toBe("");

      save();

      await waitFor(() => expect(mocks.save).toHaveBeenCalled());
      expect(mocks.save.mock.calls[0]?.[0]).toMatchObject({
        id: 12,
        lastAnnualReview: undefined,
      });
    });
  });
});
