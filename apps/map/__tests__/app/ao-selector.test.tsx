import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { FormProvider, useForm, useWatch } from "react-hook-form";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { aoOptionLabels } from "~/app/_components/forms/form-inputs/ao-selector";
import { RegionAndAOSelector } from "~/app/_components/forms/form-inputs/region-and-ao-selector";

const { getAOsInRegion, getRegions } = vi.hoisted(() => ({
  getAOsInRegion: vi.fn(),
  getRegions: vi.fn(),
}));

// Keep the real oRPC query options, TanStack Query and form subscriptions.
vi.mock("~/orpc/client", () => ({
  client: {
    map: { location: { getAOsInRegion } },
    org: { all: getRegions },
  },
}));

// Replace only the virtualized UI; clearing uses its real [] callback value.
vi.mock("@acme/ui/virtualized-combobox", () => ({
  VirtualizedCombobox: ({
    options,
    value,
    onSelect,
    searchPlaceholder,
  }: {
    options: { label: string; value: string }[];
    value?: string;
    onSelect: (value: string | string[]) => void;
    searchPlaceholder: string;
  }) => (
    <select
      aria-label={searchPlaceholder}
      value={value ?? ""}
      onChange={(event) => onSelect(event.target.value || [])}
    >
      <option value="">{searchPlaceholder}</option>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

type RegionField = "originalRegionId" | "newRegionId";

function SelectorForm({
  regionField,
  initialRegion,
}: {
  regionField: RegionField;
  initialRegion: null | undefined;
}) {
  const form = useForm<{
    originalRegionId?: number | null;
    newRegionId?: number | null;
    originalAoId?: number | null;
    newAoId?: number | null;
  }>({
    defaultValues: {
      originalRegionId: initialRegion,
      newRegionId: initialRegion,
      originalAoId: null,
      newAoId: null,
    },
  });

  const aoField =
    regionField === "originalRegionId" ? "originalAoId" : "newAoId";

  const chosenAoId = useWatch({ control: form.control, name: aoField });

  return (
    <FormProvider {...form}>
      <RegionAndAOSelector
        regionFieldName={regionField}
        aoFieldName={aoField}
      />
      <output aria-label="Chosen AO ID">{chosenAoId ?? "none"}</output>
    </FormProvider>
  );
}

// TanStack Query notifies observers on a setTimeout(0), which async act does
// not wait for. Running it as a microtask lets `act` settle each fetch, so the
// assertions below never race a findBy* timeout on a slow, cold CI worker.
beforeAll(() => notifyManager.setScheduler(queueMicrotask));
afterAll(() => notifyManager.setScheduler((cb) => setTimeout(cb, 0)));

describe.each<RegionField>(["originalRegionId", "newRegionId"])(
  "AO selector using %s",
  (regionField) => {
    beforeEach(() => {
      vi.clearAllMocks();
      getRegions.mockResolvedValue({
        orgs: [{ id: 42, name: "Test Region" }],
        total: 1,
      });
      getAOsInRegion.mockResolvedValue({
        aos: [{ id: 123, name: "Test AO", workouts: [] }],
      });
    });

    it.each([null, undefined])(
      "fetches only for a selected region, starting with %s",
      async (initialRegion) => {
        const queryClient = new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        const { unmount } = render(
          <QueryClientProvider client={queryClient}>
            <SelectorForm
              regionField={regionField}
              initialRegion={initialRegion}
            />
          </QueryClientProvider>,
        );
        await act(() => Promise.resolve());

        expect(
          screen.getByRole("option", { name: "Test Region" }),
        ).toBeInTheDocument();
        expect(getAOsInRegion).not.toHaveBeenCalled();

        await act(async () => {
          fireEvent.change(
            screen.getByRole("combobox", { name: "Select Region" }),
            { target: { value: "42" } },
          );
        });
        expect(
          screen.getByRole("option", { name: "Test AO" }),
        ).toBeInTheDocument();
        expect(getAOsInRegion).toHaveBeenCalledExactlyOnceWith(
          { regionId: 42 },
          expect.anything(),
        );

        await act(async () => {
          fireEvent.change(
            screen.getByRole("combobox", { name: "Select Region" }),
            { target: { value: "" } },
          );
        });

        expect(screen.queryByRole("option", { name: "Test AO" })).toBeNull();
        expect(getAOsInRegion).toHaveBeenCalledTimes(1);

        unmount();
        queryClient.clear();
      },
    );

    it("tells same-named AOs apart and submits the chosen AO's ID", async () => {
      getAOsInRegion.mockResolvedValue({
        aos: [
          { id: 4521, name: "Hornet", workouts: ["Hornet"], address: null },
          {
            id: 4522,
            name: "Hornet",
            workouts: ["Hornet"],
            address: "123 Main St, Wichita",
          },
          { id: 4523, name: "Depot", workouts: [], address: "9 Rail Rd" },
        ],
      });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { unmount } = render(
        <QueryClientProvider client={queryClient}>
          <SelectorForm regionField={regionField} initialRegion={null} />
        </QueryClientProvider>,
      );
      await act(() => Promise.resolve());
      await act(async () => {
        fireEvent.change(
          screen.getByRole("combobox", { name: "Select Region" }),
          { target: { value: "42" } },
        );
      });

      const aoSelect = screen.getByRole("combobox", { name: "Select AO" });
      expect(
        Array.from(aoSelect.querySelectorAll("option"), (option) => [
          option.value,
          option.textContent,
        ]),
      ).toEqual([
        ["", "Select AO"],
        ["4523", "Depot"],
        ["4521", "Hornet"],
        ["4522", "Hornet · 123 Main St, Wichita"],
      ]);

      await act(async () => {
        fireEvent.change(aoSelect, { target: { value: "4522" } });
      });
      expect(screen.getByLabelText("Chosen AO ID")).toHaveTextContent("4522");

      unmount();
      queryClient.clear();
    });
  },
);

describe("aoOptionLabels", () => {
  it("keeps a name that appears once plain, even when it has an address", () => {
    expect(
      aoOptionLabels([
        { id: 1, name: "Depot", address: "9 Rail Rd, Wichita" },
        { id: 2, name: "Hornet", address: null },
      ]),
    ).toEqual(["Depot", "Hornet"]);
  });

  it("adds the address to a repeated name, ignoring case and outer spaces", () => {
    expect(
      aoOptionLabels([
        { id: 1, name: "Hornet", address: "123 Main St, Wichita" },
        { id: 2, name: " hornet ", address: " 45 Oak Ave, Wichita " },
        { id: 3, name: "Depot", address: "9 Rail Rd, Wichita" },
      ]),
    ).toEqual([
      "Hornet · 123 Main St, Wichita",
      " hornet  · 45 Oak Ave, Wichita",
      "Depot",
    ]);
  });

  it("adds the ID when the address is missing, blank or the same", () => {
    expect(
      aoOptionLabels([
        { id: 4521, name: "Hornet" },
        { id: 4522, name: "Hornet", address: "  " },
        { id: 4523, name: "Hornet", address: "123 Main St, Wichita" },
        { id: 4524, name: "Hornet", address: "123 main st, wichita" },
        { id: 4525, name: "Hornet", address: "45 Oak Ave, Wichita" },
      ]),
    ).toEqual([
      "Hornet #4521",
      "Hornet #4522",
      "Hornet · 123 Main St, Wichita #4523",
      "Hornet · 123 main st, wichita #4524",
      "Hornet · 45 Oak Ave, Wichita",
    ]);
  });

  it("never returns a label twice, even when an AO is named like another's label", () => {
    const labels = aoOptionLabels([
      { id: 7, name: "Hornet" },
      { id: 8, name: "Hornet" },
      { id: 9, name: "Hornet #7" },
      { id: 10, name: "Hornet · 1 Elm St" },
      { id: 11, name: "Hornet", address: "1 Elm St" },
    ]);
    expect(labels).toEqual([
      "Hornet #7 (ID 7)",
      "Hornet #8",
      "Hornet #7",
      "Hornet · 1 Elm St #10",
      "Hornet · 1 Elm St #11",
    ]);
    expect(new Set(labels.map((label) => label.toLowerCase())).size).toBe(5);
  });

  it("returns no labels for no AOs", () => {
    expect(aoOptionLabels([])).toEqual([]);
  });
});
