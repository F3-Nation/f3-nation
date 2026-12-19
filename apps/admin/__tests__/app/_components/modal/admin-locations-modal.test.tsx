import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ORPCError } from "@orpc/client";
import { FUTURE_REVIEW_MESSAGE } from "@acme/validators/review-date";

import { toast } from "@acme/ui/toast";
import { LAST_ANNUAL_REVIEW_REQUIRED_MESSAGE } from "@acme/validators";

import AdminLocationsModal from "~/app/_components/modal/admin-locations-modal";
import type * as ModalStore from "~/utils/store/modal";

const mocks = vi.hoisted(() => ({
  byId: vi.fn<(input: unknown) => Promise<unknown>>(),
  all: vi.fn<(input: unknown) => Promise<unknown>>(),
  save: vi.fn<(input: unknown) => Promise<unknown>>(),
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
// Stand-in for dragging the marker: report a new position like onDragEnd does.
vi.mock("~/app/_components/map/google-map-simple", () => ({
  GoogleMapSimple: ({
    onCenterChanged,
  }: {
    onCenterChanged?: (center: { lat: number; lng: number }) => void;
  }) => (
    <button
      type="button"
      onClick={() => onCenterChanged?.({ lat: 36.5, lng: -81.25 })}
    >
      Drag marker
    </button>
  ),
}));
// Replace only the virtualized UI; clearing uses its real [] callback value.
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
    location: {
      byId: {
        queryOptions: ({
          input,
          enabled,
        }: {
          input: unknown;
          enabled: boolean;
        }) => ({
          queryKey: ["location", input],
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
  client: { org: { all: (input: unknown) => mocks.all(input) } },
}));

const clients: QueryClient[] = [];
function mount(id: number) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <AdminLocationsModal data={{ id }} googleApiKey="" isProd={false} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.byId.mockResolvedValue({
    location: {
      id: 9,
      locationName: "The Park",
      regionId: 5,
      latitude: 35,
      longitude: -80,
      addressCountry: "US",
      isActive: true,
    },
  });
  mocks.all.mockResolvedValue({
    orgs: [{ id: 5, name: "Example Region" }],
    total: 1,
  });
  mocks.save.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.clear());
});

describe("AdminLocationsModal", () => {
  // React deduplicates this warning, so check it before other location loads.
  it("keeps the disabled ID controlled while the location loads", async () => {
    let resolveLocation!: (value: unknown) => void;
    const locationLookup = new Promise((resolve) => {
      resolveLocation = resolve;
    });
    mocks.byId.mockReturnValue(locationLookup);
    const consoleError = vi.spyOn(console, "error");

    try {
      mount(9);
      const id = screen.getByPlaceholderText<HTMLInputElement>("ID");
      expect(id.disabled).toBe(true);
      expect(id.value).toBe("");

      await act(async () => {
        resolveLocation({
          location: {
            id: 9,
            locationName: "The Park",
            regionId: 5,
            latitude: 35,
            longitude: -80,
            addressCountry: "US",
            isActive: true,
          },
        });
        await locationLookup;
      });
      await waitFor(() => expect(id.value).toBe("9"));
      expect(consoleError.mock.calls.flat().join("\n")).not.toMatch(
        /uncontrolled input to be controlled|controlled input to be uncontrolled/,
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it("saves a cleared country as an empty string, not []", async () => {
    mount(9);
    // The FormItem is keyed by value, so re-query after the reset remounts it.
    const country = () =>
      screen.getByLabelText<HTMLSelectElement>("Select a country");
    await waitFor(() => expect(country().value).toBe("US"));

    fireEvent.change(country(), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /save/i }));

    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({ id: 9, addressCountry: "" }),
        expect.anything(),
      ),
    );
  });
  it("keeps an unsaved edit when the location refetches", async () => {
    mount(9);
    const name = () => screen.getByPlaceholderText<HTMLInputElement>("Name");
    await waitFor(() => expect(name().value).toBe("The Park"));

    fireEvent.change(name(), { target: { value: "Unsaved Name" } });

    mocks.byId.mockResolvedValue({
      location: {
        id: 9,
        locationName: "Renamed Elsewhere",
        email: "site-q@example.com",
        regionId: 5,
        latitude: 35,
        longitude: -80,
        addressCountry: "US",
        isActive: true,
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

  // The map renders twice, inline on mobile and as a column on desktop; each
  // one has its own drag callback.
  const maps = [
    { map: "mobile", markerIndex: 0 },
    { map: "desktop", markerIndex: 1 },
  ];

  it.each(maps)(
    "keeps a dragged marker position when the location refetches ($map map)",
    async ({ markerIndex }) => {
      mount(9);
      const lat = () =>
        screen.getByPlaceholderText<HTMLInputElement>("Latitude");
      const lng = () =>
        screen.getByPlaceholderText<HTMLInputElement>("Longitude");
      await waitFor(() => expect(lat().value).toBe("35"));

      const marker = screen.getAllByRole("button", { name: "Drag marker" })[
        markerIndex
      ];
      if (!marker) throw new Error("map stand-in not rendered");
      fireEvent.click(marker);
      expect(lat().value).toBe("36.5");
      expect(lng().value).toBe("-81.25");

      mocks.byId.mockResolvedValue({
        location: {
          id: 9,
          locationName: "The Park",
          email: "site-q@example.com",
          regionId: 5,
          latitude: 40,
          longitude: -70,
          addressCountry: "US",
          isActive: true,
        },
      });
      await act(async () => {
        await clients[0]?.refetchQueries();
      });

      await waitFor(() =>
        expect(
          screen.getByPlaceholderText<HTMLInputElement>("Email").value,
        ).toBe("site-q@example.com"),
      );
      expect(lat().value).toBe("36.5");
      expect(lng().value).toBe("-81.25");
    },
  );

  it.each(maps)(
    "keeps a dragged pin's latitude and longitude together when only one changed ($map map)",
    async ({ markerIndex }) => {
      const parkAt = (latitude: number, longitude: number, email?: string) => ({
        location: {
          id: 9,
          locationName: "The Park",
          email,
          regionId: 5,
          latitude,
          longitude,
          addressCountry: "US",
          isActive: true,
        },
      });
      // The server longitude already equals the dragged one, so the drag only
      // changes latitude.
      mocks.byId.mockResolvedValue(parkAt(35, -81.25));
      mount(9);
      const lat = () =>
        screen.getByPlaceholderText<HTMLInputElement>("Latitude");
      const lng = () =>
        screen.getByPlaceholderText<HTMLInputElement>("Longitude");
      await waitFor(() => expect(lat().value).toBe("35"));

      const marker = screen.getAllByRole("button", { name: "Drag marker" })[
        markerIndex
      ];
      if (!marker) throw new Error("map stand-in not rendered");
      fireEvent.click(marker);
      expect(lat().value).toBe("36.5");

      // Someone else moves the longitude before this admin saves.
      mocks.byId.mockResolvedValue(parkAt(35, -70, "site-q@example.com"));
      await act(async () => {
        await clients[0]?.refetchQueries();
      });
      await waitFor(() =>
        expect(
          screen.getByPlaceholderText<HTMLInputElement>("Email").value,
        ).toBe("site-q@example.com"),
      );

      expect(lat().value).toBe("36.5");
      expect(lng().value).toBe("-81.25");

      fireEvent.click(screen.getByRole("button", { name: /save/i }));
      await waitFor(() =>
        expect(mocks.save).toHaveBeenCalledWith(
          expect.objectContaining({ latitude: 36.5, longitude: -81.25 }),
          expect.anything(),
        ),
      );
    },
  );

  it("lets typed coordinates replace a dragged pin when the location refetches", async () => {
    mount(9);
    const lat = () => screen.getByPlaceholderText<HTMLInputElement>("Latitude");
    const lng = () =>
      screen.getByPlaceholderText<HTMLInputElement>("Longitude");
    await waitFor(() => expect(lat().value).toBe("35"));

    const [marker] = screen.getAllByRole("button", { name: "Drag marker" });
    if (!marker) throw new Error("map stand-in not rendered");
    fireEvent.click(marker);
    expect(lat().value).toBe("36.5");

    // The admin types the original coordinates back, undoing the drag.
    fireEvent.change(lat(), { target: { value: "35" } });
    fireEvent.change(lng(), { target: { value: "-80" } });

    mocks.byId.mockResolvedValue({
      location: {
        id: 9,
        locationName: "The Park",
        email: "site-q@example.com",
        regionId: 5,
        latitude: 40,
        longitude: -70,
        addressCountry: "US",
        isActive: true,
      },
    });
    await act(async () => {
      await clients[0]?.refetchQueries();
    });
    await waitFor(() =>
      expect(screen.getByPlaceholderText<HTMLInputElement>("Email").value).toBe(
        "site-q@example.com",
      ),
    );

    // The undone drag stays gone; the now-clean coordinates take the server's.
    expect(lat().value).toBe("40");
    expect(lng().value).toBe("-70");

    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({ latitude: 40, longitude: -70 }),
        expect.anything(),
      ),
    );
  });

  it("lets the saved coordinates typed back win after a refetch kept the drag", async () => {
    const parkAt = (latitude: number, longitude: number, email: string) => ({
      location: {
        id: 9,
        locationName: "The Park",
        email,
        regionId: 5,
        latitude,
        longitude,
        addressCountry: "US",
        isActive: true,
      },
    });
    const refetchTo = async (
      latitude: number,
      longitude: number,
      email: string,
    ) => {
      mocks.byId.mockResolvedValue(parkAt(latitude, longitude, email));
      await act(async () => {
        await clients[0]?.refetchQueries();
      });
      await waitFor(() =>
        expect(
          screen.getByPlaceholderText<HTMLInputElement>("Email").value,
        ).toBe(email),
      );
    };
    mount(9);
    const lat = () => screen.getByPlaceholderText<HTMLInputElement>("Latitude");
    const lng = () =>
      screen.getByPlaceholderText<HTMLInputElement>("Longitude");
    await waitFor(() => expect(lat().value).toBe("35"));

    const [marker] = screen.getAllByRole("button", { name: "Drag marker" });
    if (!marker) throw new Error("map stand-in not rendered");
    fireEvent.click(marker);

    // An email-only refetch keeps the drag.
    await refetchTo(35, -80, "first@example.com");
    expect(lat().value).toBe("36.5");
    expect(lng().value).toBe("-81.25");

    // The admin types the saved coordinates back, then the pin moves on the
    // server; the newer position must win.
    fireEvent.change(lat(), { target: { value: "35" } });
    fireEvent.change(lng(), { target: { value: "-80" } });
    await refetchTo(40, -70, "second@example.com");
    expect(lat().value).toBe("40");
    expect(lng().value).toBe("-70");

    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({ latitude: 40, longitude: -70 }),
        expect.anything(),
      ),
    );
  });

  it("drops a one-axis drag as a whole once it is undone after a refetch", async () => {
    const parkAt = (latitude: number, longitude: number, email: string) => ({
      location: {
        id: 9,
        locationName: "The Park",
        email,
        regionId: 5,
        latitude,
        longitude,
        addressCountry: "US",
        isActive: true,
      },
    });
    const refetchTo = async (
      latitude: number,
      longitude: number,
      email: string,
    ) => {
      mocks.byId.mockResolvedValue(parkAt(latitude, longitude, email));
      await act(async () => {
        await clients[0]?.refetchQueries();
      });
      await waitFor(() =>
        expect(
          screen.getByPlaceholderText<HTMLInputElement>("Email").value,
        ).toBe(email),
      );
    };
    // The server longitude already equals the dragged one, so the drag only
    // changes latitude.
    mocks.byId.mockResolvedValue(parkAt(35, -81.25, "first@example.com"));
    mount(9);
    const lat = () => screen.getByPlaceholderText<HTMLInputElement>("Latitude");
    const lng = () =>
      screen.getByPlaceholderText<HTMLInputElement>("Longitude");
    await waitFor(() => expect(lat().value).toBe("35"));

    const [marker] = screen.getAllByRole("button", { name: "Drag marker" });
    if (!marker) throw new Error("map stand-in not rendered");
    fireEvent.click(marker);

    // The server longitude moves; the drag keeps its pair.
    await refetchTo(35, -70, "second@example.com");
    expect(lat().value).toBe("36.5");
    expect(lng().value).toBe("-81.25");

    // The admin undoes the drag on latitude only, then the server moves again.
    fireEvent.change(lat(), { target: { value: "35" } });
    await refetchTo(35, -60, "third@example.com");
    expect(lat().value).toBe("35");
    expect(lng().value).toBe("-60");

    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({ latitude: 35, longitude: -60 }),
        expect.anything(),
      ),
    );
  });

  it.each([
    {
      typedBack: "Latitude",
      draggedValue: "36.5",
      other: "Longitude",
      otherValue: "-82",
    },
    {
      typedBack: "Longitude",
      draggedValue: "-81.25",
      other: "Latitude",
      otherValue: "37",
    },
  ] as const)(
    "keeps a $typedBack typed back to the dragged value when $other is edited and the location refetches",
    async ({ typedBack, draggedValue, other, otherValue }) => {
      mocks.byId.mockResolvedValue({
        location: {
          id: 9,
          locationName: "The Park",
          email: "first@example.com",
          regionId: 5,
          latitude: 35,
          longitude: -80,
          addressCountry: "US",
          isActive: true,
        },
      });
      mount(9);
      const input = (axis: "Latitude" | "Longitude") =>
        screen.getByPlaceholderText<HTMLInputElement>(axis);
      await waitFor(() => expect(input("Latitude").value).toBe("35"));

      const [marker] = screen.getAllByRole("button", { name: "Drag marker" });
      if (!marker) throw new Error("map stand-in not rendered");
      fireEvent.click(marker);

      // Typing the dragged value back still makes it the admin's own edit.
      fireEvent.change(input(typedBack), { target: { value: "1" } });
      fireEvent.change(input(typedBack), { target: { value: draggedValue } });
      fireEvent.change(input(other), { target: { value: otherValue } });

      mocks.byId.mockResolvedValue({
        location: {
          id: 9,
          locationName: "The Park",
          email: "second@example.com",
          regionId: 5,
          latitude: 40,
          longitude: -70,
          addressCountry: "US",
          isActive: true,
        },
      });
      await act(async () => {
        await clients[0]?.refetchQueries();
      });
      await waitFor(() =>
        expect(
          screen.getByPlaceholderText<HTMLInputElement>("Email").value,
        ).toBe("second@example.com"),
      );
      expect(input(typedBack).value).toBe(draggedValue);
      expect(input(other).value).toBe(otherValue);

      fireEvent.click(screen.getByRole("button", { name: /save/i }));
      await waitFor(() =>
        expect(mocks.save).toHaveBeenCalledWith(
          expect.objectContaining({
            latitude: Number(input("Latitude").value),
            longitude: Number(input("Longitude").value),
          }),
          expect.anything(),
        ),
      );
    },
  );

  describe("Last Annual Review", () => {
    const reviewInput = () =>
      screen.getByPlaceholderText<HTMLInputElement>("Last Annual Review");
    const mockLocationReview = (lastAnnualReview: string | null) =>
      mocks.byId.mockResolvedValue({
        location: {
          id: 9,
          locationName: "The Park",
          regionId: 5,
          latitude: 35,
          longitude: -80,
          addressCountry: "US",
          isActive: true,
          lastAnnualReview,
        },
      });
    const loadLocation = async () => {
      mount(9);
      await waitFor(() =>
        expect(
          screen.getByLabelText<HTMLSelectElement>("Select a country").value,
        ).toBe("US"),
      );
    };
    const save = () =>
      fireEvent.click(screen.getByRole("button", { name: /save/i }));

    it("updates the maximum review date after local midnight", async () => {
      mockLocationReview("2025-01-01");
      await loadLocation();

      vi.useFakeTimers();

      try {
        vi.setSystemTime(new Date(2026, 5, 1, 23, 59, 59));

        // Remount so the midnight timer uses the simulated clock.
        cleanup();
        mount(9);

        await vi.waitFor(() => expect(reviewInput().value).toBe("2025-01-01"));

        expect(reviewInput().max).toBe("2026-06-01");

        await act(async () => {
          await vi.advanceTimersByTimeAsync(1000);
        });

        expect(reviewInput().max).toBe("2026-06-02");

        fireEvent.change(reviewInput(), {
          target: { value: "2026-06-02" },
        });

        expect(reviewInput().validity.rangeOverflow).toBe(false);
      } finally {
        cleanup();
        vi.useRealTimers();
      }
    });

    it("displays a server-side future review error and allows retry", async () => {
      mockLocationReview("2025-01-01");
      await loadLocation();

      mocks.save.mockRejectedValueOnce(
        new ORPCError("BAD_REQUEST", {
          message: FUTURE_REVIEW_MESSAGE,
        }),
      );

      fireEvent.change(reviewInput(), {
        target: { value: "2025-02-01" },
      });

      save();

      expect(await screen.findByText(FUTURE_REVIEW_MESSAGE)).toBeTruthy();
      expect(mocks.save).toHaveBeenCalledTimes(1);
      expect(toast.error).not.toHaveBeenCalled();

      fireEvent.change(reviewInput(), {
        target: { value: "2025-01-15" },
      });

      await waitFor(() =>
        expect(screen.queryByText(FUTURE_REVIEW_MESSAGE)).toBeNull(),
      );

      save();

      await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));

      expect(mocks.save.mock.calls[1]![0]).toMatchObject({
        lastAnnualReview: "2025-01-15",
      });
    });

    it.each(["submit", "invalid"] as const)(
      "blocks future review dates through %s",
      async (trigger) => {
        mockLocationReview("2025-01-01");
        await loadLocation();

        const input = reviewInput();
        const futureDate = new Date(Date.now() + 7 * 86_400_000)
          .toISOString()
          .slice(0, 10);

        fireEvent.change(input, {
          target: { value: futureDate },
        });

        expect(input.validity.rangeOverflow).toBe(true);

        if (trigger === "invalid") {
          fireEvent.invalid(input);
        } else {
          fireEvent.submit(input.closest("form")!);
        }

        expect(
          await screen.findByText("Last annual review can't be in the future."),
        ).toBeTruthy();

        expect(mocks.save).not.toHaveBeenCalled();
        fireEvent.change(input, {
          target: { value: "2025-06-01" },
        });

        await waitFor(() =>
          expect(
            screen.queryByText("Last annual review can't be in the future."),
          ).toBeNull(),
        );

        fireEvent.submit(input.closest("form")!);

        await waitFor(() => expect(mocks.save).toHaveBeenCalled());

        expect(mocks.save.mock.calls[0]?.[0]).toMatchObject({
          lastAnnualReview: "2025-06-01",
        });
      },
    );

    it("shows the stored date and saves a new one", async () => {
      const offsetSpy = vi
        .spyOn(Date.prototype, "getTimezoneOffset")
        .mockReturnValue(300);

      try {
        mockLocationReview("2025-01-01");
        await loadLocation();
        expect(reviewInput().value).toBe("2025-01-01");

        fireEvent.change(reviewInput(), {
          target: { value: "2026-06-01" },
        });
        save();

        await waitFor(() =>
          expect(mocks.save).toHaveBeenCalledWith(
            expect.objectContaining({
              id: 9,
              lastAnnualReview: "2026-06-01",
              reviewUtcOffsetMinutes: -300,
            }),
            expect.anything(),
          ),
        );
      } finally {
        offsetSpy.mockRestore();
      }
    });

    it.each(["2025-01-01", "9999-01-01"])(
      "leaves an untouched stored date %s out of the save",
      async (storedDate) => {
        mockLocationReview(storedDate);
        await loadLocation();
        expect(reviewInput().validity.rangeOverflow).toBe(false);

        fireEvent.change(screen.getByPlaceholderText("Name"), {
          target: { value: "The Park North" },
        });
        save();

        await waitFor(() => expect(mocks.save).toHaveBeenCalled());
        const sent = mocks.save.mock.calls[0]?.[0];
        expect(sent).toMatchObject({ id: 9, name: "The Park North" });
        expect(sent).not.toHaveProperty("lastAnnualReview");
        expect(sent).not.toHaveProperty("reviewUtcOffsetMinutes");
      },
    );

    it("refuses to save an emptied stored date", async () => {
      mockLocationReview("2025-01-01");
      await loadLocation();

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

    it("saves a never-reviewed location without a date", async () => {
      mockLocationReview(null);
      await loadLocation();
      expect(reviewInput().value).toBe("");

      save();

      await waitFor(() => expect(mocks.save).toHaveBeenCalled());
      expect(mocks.save.mock.calls[0]?.[0]).toMatchObject({
        id: 9,
      });
      expect(mocks.save.mock.calls[0]?.[0]).not.toHaveProperty(
        "lastAnnualReview",
      );
      expect(mocks.save.mock.calls[0]?.[0]).not.toHaveProperty(
        "reviewUtcOffsetMinutes",
      );
    });
  });
});
