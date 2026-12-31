import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { EventTypesTable } from "~/app/event-types/event-types-table";
import { DeleteType, ModalType } from "~/utils/store/modal";

const mocks = vi.hoisted(() => ({
  accessible: vi.fn<(input: unknown) => Promise<unknown>>(),
  eventTypes: vi.fn<(input: unknown) => Promise<unknown>>(),
  openModal: vi.fn<(type: string, data: unknown) => void>(),
}));

vi.mock("~/orpc/client", () => ({
  client: {
    org: { accessible: (input: unknown) => mocks.accessible(input) },
    eventType: { all: (input: unknown) => mocks.eventTypes(input) },
  },
}));
vi.mock("~/utils/store/modal", async (original) => ({
  ...(await original<object>()),
  openModal: mocks.openModal,
}));
// Radix menus need pointer events jsdom lacks; render the items inline. The
// column picker is left out: its entries repeat the column headers.
vi.mock("@acme/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
  DropdownMenuContent: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
  DropdownMenuCheckboxItem: () => null,
  DropdownMenuItem: ({
    children,
    onClick,
  }: {
    children: ReactNode;
    onClick?: React.MouseEventHandler;
  }) => <button onClick={onClick}>{children}</button>,
}));

// The default one-second wait is too short for these queries on a loaded runner.
const WAIT_MS = 5_000;
vi.setConfig({ testTimeout: 4 * WAIT_MS });
configure({ asyncUtilTimeout: WAIT_MS });

const orgs = [
  { id: 21, name: "Alpha Region" },
  { id: 22, name: "Bravo Region" },
];

const eventType = (overrides: object) => ({
  id: 1,
  name: "Bootcamp",
  description: "Boots on",
  eventCategory: "first_f",
  specificOrgName: "Alpha Region",
  count: 4,
  isActive: true,
  ...overrides,
});

const renderTable = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <EventTypesTable />
    </QueryClientProvider>,
  );

const lastFilters = () => mocks.eventTypes.mock.lastCall?.[0];

const rowFor = async (name: string) => {
  const row = (await screen.findByText(name)).closest("tr");
  if (!row) throw new Error(`No table row for ${name}`);
  return row;
};

// Radix's popper measures its trigger, and cmdk scrolls the active item into
// view; jsdom has neither ResizeObserver nor scrollIntoView.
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
  Object.assign(Element.prototype, {
    scrollIntoView: () => {
      /* no-op */
    },
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.accessible.mockResolvedValue({ orgs, total: orgs.length });
  mocks.eventTypes.mockResolvedValue({
    eventTypes: [
      eventType({}),
      eventType({
        id: 2,
        name: "Coffeteria",
        eventCategory: "second_f",
        isActive: false,
      }),
      eventType({ id: 3, name: "Q Source", eventCategory: "third_f" }),
    ],
    totalCount: 3,
  });
});

afterEach(cleanup);

/** Answers each query with one row for every organization it asks for. */
function answerByOrganization() {
  mocks.eventTypes.mockImplementation((input) => {
    const { orgIds } = input as { orgIds: number[] };
    const rows = [
      { orgId: 21, row: eventType({ name: "Alpha Ruck" }) },
      { orgId: 22, row: eventType({ id: 2, name: "Bravo Run" }) },
    ]
      .filter(({ orgId }) => orgIds.includes(orgId))
      .map(({ row }) => row);
    return Promise.resolve({ eventTypes: rows, totalCount: rows.length });
  });
}

describe("EventTypesTable", () => {
  it("waits for the caller's organizations, then lists their active event types", async () => {
    let finish: (value: unknown) => void = () => undefined;
    mocks.accessible.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    renderTable();
    await waitFor(() => expect(mocks.accessible).toHaveBeenCalled());
    expect(mocks.eventTypes).not.toHaveBeenCalled();

    finish({ orgs, total: orgs.length });

    await screen.findByText("Bootcamp");
    expect(lastFilters()).toEqual({
      orgIds: [21, 22],
      statuses: ["active"],
      searchTerm: "",
      pageSize: 20,
      pageIndex: 0,
      ignoreNationEventTypes: false,
      sorting: [],
    });
  });

  it.each([
    { name: "Bootcamp", category: "1st F", status: "Active" },
    { name: "Coffeteria", category: "2nd F", status: "Inactive" },
    { name: "Q Source", category: "3rd F", status: "Active" },
  ])(
    "labels $name as $category and $status",
    async ({ name, category, status }) => {
      renderTable();
      const row = within(await rowFor(name));

      expect(row.getByText(category)).toBeTruthy();
      expect(row.getByText(status)).toBeTruthy();
    },
  );

  it("opens the editor for the clicked row", async () => {
    renderTable();
    fireEvent.click(await rowFor("Q Source"));

    expect(mocks.openModal.mock.calls).toEqual([
      [ModalType.ADMIN_EVENT_TYPES, { id: 3 }],
    ]);
  });

  it("asks to deactivate an active event type without opening its editor", async () => {
    renderTable();
    const row = within(await rowFor("Q Source"));
    fireEvent.click(row.getByRole("button", { name: "Deactivate" }));

    expect(mocks.openModal.mock.calls).toEqual([
      [
        ModalType.ADMIN_DELETE_CONFIRMATION,
        { id: 3, type: DeleteType.EVENT_TYPE },
      ],
    ]);
  });

  it("offers no deactivation for an inactive event type", async () => {
    renderTable();
    const row = within(await rowFor("Coffeteria"));

    expect(row.queryByRole("button", { name: "Deactivate" })).toBeNull();
  });

  it("narrows to the chosen organization and widens again when it is unchosen", async () => {
    answerByOrganization();
    renderTable();
    await screen.findByText("Alpha Ruck");
    expect(screen.getByText("Bravo Run")).toBeTruthy();

    fireEvent.click(screen.getByText("Filter by org"));
    fireEvent.click(
      await screen.findByRole("option", { name: "Bravo Region" }),
    );
    await waitFor(() => expect(screen.queryByText("Alpha Ruck")).toBeNull());
    expect(await screen.findByText("Bravo Run")).toBeTruthy();

    fireEvent.click(screen.getByRole("option", { name: "Bravo Region" }));
    await screen.findByText("Alpha Ruck");
    expect(screen.getByText("Bravo Run")).toBeTruthy();
  });

  it("filters by status and restores the defaults on reset", async () => {
    renderTable();
    await screen.findByText("Bootcamp");

    fireEvent.click(screen.getByText("1 status selected"));
    fireEvent.click(screen.getByRole("option", { name: "Inactive" }));
    await waitFor(() =>
      expect(lastFilters()).toMatchObject({ statuses: ["active", "inactive"] }),
    );
    fireEvent.click(screen.getByRole("option", { name: "Active" }));
    await waitFor(() =>
      expect(lastFilters()).toMatchObject({ statuses: ["inactive"] }),
    );

    fireEvent.click(screen.getByTitle("Reset Filters"));
    expect(await screen.findByText("1 status selected")).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: "Inactive" }));
    expect(await screen.findByText("2 statuses selected")).toBeTruthy();
  });

  it("clears the chosen organization on reset", async () => {
    answerByOrganization();
    renderTable();
    await screen.findByText("Alpha Ruck");

    fireEvent.click(screen.getByText("Filter by org"));
    fireEvent.click(
      await screen.findByRole("option", { name: "Bravo Region" }),
    );
    expect(await screen.findByText("1 org selected")).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Alpha Ruck")).toBeNull());

    fireEvent.click(screen.getByTitle("Reset Filters"));
    expect(await screen.findByText("Filter by org")).toBeTruthy();
    await screen.findByText("Alpha Ruck");
    expect(screen.getByText("Bravo Run")).toBeTruthy();
  });
});
