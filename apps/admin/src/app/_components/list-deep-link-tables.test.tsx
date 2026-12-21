import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LocationsTable } from "../locations/locations-table";
import { WorkoutsTable } from "../workouts/workouts-table";

// The events and locations tables wire `?search=` into their list query and
// `?id=` into their edit modal. The hook itself is tested on its own; these
// tests pin that each table passes the right query field, modal and id.

interface Mocks {
  params: URLSearchParams | null;
  loaded: boolean;
  inputs: Record<string, unknown>[];
  props: Record<string, unknown>;
  open: ReturnType<typeof vi.fn>;
}
const mocks = vi.hoisted((): Mocks => ({
  params: null,
  loaded: false,
  inputs: [],
  props: {},
  open: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => mocks.params,
}));
vi.mock("~/orpc/react", () => {
  const queryOptions = (options: unknown) => options;
  return {
    orpc: {
      map: { event: { all: { queryOptions } } },
      location: { all: { queryOptions } },
    },
    useQuery: ({ input }: { input: Record<string, unknown> }) => {
      mocks.inputs.push(input);
      return {
        data: mocks.loaded
          ? { events: [], locations: [], totalCount: 0 }
          : undefined,
      };
    },
  };
});
vi.mock("~/utils/store/modal", () => ({
  DeleteType: { EVENT: "EVENT", LOCATION: "LOCATION" },
  ModalType: {
    ADMIN_EVENTS: "ADMIN_EVENTS",
    ADMIN_LOCATIONS: "ADMIN_LOCATIONS",
    ADMIN_DELETE_CONFIRMATION: "ADMIN_DELETE_CONFIRMATION",
  },
  openModal: mocks.open,
}));
vi.mock("@acme/ui/md-table", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  MDTable: (props: Record<string, unknown>) => {
    mocks.props = props;
    return null;
  },
}));
vi.mock("./ao-filter", () => ({ AOSFilter: () => null }));
vi.mock("./mobile-filter-sheet", () => ({ MobileFilterSheet: () => null }));
vi.mock("./region-filter", () => ({ RegionFilter: () => null }));
vi.mock("./reset-filter", () => ({ ResetFilter: () => null }));
vi.mock("./status-filter", () => ({ StatusFilter: () => null }));

beforeEach(() => {
  mocks.params = null;
  mocks.loaded = false;
  mocks.inputs = [];
  mocks.props = {};
  mocks.open.mockClear();
});

const tables = [
  { name: "WorkoutsTable", Table: WorkoutsTable, modal: "ADMIN_EVENTS" },
  { name: "LocationsTable", Table: LocationsTable, modal: "ADMIN_LOCATIONS" },
];

describe.each(tables)("$name linked from another app", ({ Table, modal }) => {
  it("searches for the linked name and opens the linked row once its list loads", () => {
    window.history.replaceState(null, "", "/list?id=33049&search=Homestead");
    mocks.params = new URLSearchParams("?id=33049&search=Homestead");

    const { rerender } = render(<Table />);
    expect(mocks.inputs.at(-1)?.searchTerm).toBe("Homestead");
    expect(mocks.props.searchTerm).toBe("Homestead");
    expect(mocks.open).not.toHaveBeenCalled();

    mocks.loaded = true;
    rerender(<Table />);
    expect(mocks.open).toHaveBeenCalledTimes(1);
    expect(mocks.open).toHaveBeenCalledWith(modal, { id: 33049 });
  });

  it("starts with an empty search and opens nothing without params", () => {
    mocks.loaded = true;
    render(<Table />);
    expect(mocks.inputs.at(-1)?.searchTerm).toBe("");
    expect(mocks.open).not.toHaveBeenCalled();
  });
});
