import type { QueryClient } from "@tanstack/react-query";
import { notifyManager, QueryClientProvider } from "@tanstack/react-query";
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
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { ORPCError } from "@orpc/client";

import AdminOrgEditModal from "~/app/_components/modal/admin-org-edit-modal";
import OrgPage from "~/app/[orgSegment]/page";
import { orgAdminConfig } from "~/app/_components/org/org-admin-config";
import { AdminNavLinks } from "~/app/_components/admin-nav-links";
import { useOpenModal } from "~/utils/store/modal";
import { DeleteType, ModalType } from "~/utils/store/modal";
import type * as ModalStore from "~/utils/store/modal";
import { createQueryClient } from "~/orpc/query-client";

const mocks = vi.hoisted(() => ({
  byId: vi.fn<(input: unknown) => Promise<unknown>>(),
  parentById: vi.fn<(input: unknown) => Promise<unknown>>(),
  canEditRegions: vi.fn<(input: unknown) => Promise<unknown>>(),
  all: vi.fn<(input: unknown) => Promise<unknown>>(),
  save: vi.fn<(input: Record<string, unknown>) => Promise<unknown>>(),
  invalidate: vi.fn(),
  refresh: vi.fn(),
  close: vi.fn(),
  open: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  upload: vi.fn(),
  locationAll: vi.fn<(input: unknown) => Promise<unknown>>(),
}));

vi.mock("~/utils/image/upload-logo", () => ({ uploadLogo: mocks.upload }));
vi.mock("~/app/_components/debounced-image", () => ({
  DebouncedImage: ({
    src,
    alt,
    onImageFail,
    onImageSuccess,
  }: {
    src: string;
    alt: string;
    onImageFail: () => void;
    onImageSuccess: () => void;
  }) => (
    // eslint-disable-next-line @next/next/no-img-element -- Test primitive exposes image load/error events.
    <img src={src} alt={alt} onError={onImageFail} onLoad={onImageSuccess} />
  ),
}));
vi.mock("@acme/ui/virtualized-combobox", () => ({
  VirtualizedCombobox: ({
    value,
    options,
    onSelect,
  }: {
    value: string;
    options: { value: string; label: string }[];
    onSelect: (value: string) => void;
  }) => (
    <select value={value} onChange={(event) => onSelect(event.target.value)}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
  usePathname: () => "/territories",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
vi.mock("~/utils/hooks/use-auth", () => ({
  useAuth: () => ({ isNationAdmin: false }),
}));
vi.mock("~/app/admin-layout", () => ({
  default: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@acme/ui/toast", () => ({
  toast: { success: mocks.success, error: mocks.error },
}));
vi.mock("~/utils/store/modal", async (importOriginal) => ({
  ...(await importOriginal<typeof ModalStore>()),
  closeModal: mocks.close,
  openModal: mocks.open,
}));

// Keep real forms, schemas and React Query. Only the API boundary is replaced.
vi.mock("~/orpc/react", async () => ({
  ...(await import("@tanstack/react-query")),
  ORPCError: (await import("@orpc/client")).ORPCError,
  invalidateQueries: mocks.invalidate,
  orpc: {
    org: {
      byId: {
        queryOptions: ({
          input,
          enabled,
        }: {
          input: unknown;
          enabled: boolean;
        }) => ({
          queryKey: ["org", "byId", input],
          queryFn: () =>
            input && typeof input === "object" && "orgType" in input
              ? mocks.byId(input)
              : mocks.parentById(input),
          enabled,
        }),
      },
      all: {
        queryOptions: ({
          input,
          enabled,
        }: {
          input: unknown;
          enabled?: boolean;
        }) => ({
          enabled,
          queryKey: ["org", "all", input],
          queryFn: () => mocks.all(input),
        }),
      },
      crupdate: {
        mutationOptions: (options: object) => ({
          ...options,
          mutationFn: (input: Record<string, unknown>) => mocks.save(input),
        }),
      },
    },
    request: {
      canEditRegions: {
        queryOptions: ({
          input,
          enabled,
        }: {
          input: unknown;
          enabled: boolean;
        }) => ({
          queryKey: ["request", "canEditRegions", input],
          queryFn: () => mocks.canEditRegions(input),
          enabled,
        }),
      },
    },
  },
}));
// useFetchAllPages (used for the parent-options dropdown) calls the
// imperative client directly rather than going through orpc.org.all's
// queryOptions -- route it to the same mocks.all so existing
// mocks.all.mockResolvedValue/mockImplementation setups still apply.
vi.mock("~/orpc/client", () => ({
  client: {
    org: { all: (input: unknown) => mocks.all(input) },
    location: { all: (input: unknown) => mocks.locationAll(input) },
  },
}));

// Popover layout/focus are browser concerns. Native selects exercise the same
// controlled value, option ordering and onValueChange contract in jsdom.
vi.mock("@acme/ui/select", () => ({
  Select: ({
    value,
    onValueChange,
    children,
    disabled,
  }: {
    value?: string;
    onValueChange: (value: string) => void;
    children: ReactNode;
    disabled?: boolean;
  }) => (
    <select
      value={value}
      disabled={disabled}
      onChange={(event) => onValueChange(event.target.value)}
    >
      {children}
    </select>
  ),
  SelectTrigger: ({
    children: _children,
    ...props
  }: {
    children?: ReactNode;
    id?: string;
    "aria-describedby"?: string;
    "aria-invalid"?: boolean;
  }) => <button type="button" data-testid="select-trigger" {...props} />,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectGroup: ({ children }: { children: ReactNode }) => <>{children}</>,
  // A disabled option stands in for a group title so option order stays visible.
  SelectLabel: ({ children }: { children: ReactNode }) => (
    <option disabled value="">
      {children}
    </option>
  ),
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));
vi.mock("@acme/ui/dialog", () => ({
  Dialog: ({
    children,
    onOpenChange,
  }: {
    children: ReactNode;
    onOpenChange: (open: boolean) => void;
  }) => (
    <>
      <button type="button" onClick={() => onOpenChange(false)}>
        Close editor
      </button>
      {children}
    </>
  ),
  DialogContent: ({ children }: { children: ReactNode }) => (
    <div role="dialog">{children}</div>
  ),
  DialogHeader: ({ children }: { children: ReactNode }) => <>{children}</>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}));

const record = {
  id: 40,
  name: "Example Org",
  parentId: 2,
  defaultLocationId: 8,
  isActive: true,
  description: "Description",
  logoUrl: "https://example.com/logo.png",
  website: "https://example.com",
  email: "org@example.com",
  phone: "555-0100",
  twitter: null,
  facebook: null,
  instagram: null,
  lastAnnualReview: "2026-08-01",
  meta: { region_location_short_description: "Keep this metadata" },
};
const parents = [
  { id: 2, name: "Zulu", orgType: "sector", isActive: true },
  { id: 3, name: "Alpha", orgType: "sector", isActive: true },
];
const clients: QueryClient[] = [];

function createTestQueryClient() {
  const client = createQueryClient();
  const defaults = client.getDefaultOptions();
  client.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
    mutations: { ...defaults.mutations, retry: false },
  });
  clients.push(client);
  return client;
}

function mount(
  type: "nation" | "sector" | "territory" | "area" | "region" | "ao",
  id?: number,
  isProd = true,
) {
  const client = createTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <AdminOrgEditModal orgType={type} id={id} isProd={isProd} />
    </QueryClientProvider>,
  );
}
const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const save = () =>
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
const parentSelect = () =>
  screen.getAllByRole<HTMLSelectElement>("combobox")[0]!;
const parentOptions = () =>
  Array.from(parentSelect().options).filter((option) => !option.disabled);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.byId.mockResolvedValue({ org: record });
  mocks.parentById.mockResolvedValue({ org: null });
  mocks.canEditRegions.mockResolvedValue({ results: [{ success: true }] });
  mocks.all.mockResolvedValue({ orgs: parents });
  mocks.save.mockResolvedValue({ org: record });
  mocks.locationAll.mockResolvedValue({ locations: [], totalCount: 0 });
  // The region editor's Radix checkbox measures itself; jsdom has no
  // ResizeObserver.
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
});
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.clear());
  vi.unstubAllGlobals();
});

describe.each([
  {
    type: "territory" as const,
    label: "Territory",
    parentTypes: ["sector"],
    initialName: "",
    deletion: DeleteType.ORG,
  },
  {
    type: "sector" as const,
    label: "Sector",
    parentTypes: ["nation"],
    initialName: "Unknown",
    deletion: DeleteType.ORG,
  },
  {
    type: "area" as const,
    label: "Area",
    parentTypes: ["sector", "territory"],
    initialName: "",
    deletion: DeleteType.ORG,
  },
])("$label editor", ({ type, label, parentTypes, initialName, deletion }) => {
  it("loads the record and sorted parent options with the current selection", async () => {
    // Must stay the first edit-mode mount: React logs this warning once per module.
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      mount(type, record.id);
      await waitFor(() => expect(field("Name").value).toBe(record.name));
      expect(
        consoleError.mock.calls.some((args) =>
          args.some(
            (argument) =>
              typeof argument === "string" && argument.includes("uncontrolled"),
          ),
        ),
      ).toBe(false);
    } finally {
      consoleError.mockRestore();
    }
    expect(screen.getByRole("heading").textContent).toBe(`Edit ${label}`);
    expect(field("ID").disabled).toBe(true);
    expect(field("ID").value).toBe("40");
    await waitFor(() => expect(parentOptions().length).toBe(2));
    expect(parentOptions().map((option) => option.text)).toEqual([
      "Alpha",
      "Zulu",
    ]);
    expect(parentSelect().value).toBe("2");
    expect(mocks.byId).toHaveBeenCalledWith({ id: 40, orgType: type });
    expect(mocks.all).toHaveBeenCalledWith({
      orgTypes: parentTypes,
      statuses: ["active", "inactive"],
      pageIndex: 0,
      pageSize: 100,
    });
  });

  it("creates with the configured defaults and selected parent without a detail request", async () => {
    mount(type);
    expect(field("Name").value).toBe(initialName);
    expect(screen.getByRole("heading").textContent).toBe(`Add ${label}`);
    await waitFor(() => expect(parentOptions().length).toBe(2));
    fireEvent.change(field("Name"), { target: { value: "New Org" } });
    fireEvent.change(parentSelect(), { target: { value: "3" } });
    save();
    await waitFor(() =>
      expect(mocks.success).toHaveBeenCalledWith(`Successfully added ${type}`),
    );
    expect(mocks.byId).not.toHaveBeenCalled();
    const payload = mocks.save.mock.calls[0]![0];
    expect(payload).toMatchObject({
      name: "New Org",
      parentId: 3,
      orgType: type,
      meta: null,
    });
    expect(payload.id).toBeUndefined();
    if (type === "area") expect(payload.logoUrl).toBeNull();
    else expect(payload).not.toHaveProperty("logoUrl");
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });

  it("preserves untouched fields and the per-type logo payload on rename and reopen", async () => {
    const view = mount(type, 40);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    fireEvent.change(field("Name"), { target: { value: "Renamed Org" } });
    save();
    await waitFor(() =>
      expect(mocks.success).toHaveBeenCalledWith(
        `Successfully updated ${type}`,
      ),
    );
    const payload = mocks.save.mock.calls[0]![0];
    const { logoUrl, ...common } = record;
    expect(payload).toEqual({
      ...common,
      lastAnnualReview: undefined,
      name: "Renamed Org",
      orgType: type,
      ...(type === "area" ? { logoUrl } : {}),
    });
    expect(mocks.invalidate).toHaveBeenCalledWith("org");
    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    view.unmount();
    mocks.byId.mockResolvedValue({ org: { ...record, ...payload } });
    mount(type, 40);
    await waitFor(() => expect(field("Name").value).toBe("Renamed Org"));
  });

  it.each(["Name", "Email"])(
    "rejects invalid %s without a mutation or toast",
    async (label) => {
      mount(type, 40);
      await waitFor(() => expect(field("Name").value).toBe(record.name));
      fireEvent.change(field(label), {
        target: { value: label === "Name" ? "" : "invalid" },
      });
      // Submit directly so browser email validation does not mask schema behavior.
      fireEvent.submit(field("Name").closest("form")!);
      await screen.findByText(
        label === "Name" ? "Name is required" : "Invalid email format",
      );
      expect(mocks.save).not.toHaveBeenCalled();
      expect(mocks.error).not.toHaveBeenCalled();
    },
  );

  it("rejects creation without a parent selection", async () => {
    mount(type);
    fireEvent.change(field("Name"), { target: { value: "New Org" } });
    save();
    await screen.findByText("Invalid selection");
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it.each(["UNAUTHORIZED", "INTERNAL_SERVER_ERROR"])(
    "retains edits after %s and permits retry with one error toast",
    async (code) => {
      mocks.save.mockRejectedValueOnce(new ORPCError(code));
      mount(type, 40);
      await waitFor(() => expect(field("Name").value).toBe(record.name));
      fireEvent.change(field("Name"), { target: { value: "Retained edit" } });
      save();
      await waitFor(() => expect(mocks.error).toHaveBeenCalledTimes(1));
      expect(mocks.error).toHaveBeenCalledWith(
        code === "UNAUTHORIZED"
          ? `You are not authorized to update this ${type}`
          : `Failed to update ${type}`,
      );
      expect(field("Name").value).toBe("Retained edit");
      expect(mocks.close).not.toHaveBeenCalled();
      expect(mocks.refresh).not.toHaveBeenCalled();
      await screen.findByRole("button", { name: "Save Changes" });
      save();
      await waitFor(() => expect(mocks.success).toHaveBeenCalledTimes(1));
      expect(mocks.save).toHaveBeenCalledTimes(2);
      expect(mocks.error).toHaveBeenCalledTimes(1);
    },
  );

  it("cancels unsaved edits without a mutation", async () => {
    mount(type, 40);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    fireEvent.change(field("Name"), { target: { value: "Discard" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("opens the existing deactivate confirmation for an active record", async () => {
    mount(type, 40);
    fireEvent.click(
      await screen.findByRole("button", { name: `Deactivate ${label}` }),
    );
    expect(mocks.open).toHaveBeenCalledWith(
      ModalType.ADMIN_DELETE_CONFIRMATION,
      { id: 40, type: deletion, orgType: type },
    );
    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it.each([undefined, 40])(
    "omits deactivate for new or inactive records (%s)",
    async (id) => {
      mocks.byId.mockResolvedValue({ org: { ...record, isActive: false } });
      mount(type, id);
      if (id)
        await waitFor(() => expect(field("Name").value).toBe(record.name));
      expect(
        screen.queryByRole("button", { name: `Deactivate ${label}` }),
      ).toBeNull();
    },
  );
});

describe.each([
  { type: "sector", parentType: "nation" },
  { type: "territory", parentType: "sector" },
  { type: "area", parentType: "sector" },
  { type: "area", parentType: "territory" },
  { type: "ao", parentType: "region" },
] as const)(
  "$type inactive $parentType parent selection",
  ({ type, parentType }) => {
    beforeEach(() => {
      const choices = [
        { id: 3, name: "Zulu Active", orgType: parentType, isActive: true },
        { id: 2, name: "Middle Current", orgType: parentType, isActive: false },
        {
          id: 21,
          name: "Other Inactive",
          orgType: parentType,
          isActive: false,
        },
        { id: 4, name: "Alpha Active", orgType: parentType, isActive: true },
      ];
      // Model the API's active-only default so a missing status request reproduces
      // the empty current-parent selection instead of returning impossible data.
      mocks.all.mockImplementation(async (input) => {
        const query = input as {
          orgTypes: string[];
          statuses?: ("active" | "inactive")[];
        };
        const statuses = query.statuses ?? ["active"];
        const orgs = choices.filter(
          (parent) =>
            query.orgTypes.includes(parent.orgType) &&
            statuses.includes(parent.isActive ? "active" : "inactive"),
        );
        return { orgs, total: orgs.length };
      });
    });

    it("displays and saves the inactive current parent, excluding unrelated inactive choices", async () => {
      mount(type, record.id);
      await waitFor(() => expect(field("Name").value).toBe(record.name));
      await waitFor(() => expect(parentSelect().value).toBe("2"));
      expect(parentSelect().selectedOptions[0]?.text).toBe(
        "Middle Current (inactive)",
      );
      expect(parentOptions().map((option) => option.text)).toEqual(
        type === "ao"
          ? ["Zulu Active", "Middle Current (inactive)", "Alpha Active"]
          : ["Alpha Active", "Middle Current (inactive)", "Zulu Active"],
      );
      fireEvent.change(field("Name"), { target: { value: "Renamed Org" } });
      save();

      await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
      expect(mocks.save.mock.calls[0]![0]).toMatchObject({
        id: record.id,
        name: "Renamed Org",
        orgType: type,
        parentId: record.parentId,
      });
      expect(mocks.parentById).not.toHaveBeenCalled();
      expect(mocks.canEditRegions).not.toHaveBeenCalled();
    });

    it("allows changing the inactive current parent to an active parent", async () => {
      mount(type, record.id);
      await waitFor(() => expect(parentSelect().value).toBe("2"));
      fireEvent.change(parentSelect(), { target: { value: "4" } });
      save();

      await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
      expect(mocks.save.mock.calls[0]![0]).toMatchObject({
        id: record.id,
        orgType: type,
        parentId: 4,
      });
    });

    it("offers only active parents when creating, preserving the picker order", async () => {
      mount(type);

      await waitFor(() => expect(parentOptions()).toHaveLength(2));
      expect(parentOptions().map((option) => option.text)).toEqual(
        type === "ao"
          ? ["Zulu Active", "Alpha Active"]
          : ["Alpha Active", "Zulu Active"],
      );
      expect(mocks.byId).not.toHaveBeenCalled();
      expect(mocks.parentById).not.toHaveBeenCalled();
    });
  },
);

describe("Area parent selection", () => {
  const sectorsAndTerritories = [
    { id: 2, name: "Zulu Sector", orgType: "sector", isActive: true },
    { id: 3, name: "Alpha Sector", orgType: "sector", isActive: true },
    { id: 12, name: "Beta Territory", orgType: "territory", isActive: true },
    { id: 11, name: "Alpha Territory", orgType: "territory", isActive: true },
  ];
  const areaUnder = (parentId: number) =>
    mocks.byId.mockResolvedValue({ org: { ...record, parentId } });
  const savedParent = async () => {
    save();
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    return mocks.save.mock.calls[0]![0].parentId;
  };

  beforeEach(() => {
    mocks.all.mockResolvedValue({ orgs: sectorsAndTerritories });
  });

  it("labels the selector for both types and groups sectors above territories, each sorted by name", async () => {
    mount("area");

    await waitFor(() => expect(parentSelect().options.length).toBe(6));
    expect(screen.getByText("Sector or Territory")).toBeTruthy();
    expect(mocks.all).toHaveBeenCalledWith({
      orgTypes: ["sector", "territory"],
      statuses: ["active", "inactive"],
      pageIndex: 0,
      pageSize: 100,
    });
    expect(
      Array.from(parentSelect().options).map((option) => [
        option.disabled ? "group" : "org",
        option.text,
      ]),
    ).toEqual([
      ["group", "Sectors"],
      ["org", "Alpha Sector"],
      ["org", "Zulu Sector"],
      ["group", "Territories"],
      ["org", "Alpha Territory"],
      ["org", "Beta Territory"],
    ]);
  });

  it("omits a group with no organizations", async () => {
    mocks.all.mockResolvedValue({
      orgs: sectorsAndTerritories.filter((org) => org.orgType === "sector"),
    });
    mount("area");

    await waitFor(() => expect(parentSelect().options.length).toBe(3));
    expect(
      Array.from(parentSelect().options).map((option) => option.text),
    ).toEqual(["Sectors", "Alpha Sector", "Zulu Sector"]);
  });

  it("keeps an area under a sector editable and saves the same parent", async () => {
    areaUnder(2);
    mount("area", record.id);

    await waitFor(() => expect(field("Name").value).toBe(record.name));
    await waitFor(() => expect(parentSelect().value).toBe("2"));

    expect(await savedParent()).toBe(2);
  });

  it("selects the territory of an area under a territory and moves it to a sector", async () => {
    areaUnder(12);
    mount("area", record.id);

    await waitFor(() => expect(parentSelect().value).toBe("12"));
    fireEvent.change(parentSelect(), { target: { value: "3" } });

    expect(await savedParent()).toBe(3);
  });

  it("moves an area under a sector to a territory", async () => {
    areaUnder(2);
    mount("area", record.id);

    await waitFor(() => expect(parentSelect().value).toBe("2"));
    fireEvent.change(parentSelect(), { target: { value: "11" } });

    expect(await savedParent()).toBe(11);
  });

  it("keeps single-parent editors as a flat, ungrouped list", async () => {
    mocks.all.mockResolvedValue({
      orgs: sectorsAndTerritories.filter((org) => org.orgType === "sector"),
    });
    mount("territory");

    await waitFor(() => expect(parentSelect().options.length).toBe(2));
    expect(
      Array.from(parentSelect().options).every((option) => !option.disabled),
    ).toBe(true);
    expect(screen.getByText("Sector")).toBeTruthy();
  });
});

describe("Region Area or Territory parent selection", () => {
  const regionParents = [
    { id: 2, name: "Zulu Area", orgType: "area", isActive: true },
    { id: 3, name: "Alpha Area", orgType: "area", isActive: true },
    { id: 12, name: "Beta Territory", orgType: "territory", isActive: true },
    { id: 11, name: "Alpha Territory", orgType: "territory", isActive: true },
  ];

  beforeEach(() => {
    mocks.all.mockResolvedValue({ orgs: regionParents, total: 4 });
  });

  it("groups sorted Areas before Territories without offering other parent types", async () => {
    mount("region");

    await waitFor(() => expect(parentSelect().options.length).toBe(6));
    expect(screen.getByText("Area or Territory")).toBeTruthy();
    expect(mocks.all).toHaveBeenCalledWith({
      orgTypes: ["area", "territory"],
      statuses: ["active", "inactive"],
      onlyMine: true,
      pageIndex: 0,
      pageSize: 100,
    });
    expect(
      Array.from(parentSelect().options).map((option) => [
        option.disabled ? "group" : "org",
        option.text,
      ]),
    ).toEqual([
      ["group", "Areas"],
      ["org", "Alpha Area"],
      ["org", "Zulu Area"],
      ["group", "Territories"],
      ["org", "Alpha Territory"],
      ["org", "Beta Territory"],
    ]);
  });

  it.each([2, 12])("saves an unchanged current parent %i", async (parentId) => {
    mocks.byId.mockResolvedValue({ org: { ...record, parentId } });
    mount("region", record.id);
    await waitFor(() => expect(parentSelect().value).toBe(String(parentId)));

    save();

    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({
      id: record.id,
      orgType: "region",
      parentId,
      logoUrl: record.logoUrl,
      meta: record.meta,
      email: record.email,
    });
  });

  it.each([
    {
      saved: undefined,
      title: "Turn on the password vault?",
      action: "Turn on",
      enabled: true,
    },
    {
      saved: true,
      title: "Turn off the password vault?",
      action: "Turn off",
      enabled: false,
    },
  ])(
    "confirms then saves password vault $enabled, keeping other metadata",
    async ({ saved, title, action, enabled }) => {
      const meta = { ...record.meta, password_vault_enabled: saved };
      mocks.byId.mockResolvedValue({ org: { ...record, parentId: 2, meta } });
      mount("region", record.id);
      await waitFor(() => expect(parentSelect().value).toBe("2"));
      const checkbox = screen.getByRole("checkbox", { name: "Password vault" });
      expect(checkbox.getAttribute("aria-checked")).toBe(String(!enabled));

      if (enabled) {
        expect(
          screen
            .getByRole("link", { name: "the Password Vault help guide" })
            .getAttribute("href"),
        ).toBe("https://help.f3nation.com/admin/password-vault/");
      }

      fireEvent.click(checkbox);
      expect(await screen.findByText(title)).toBeTruthy();
      if (enabled) {
        expect(screen.getByText(/within the next hour/)).toBeTruthy();
        expect(
          within(screen.getByRole("alertdialog"))
            .getByRole("link", { name: "the Password Vault help guide" })
            .getAttribute("href"),
        ).toBe("https://help.f3nation.com/admin/password-vault/");
      } else {
        expect(screen.getByText(/Passwords will not be deleted/)).toBeTruthy();
      }
      fireEvent.click(screen.getByRole("button", { name: action }));
      await waitFor(() =>
        expect(checkbox.getAttribute("aria-checked")).toBe(String(enabled)),
      );
      save();

      await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
      expect(mocks.save.mock.calls[0]![0].meta).toEqual({
        ...record.meta,
        password_vault_enabled: enabled,
      });
    },
  );

  it("saves an untouched, unchecked vault on a region that never stored it", async () => {
    mocks.byId.mockResolvedValue({
      org: { ...record, parentId: 2, meta: { keepMe: "present" } },
    });
    mount("region", record.id);
    await waitFor(() => expect(parentSelect().value).toBe("2"));
    expect(
      screen
        .getByRole("checkbox", { name: "Password vault" })
        .getAttribute("aria-checked"),
    ).toBe("false");

    save();

    await waitFor(() => expect(mocks.success).toHaveBeenCalledTimes(1));
    const meta = mocks.save.mock.calls[0]![0].meta as Record<string, unknown>;
    expect(meta.keepMe).toBe("present");
    expect(meta.password_vault_enabled ?? null).toBeNull();
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it("leaves the password vault unchanged when the confirmation is cancelled", async () => {
    mocks.byId.mockResolvedValue({ org: { ...record, parentId: 2 } });
    mount("region", record.id);
    await waitFor(() => expect(parentSelect().value).toBe("2"));
    const checkbox = screen.getByRole("checkbox", { name: "Password vault" });

    fireEvent.click(checkbox);
    expect(await screen.findByText(/within the next hour/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByText("Turn on the password vault?")).toBeNull(),
    );
    expect(checkbox.getAttribute("aria-checked")).toBe("false");
    save();

    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0].meta).toEqual(record.meta);
  });

  it("sends what the vault box shows on a retry after a failed save", async () => {
    mocks.save.mockImplementation(async (input) => {
      if (input.id == null) return { org: { ...record, id: 60 } };
      return { org: { ...record, ...input } };
    });
    mocks.upload.mockRejectedValueOnce(new Error("Upload failed"));
    const view = mount("region");
    fireEvent.change(field("Name"), { target: { value: "New region" } });
    await waitFor(() => expect(parentOptions().length).toBeGreaterThan(0));
    fireEvent.change(parentSelect(), { target: { value: "2" } });
    fireEvent.change(view.container.querySelector('input[type="file"]')!, {
      target: {
        files: [new File(["synthetic"], "logo.png", { type: "image/png" })],
      },
    });
    const checkbox = screen.getByRole("checkbox", { name: "Password vault" });
    fireEvent.click(checkbox);
    fireEvent.click(await screen.findByRole("button", { name: "Turn on" }));
    save();
    await waitFor(() => expect(mocks.error).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0].meta).toMatchObject({
      password_vault_enabled: true,
    });

    // The retry sends the box as it now stands, whatever the failed save stored.
    fireEvent.click(checkbox);
    save();

    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
    expect(mocks.save.mock.calls[1]![0]).toMatchObject({
      id: 60,
      meta: { password_vault_enabled: false },
    });
  });

  it("undoes an unsaved password vault change without asking again", async () => {
    mocks.byId.mockResolvedValue({ org: { ...record, parentId: 2 } });
    mount("region", record.id);
    await waitFor(() => expect(parentSelect().value).toBe("2"));
    const checkbox = screen.getByRole("checkbox", { name: "Password vault" });
    fireEvent.click(checkbox);
    fireEvent.click(await screen.findByRole("button", { name: "Turn on" }));
    await waitFor(() =>
      expect(checkbox.getAttribute("aria-checked")).toBe("true"),
    );

    fireEvent.click(checkbox);

    expect(checkbox.getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByText("Turn off the password vault?")).toBeNull();
  });

  it.each(["nation", "sector", "territory", "area", "ao"] as const)(
    "offers no password vault on the %s editor",
    async (type) => {
      mount(type);
      await waitFor(() => expect(field("Name")).toBeTruthy());
      expect(
        screen.queryByRole("checkbox", { name: "Password vault" }),
      ).toBeNull();
    },
  );

  it("sends an untouched password vault with every save", async () => {
    mocks.byId.mockResolvedValue({
      org: {
        ...record,
        parentId: 2,
        meta: { ...record.meta, password_vault_enabled: true },
      },
    });
    mount("region", record.id);
    await waitFor(() => expect(parentSelect().value).toBe("2"));
    expect(
      screen
        .getByRole("checkbox", { name: "Password vault" })
        .getAttribute("aria-checked"),
    ).toBe("true");

    save();

    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0].meta).toEqual({
      ...record.meta,
      password_vault_enabled: true,
    });
  });

  it.each(["area", "territory"])(
    "retains the inactive current %s but excludes other inactive parent choices",
    async (orgType) => {
      const current = {
        id: 20,
        name: "Inactive Current Parent",
        orgType,
        isActive: false,
      };
      mocks.all.mockResolvedValue({
        orgs: [
          ...regionParents,
          current,
          { ...current, id: 21, name: "Other Inactive Area", orgType: "area" },
          {
            ...current,
            id: 22,
            name: "Other Inactive Territory",
            orgType: "territory",
          },
        ],
        total: 7,
      });
      mocks.byId.mockResolvedValue({
        org: { ...record, parentId: current.id },
      });
      mount("region", record.id);

      await waitFor(() => {
        expect(parentSelect().value).toBe(String(current.id));
        expect(parentSelect().selectedOptions[0]?.text).toBe(
          "Inactive Current Parent (inactive)",
        );
      });
      expect(parentOptions().map((option) => option.value)).toEqual(
        expect.arrayContaining(["2", "3", "11", "12", "20"]),
      );
      expect(parentOptions()).toHaveLength(5);
      save();
      await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
      expect(mocks.save.mock.calls[0]![0].parentId).toBe(current.id);
    },
  );

  it("offers only active parents when creating a Region", async () => {
    mocks.all.mockResolvedValue({
      orgs: [
        ...regionParents,
        { id: 20, name: "Inactive Area", orgType: "area", isActive: false },
        {
          id: 21,
          name: "Inactive Territory",
          orgType: "territory",
          isActive: false,
        },
      ],
      total: 6,
    });
    mount("region");

    await waitFor(() => expect(parentOptions()).toHaveLength(4));
    expect(
      parentOptions()
        .map((option) => option.value)
        .sort(),
    ).toEqual(["11", "12", "2", "3"]);
  });

  it.each([2, 12])(
    "creates beneath parent %i with the existing two-save flow",
    async (parentId) => {
      mocks.save.mockImplementation(async (input) => ({
        org: { ...input, id: 55 },
      }));
      mount("region");
      await waitFor(() => expect(parentOptions()).toHaveLength(4));
      fireEvent.change(field("Name"), { target: { value: "New Region" } });
      fireEvent.change(parentSelect(), { target: { value: String(parentId) } });

      save();

      await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
      expect(mocks.save.mock.calls[0]![0]).toMatchObject({
        name: "New Region",
        orgType: "region",
        parentId,
        meta: null,
      });
      expect(mocks.save.mock.calls[1]![0]).toMatchObject({
        id: 55,
        name: "New Region",
        orgType: "region",
        parentId,
        meta: null,
      });
      expect(mocks.upload).not.toHaveBeenCalled();
    },
  );

  it.each([
    [2, 12],
    [12, 2],
  ])(
    "moves from parent %i to %i and retains the saved parent on reopening",
    async (oldParent, newParent) => {
      mocks.byId.mockResolvedValue({ org: { ...record, parentId: oldParent } });
      const view = mount("region", record.id);
      await waitFor(() => expect(parentSelect().value).toBe(String(oldParent)));
      fireEvent.change(parentSelect(), {
        target: { value: String(newParent) },
      });
      save();

      await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
      const saved = mocks.save.mock.calls[0]![0];
      expect(saved).toMatchObject({
        id: record.id,
        orgType: "region",
        parentId: newParent,
        logoUrl: record.logoUrl,
        meta: record.meta,
      });
      view.unmount();
      mocks.byId.mockResolvedValue({ org: saved });
      mount("region", record.id);
      await waitFor(() => expect(parentSelect().value).toBe(String(newParent)));
    },
  );

  it("allows a non-nation-admin with source and destination access to move to an editable parent", async () => {
    mocks.all.mockResolvedValue({ orgs: [regionParents[2]], total: 1 });
    mocks.parentById.mockResolvedValue({ org: regionParents[0] });
    mount("region", record.id);
    await waitFor(() => expect(parentSelect().value).toBe("2"));
    await waitFor(() => expect(parentSelect().disabled).toBe(false));
    expect(mocks.canEditRegions).toHaveBeenCalledWith({ orgIds: [record.id] });
    expect(mocks.parentById).toHaveBeenCalledWith({ id: 2 });
    expect(parentOptions().map((option) => option.value)).toEqual(["2", "12"]);

    fireEvent.change(parentSelect(), { target: { value: "12" } });
    save();

    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0].parentId).toBe(12);
  });

  it.each(["area", "territory"])(
    "preserves an inaccessible inactive current %s for an ordinary unchanged-parent save",
    async (orgType) => {
      const current = {
        id: 20,
        name: "Inactive Current Parent",
        orgType,
        isActive: false,
      };
      mocks.byId.mockResolvedValue({
        org: { ...record, parentId: current.id },
      });
      mocks.parentById.mockResolvedValue({ org: current });
      mocks.all.mockResolvedValue({ orgs: [], total: 0 });
      mount("region", record.id);
      await waitFor(() => {
        expect(parentSelect().value).toBe("20");
        expect(parentSelect().selectedOptions[0]?.text).toBe(
          "Inactive Current Parent (inactive)",
        );
      });
      expect(parentSelect().disabled).toBe(true);
      expect(parentOptions().map((option) => option.value)).toEqual(["20"]);
      await waitFor(() =>
        expect(
          screen.getByRole<HTMLButtonElement>("button", {
            name: "Save Changes",
          }).disabled,
        ).toBe(false),
      );
      fireEvent.change(field("Name"), { target: { value: "Renamed Region" } });
      save();

      await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
      expect(mocks.save.mock.calls[0]![0]).toMatchObject({
        name: "Renamed Region",
        parentId: current.id,
      });
    },
  );

  it("does not permit a move with destination access alone", async () => {
    mocks.canEditRegions.mockResolvedValue({ results: [{ success: false }] });
    mount("region", record.id);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    expect(parentSelect().disabled).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Save Changes" })
        .disabled,
    ).toBe(true);
    fireEvent.change(parentSelect(), { target: { value: "12" } });
    expect(
      screen.queryByRole("button", { name: "Keep current parent" }),
    ).toBeNull();
    fireEvent.submit(field("Name").closest("form")!);

    await waitFor(() =>
      expect(mocks.error).toHaveBeenCalledWith(
        "You are not authorized to update this region",
      ),
    );
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it.each(["pending", "failed"])(
    "permits an ordinary unchanged-parent save while source access is %s",
    async (state) => {
      if (state === "pending") {
        mocks.canEditRegions.mockImplementation(
          () => new Promise(() => undefined),
        );
      } else {
        mocks.canEditRegions.mockRejectedValue(
          new Error("Permission unavailable"),
        );
      }
      mount("region", record.id);
      await waitFor(() => expect(field("Name").value).toBe(record.name));
      if (state === "failed") {
        await screen.findByText(
          "Unable to verify Region access. You can save other changes with the current parent; parent changes are unavailable.",
        );
      }
      expect(parentSelect().disabled).toBe(true);
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Save Changes" })
          .disabled,
      ).toBe(false);
      fireEvent.change(field("Name"), { target: { value: "Renamed Region" } });
      save();

      await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
      expect(mocks.save.mock.calls[0]![0]).toMatchObject({
        id: record.id,
        name: "Renamed Region",
        parentId: record.parentId,
      });
    },
  );

  it.each(["pending", "failed"])(
    "rejects an injected parent change while source access is %s",
    async (state) => {
      if (state === "pending") {
        mocks.canEditRegions.mockImplementation(
          () => new Promise(() => undefined),
        );
      } else {
        mocks.canEditRegions.mockRejectedValue(
          new Error("Permission unavailable"),
        );
      }
      mount("region", record.id);
      await waitFor(() => expect(parentSelect().value).toBe("2"));
      expect(parentSelect().disabled).toBe(true);
      fireEvent.change(parentSelect(), { target: { value: "12" } });
      fireEvent.submit(field("Name").closest("form")!);

      await waitFor(() =>
        expect(mocks.error).toHaveBeenCalledWith(
          "Region access must be verified before changing the parent",
        ),
      );
      expect(mocks.save).not.toHaveBeenCalled();
    },
  );

  it("displays and preserves the current parent while its lookup is pending or failed", async () => {
    mocks.all.mockResolvedValue({ orgs: [], total: 0 });
    let rejectParent: (error: Error) => void = () => undefined;
    mocks.parentById.mockReturnValue(
      new Promise((_, reject) => {
        rejectParent = reject;
      }),
    );
    mount("region", record.id);
    await waitFor(() =>
      expect(mocks.parentById).toHaveBeenCalledWith({ id: 2 }),
    );
    await waitFor(() => expect(parentSelect().value).toBe("2"));
    expect(parentSelect().selectedOptions[0]?.text).toBe(
      "Loading current parent…",
    );
    expect(parentSelect().disabled).toBe(true);
    fireEvent.change(field("Name"), { target: { value: "Renamed Region" } });

    await act(async () => {
      rejectParent(new Error("Current parent unavailable"));
    });
    await waitFor(() =>
      expect(parentSelect().selectedOptions[0]?.text).toBe("Current parent"),
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(field("Name").value).toBe("Renamed Region");
    save();

    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({
      id: record.id,
      name: "Renamed Region",
      parentId: record.parentId,
    });
  });

  it.each([false, true])(
    "preserves loaded Region edits and an unchanged-parent save after a failed record refetch (parent changed=%s)",
    async (changedParent) => {
      mount("region", record.id);
      await waitFor(() => expect(parentSelect().disabled).toBe(false));
      fireEvent.change(field("Name"), { target: { value: "Renamed Region" } });
      if (changedParent) {
        fireEvent.change(parentSelect(), { target: { value: "12" } });
      }
      mocks.byId.mockRejectedValue(new Error("Region unavailable"));
      const client = clients.at(-1)!;
      const queryKey = ["org", "byId", { id: record.id, orgType: "region" }];
      await act(async () => {
        await client.invalidateQueries({ queryKey });
      });
      await waitFor(() =>
        expect(client.getQueryState(queryKey)?.status).toBe("error"),
      );
      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(field("Name").value).toBe("Renamed Region");
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Save Changes" })
          .disabled,
      ).toBe(false);
      if (changedParent) {
        fireEvent.click(
          screen.getByRole("button", { name: "Keep current parent" }),
        );
      }
      expect(parentSelect().value).toBe(String(record.parentId));
      save();

      await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
      expect(mocks.save.mock.calls[0]![0]).toMatchObject({
        id: record.id,
        name: "Renamed Region",
        parentId: record.parentId,
      });
    },
  );

  it.each(["pending", "failed", "missing"])(
    "does not submit an edit as creation when the Region record is %s",
    async (state) => {
      if (state === "pending") {
        mocks.byId.mockImplementation(() => new Promise(() => undefined));
      } else if (state === "failed") {
        mocks.byId.mockRejectedValue(new Error("Region unavailable"));
      } else {
        mocks.byId.mockResolvedValue({ org: null });
      }
      mount("region", record.id);
      const message =
        state === "pending"
          ? "Loading Region details. Wait before saving."
          : state === "failed"
            ? "Unable to load this Region. Try again before saving."
            : "This Region could not be found. Reload before saving.";
      await screen.findByText(message);
      await waitFor(() => expect(parentOptions()).toHaveLength(4));
      expect(screen.getByRole("heading").textContent).toBe("Edit Region");
      expect(parentSelect().disabled).toBe(true);
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Save Changes" })
          .disabled,
      ).toBe(true);
      fireEvent.change(field("Name"), {
        target: { value: "Attempted create" },
      });
      fireEvent.change(parentSelect(), { target: { value: "12" } });
      expect(
        screen.queryByRole("button", { name: "Keep current parent" }),
      ).toBeNull();
      fireEvent.submit(field("Name").closest("form")!);

      await waitFor(() => expect(mocks.error).toHaveBeenCalledWith(message));
      expect(mocks.save).not.toHaveBeenCalled();
      expect(mocks.upload).not.toHaveBeenCalled();
    },
  );

  it("locks the parent picker when only the current active editable parent is available and still saves ordinary changes", async () => {
    mocks.all.mockResolvedValue({ orgs: [regionParents[0]], total: 1 });
    mount("region", record.id);
    await screen.findByText(
      "No other editable Area or Territory is available. The current parent is retained, and you can save other Region details.",
    );
    expect(parentSelect().disabled).toBe(true);
    expect(parentSelect().value).toBe("2");
    fireEvent.change(field("Name"), { target: { value: "Renamed Region" } });
    save();

    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({
      id: record.id,
      name: "Renamed Region",
      parentId: record.parentId,
    });
  });

  it("keeps an unchanged-parent save available when destination access cannot be loaded", async () => {
    mocks.parentById.mockResolvedValue({ org: regionParents[0] });
    mocks.all.mockRejectedValue(new Error("Parent options unavailable"));
    mount("region", record.id);
    await screen.findByText(
      "Unable to load editable parent choices. Try again before changing the parent.",
    );
    expect(parentSelect().disabled).toBe(true);
    expect(parentSelect().value).toBe("2");
    save();

    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0].parentId).toBe(2);
  });

  it.each(["edit", "create"])(
    "rejects a stale chosen destination after a failed parent-choice refetch (%s)",
    async (mode) => {
      mount("region", mode === "edit" ? record.id : undefined);
      await waitFor(() => expect(parentSelect().disabled).toBe(false));
      if (mode === "create") {
        fireEvent.change(field("Name"), { target: { value: "New Region" } });
      }
      fireEvent.change(parentSelect(), { target: { value: "12" } });
      mocks.all.mockRejectedValue(new Error("Parent options unavailable"));
      await act(async () => {
        await clients.at(-1)!.invalidateQueries({ queryKey: [["org", "all"]] });
      });
      await screen.findByText(
        "Unable to load editable parent choices. Try again before changing the parent.",
      );
      expect(parentSelect().value).toBe("12");
      expect(parentSelect().disabled).toBe(true);
      if (mode === "create") {
        expect(
          screen.queryByRole("button", { name: "Keep current parent" }),
        ).toBeNull();
      }
      save();

      await waitFor(() =>
        expect(mocks.error).toHaveBeenCalledWith(
          "Unable to load editable parent choices. Try again before changing the parent.",
        ),
      );
      expect(mocks.save).not.toHaveBeenCalled();
    },
  );

  it.each(["parent choices", "source access"])(
    "restores the current parent without losing detail edits after a failed %s refetch",
    async (lookup) => {
      mount("region", record.id);
      await waitFor(() =>
        expect(parentSelect().value).toBe(String(record.parentId)),
      );
      await waitFor(() => expect(parentSelect().disabled).toBe(false));
      expect(
        screen.queryByRole("button", { name: "Keep current parent" }),
      ).toBeNull();
      fireEvent.change(field("Name"), { target: { value: "Renamed Region" } });
      fireEvent.change(field("Website"), {
        target: { value: "https://renamed.example.com" },
      });
      fireEvent.change(parentSelect(), { target: { value: "12" } });

      if (lookup === "parent choices") {
        mocks.all.mockRejectedValue(new Error("Parent options unavailable"));
      } else {
        mocks.canEditRegions.mockRejectedValue(
          new Error("Permission unavailable"),
        );
      }
      await act(async () => {
        await clients.at(-1)!.invalidateQueries({
          queryKey:
            lookup === "parent choices"
              ? [["org", "all"]]
              : ["request", "canEditRegions"],
        });
      });
      const message =
        lookup === "parent choices"
          ? "Unable to load editable parent choices. Try again before changing the parent."
          : "Unable to verify Region access. You can save other changes with the current parent; parent changes are unavailable.";
      await screen.findByText(message);
      expect(parentSelect().value).toBe("12");
      expect(parentSelect().disabled).toBe(true);
      save();
      await waitFor(() =>
        expect(mocks.error).toHaveBeenCalledWith(
          lookup === "parent choices"
            ? message
            : "Region access must be verified before changing the parent",
        ),
      );
      expect(mocks.save).not.toHaveBeenCalled();

      fireEvent.click(
        screen.getByRole("button", { name: "Keep current parent" }),
      );
      expect(parentSelect().value).toBe(String(record.parentId));
      expect(parentSelect().disabled).toBe(true);
      expect(field("Name").value).toBe("Renamed Region");
      expect(field("Website").value).toBe("https://renamed.example.com");
      expect(
        screen.queryByRole("button", { name: "Keep current parent" }),
      ).toBeNull();
      expect(mocks.save).not.toHaveBeenCalled();
      save();

      await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
      const { lastAnnualReview: _review, ...stored } = record;
      const sent = mocks.save.mock.calls[0]![0];
      expect(sent).toMatchObject({
        ...stored,
        orgType: "region",
        name: "Renamed Region",
        website: "https://renamed.example.com",
      });
      expect(sent).not.toHaveProperty("lastAnnualReview");
    },
  );

  it("rejects a parent outside the editable destination choices before submitting", async () => {
    mocks.all.mockResolvedValue({ orgs: [regionParents[2]], total: 1 });
    mocks.parentById.mockResolvedValue({ org: regionParents[0] });
    mount("region", record.id);
    await waitFor(() => expect(parentSelect().disabled).toBe(false));
    // Simulate a value injected past the disabled/filtered select boundary.
    const unavailable = document.createElement("option");
    unavailable.value = "99";
    parentSelect().append(unavailable);
    fireEvent.change(parentSelect(), { target: { value: "99" } });
    save();

    await waitFor(() =>
      expect(mocks.error).toHaveBeenCalledWith(
        "You need editor or admin access to the selected Area or Territory",
      ),
    );
    expect(mocks.save).not.toHaveBeenCalled();
  });
});

describe("Nation exceptions", () => {
  it("omits parent, logo and deactivation while retaining common values", async () => {
    mount("nation", 40);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    expect(screen.getAllByRole("combobox")).toHaveLength(1);
    expect(mocks.all).not.toHaveBeenCalled();
    expect(screen.queryByText("Logo")).toBeNull();
    expect(screen.queryByText("Deactivate Nation")).toBeNull();
    save();
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    const { parentId: _parent, logoUrl: _logo, ...common } = record;
    expect(mocks.save.mock.calls[0]![0]).toEqual({
      ...common,
      lastAnnualReview: undefined,
      parentId: undefined,
      orgType: "nation",
    });
  });
  it("retains the distinct mutation and submit error feedback and permits retry", async () => {
    mocks.save.mockRejectedValueOnce(new ORPCError("UNAUTHORIZED"));
    mount("nation", 40);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    save();
    await waitFor(() =>
      expect(mocks.error.mock.calls).toEqual([
        ["You are not authorized to update this nation"],
        ["Failed to update nation"],
      ]),
    );
    expect(field("Name").value).toBe(record.name);
    save();
    await waitFor(() =>
      expect(mocks.success).toHaveBeenCalledWith("Successfully updated nation"),
    );
  });
});

describe.each(["nation", "region", "ao"] as const)(
  "%s additional validation",
  (type) => {
    it("shows field errors and the existing validation toast without saving", async () => {
      mount(type);
      save();
      await screen.findByText("Name is required");
      expect(mocks.error).toHaveBeenCalledExactlyOnceWith(
        `Failed to update ${type}`,
      );
      expect(mocks.save).not.toHaveBeenCalled();
    });
  },
);

it("rejects an invalid AO parent selection without replacing its saved parent", async () => {
  mount("ao", record.id);
  await waitFor(() => expect(field("Name").value).toBe(record.name));
  fireEvent.change(parentSelect(), { target: { value: "" } });
  expect(mocks.error).toHaveBeenCalledExactlyOnceWith("Invalid orgId");
  save();
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
  expect(mocks.save.mock.calls[0]![0]).toMatchObject({
    id: 40,
    parentId: record.parentId,
  });
});

it("keeps an AO draft and supplies fallback feedback for a non-Error save rejection", async () => {
  mocks.save.mockRejectedValueOnce({ code: "SYNTHETIC_FAILURE" });
  mount("ao", record.id);
  await waitFor(() => expect(field("Name").value).toBe(record.name));
  fireEvent.change(field("Name"), { target: { value: "Retry this draft" } });
  save();
  await waitFor(() =>
    expect(mocks.error).toHaveBeenCalledWith("Failed to update ao"),
  );
  expect(field("Name").value).toBe("Retry this draft");
  save();
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
  expect(mocks.save.mock.calls[1]![0]).toMatchObject({
    id: 40,
    name: "Retry this draft",
  });
});

it.each(["region", "ao"] as const)(
  "hydrates the existing %s ID after an edit made during its initial request",
  async (type) => {
    let resolveRecord!: (value: unknown) => void;
    mocks.byId.mockReturnValue(
      new Promise((resolve) => {
        resolveRecord = resolve;
      }),
    );
    mount(type, record.id);
    fireEvent.change(field("Name"), {
      target: { value: "Typed before loading" },
    });
    await act(async () => {
      resolveRecord({ org: record });
    });
    await waitFor(() => expect(field("ID").value).toBe("40"));
    expect(field("Name").value).toBe("Typed before loading");
    fireEvent.change(field("Name"), { target: { value: "Loaded draft" } });
    save();
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({
      id: 40,
      name: "Loaded draft",
      orgType: type,
    });
  },
);

it.each([null, {}])(
  "preserves untouched Region metadata %j on a name edit",
  async (meta) => {
    mocks.byId.mockResolvedValue({ org: { ...record, meta } });
    mount("region", record.id);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    fireEvent.change(field("Name"), { target: { value: "Name only" } });
    save();
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({
      id: 40,
      name: "Name only",
      meta,
    });
    expect(mocks.save.mock.calls[0]![0].meta).toEqual(meta);
  },
);

it.each([null, { region_location_short_description: "Original" }])(
  "merges nested edits with concurrent metadata from %j",
  async (meta) => {
    mocks.byId.mockResolvedValue({ org: { ...record, meta } });
    mount("region", record.id);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    fireEvent.change(field("Short Location Description"), {
      target: { value: "My description" },
    });
    // Reverting an unrelated field recomputes nested dirty state from defaults.
    fireEvent.change(field("Name"), { target: { value: "Temporary" } });
    fireEvent.change(field("Name"), { target: { value: record.name } });
    mocks.byId.mockResolvedValue({
      org: {
        ...record,
        meta: {
          region_location_short_description: "Concurrent description",
          password_vault_enabled: true,
          external_setting: "Keep me",
        },
      },
    });
    await act(async () => {
      await clients.at(-1)!.invalidateQueries({ queryKey: ["org", "byId"] });
      await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    });
    expect(field("Short Location Description").value).toBe("My description");
    expect(
      screen
        .getByRole("checkbox", { name: "Password vault" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    save();
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({
      id: 40,
      meta: {
        region_location_short_description: "My description",
        password_vault_enabled: true,
        external_setting: "Keep me",
      },
    });
  },
);

it.each([true, false])(
  "adopts a concurrent vault change to %s when only the name was edited",
  async (enabled) => {
    mocks.byId.mockResolvedValue({
      org: {
        ...record,
        meta: { ...record.meta, password_vault_enabled: !enabled },
      },
    });
    mount("region", record.id);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    fireEvent.change(field("Name"), { target: { value: "My name edit" } });
    mocks.byId.mockResolvedValue({
      org: {
        ...record,
        meta: { ...record.meta, password_vault_enabled: enabled },
      },
    });
    await act(async () => {
      await clients.at(-1)!.invalidateQueries({ queryKey: ["org", "byId"] });
      await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    });
    expect(
      screen
        .getByRole("checkbox", { name: "Password vault" })
        .getAttribute("aria-checked"),
    ).toBe(String(enabled));
    expect(field("Name").value).toBe("My name edit");
    save();
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({
      id: 40,
      name: "My name edit",
      meta: { ...record.meta, password_vault_enabled: enabled },
    });
  },
);

it("refreshes an untouched cached Region before saving its name and vault state", async () => {
  const client = createTestQueryClient();
  const cached = {
    ...record,
    meta: { ...record.meta, password_vault_enabled: false },
  };
  client.setQueryData(
    ["org", "byId", { id: record.id, orgType: "region" }],
    { org: cached },
    { updatedAt: Date.now() - 60_000 },
  );
  const fresh = {
    ...record,
    name: "Fresh Region",
    meta: { ...record.meta, password_vault_enabled: true },
  };
  mocks.byId.mockResolvedValue({ org: fresh });
  render(
    <QueryClientProvider client={client}>
      <AdminOrgEditModal orgType="region" id={record.id} />
    </QueryClientProvider>,
  );
  expect(field("Name").value).toBe(record.name);
  await waitFor(() => expect(field("Name").value).toBe("Fresh Region"));
  expect(
    screen
      .getByRole("checkbox", { name: "Password vault" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  save();
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
  expect(mocks.save.mock.calls[0]![0]).toMatchObject({
    id: 40,
    name: "Fresh Region",
    meta: fresh.meta,
  });
});

it("loads a Region after its initial request fails and submits the recovered record", async () => {
  mocks.byId.mockRejectedValue(new Error("Synthetic initial load failure"));
  mount("region", record.id);
  await screen.findByText(
    "Unable to load this Region. Try again before saving.",
  );
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Save Changes" })
      .disabled,
  ).toBe(true);
  mocks.byId.mockResolvedValue({ org: record });
  await act(async () => {
    await clients.at(-1)!.invalidateQueries({ queryKey: ["org", "byId"] });
  });
  await waitFor(() => expect(field("Name").value).toBe(record.name));
  fireEvent.change(field("Name"), { target: { value: "Recovered Region" } });
  save();
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
  expect(mocks.save.mock.calls[0]![0]).toMatchObject({
    id: 40,
    name: "Recovered Region",
    orgType: "region",
    parentId: 2,
  });
});

it("refuses to submit a Region draft against a mismatched reloaded record", async () => {
  mount("region", record.id);
  await waitFor(() => expect(field("Name").value).toBe(record.name));
  fireEvent.change(field("Name"), { target: { value: "Unsaved Region" } });
  mocks.byId.mockResolvedValue({ org: { ...record, id: 41 } });
  await act(async () => {
    await clients.at(-1)!.invalidateQueries({ queryKey: ["org", "byId"] });
    await new Promise<void>((resolve) => notifyManager.schedule(resolve));
  });
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Save Changes" })
      .disabled,
  ).toBe(true);
  fireEvent.submit(field("Name").closest("form")!);
  await waitFor(() =>
    expect(mocks.error).toHaveBeenCalledWith(
      "Region details are not ready. Reload before saving.",
    ),
  );
  expect(mocks.save).not.toHaveBeenCalled();
  expect(field("ID").value).toBe("40");
  expect(field("Name").value).toBe("Unsaved Region");

  mocks.byId.mockResolvedValue({ org: record });
  await act(async () => {
    await clients.at(-1)!.invalidateQueries({ queryKey: ["org", "byId"] });
    await new Promise<void>((resolve) => notifyManager.schedule(resolve));
  });
  save();
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
  expect(mocks.save.mock.calls[0]![0]).toMatchObject({
    id: 40,
    name: "Unsaved Region",
    orgType: "region",
  });
});

it("closes an unsaved vault draft without saving and reopens the saved values", async () => {
  const view = mount("region", record.id);
  await waitFor(() => expect(field("Name").value).toBe(record.name));
  fireEvent.click(screen.getByRole("checkbox", { name: "Password vault" }));
  fireEvent.click(await screen.findByRole("button", { name: "Turn on" }));
  fireEvent.change(field("Name"), { target: { value: "Discard this name" } });
  fireEvent.click(screen.getByRole("button", { name: "Close editor" }));
  expect(mocks.close).toHaveBeenCalledExactlyOnceWith();
  expect(mocks.save).not.toHaveBeenCalled();
  view.unmount();
  mount("region", record.id);
  await waitFor(() => expect(field("Name").value).toBe(record.name));
  expect(
    screen
      .getByRole("checkbox", { name: "Password vault" })
      .getAttribute("aria-checked"),
  ).toBe("false");
});

it.each([true, false])(
  "retains vault confirmation %s when a reload matches it before confirmation",
  async (enabled) => {
    mocks.byId.mockResolvedValue({
      org: {
        ...record,
        meta: { ...record.meta, password_vault_enabled: !enabled },
      },
    });
    mount("region", record.id);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    fireEvent.click(screen.getByRole("checkbox", { name: "Password vault" }));
    await screen.findByRole("alertdialog");
    mocks.byId.mockResolvedValue({
      org: {
        ...record,
        email: "during-confirm@example.invalid",
        meta: { ...record.meta, password_vault_enabled: enabled },
      },
    });
    await act(async () => {
      await clients.at(-1)!.invalidateQueries({ queryKey: ["org", "byId"] });
      await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    });
    await waitFor(() =>
      expect(field("Email").value).toBe("during-confirm@example.invalid"),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: enabled ? "Turn on" : "Turn off",
      }),
    );
    fireEvent.change(field("Description"), {
      target: { value: "Still editing" },
    });
    mocks.byId.mockResolvedValue({
      org: {
        ...record,
        email: "after-confirm@example.invalid",
        meta: { ...record.meta, password_vault_enabled: !enabled },
      },
    });
    await act(async () => {
      await clients.at(-1)!.invalidateQueries({ queryKey: ["org", "byId"] });
      await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    });
    await waitFor(() =>
      expect(field("Email").value).toBe("after-confirm@example.invalid"),
    );
    expect(
      screen
        .getByRole("checkbox", { name: "Password vault" })
        .getAttribute("aria-checked"),
    ).toBe(String(enabled));
    save();
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({
      id: 40,
      meta: { ...record.meta, password_vault_enabled: enabled },
    });
  },
);

it.each([
  { saved: true, refreshed: true },
  { saved: true, refreshed: false },
  { saved: false, refreshed: false },
  { saved: false, refreshed: true },
])(
  "releases a vault draft after undo to $saved and refresh to $refreshed",
  async ({ saved, refreshed }) => {
    mocks.byId.mockResolvedValue({
      org: {
        ...record,
        meta: {
          ...record.meta,
          ...(saved ? { password_vault_enabled: true } : {}),
        },
      },
    });
    mount("region", record.id);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    const box = () => screen.getByRole("checkbox", { name: "Password vault" });
    fireEvent.click(box());
    fireEvent.click(
      await screen.findByRole("button", {
        name: saved ? "Turn off" : "Turn on",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    fireEvent.click(box());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent.change(field("Description"), {
      target: { value: "Keep draft description" },
    });
    mocks.byId.mockResolvedValue({
      org: {
        ...record,
        email: "reverted@example.invalid",
        meta: { ...record.meta, password_vault_enabled: refreshed },
      },
    });
    await act(async () => {
      await clients.at(-1)!.invalidateQueries({ queryKey: ["org", "byId"] });
      await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    });
    await waitFor(() =>
      expect(field("Email").value).toBe("reverted@example.invalid"),
    );
    expect(box().getAttribute("aria-checked")).toBe(String(refreshed));
    save();
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({
      id: 40,
      description: "Keep draft description",
      meta: { ...record.meta, password_vault_enabled: refreshed },
    });
  },
);

it.each([true, false])(
  "keeps the confirmed vault choice %s after matching refresh and unrelated revert",
  async (enabled) => {
    mocks.byId.mockResolvedValue({
      org: {
        ...record,
        meta: { ...record.meta, password_vault_enabled: !enabled },
      },
    });
    mount("region", record.id);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    fireEvent.click(screen.getByRole("checkbox", { name: "Password vault" }));
    fireEvent.click(
      await screen.findByRole("button", {
        name: enabled ? "Turn on" : "Turn off",
      }),
    );
    fireEvent.change(field("Description"), {
      target: { value: "Keep this description" },
    });
    fireEvent.change(field("Name"), { target: { value: "Temporary name" } });
    for (const [index, vault] of [enabled, !enabled].entries()) {
      mocks.byId.mockResolvedValue({
        org: {
          ...record,
          email: `refresh${index}@example.invalid`,
          meta: {
            ...record.meta,
            password_vault_enabled: vault,
            concurrent_setting: "Keep fresh metadata",
          },
        },
      });
      await act(async () => {
        await clients.at(-1)!.invalidateQueries({ queryKey: ["org", "byId"] });
        await new Promise<void>((resolve) => notifyManager.schedule(resolve));
      });
      await waitFor(() =>
        expect(field("Email").value).toBe(`refresh${index}@example.invalid`),
      );
      if (index === 0)
        fireEvent.change(field("Name"), { target: { value: record.name } });
    }
    expect(
      screen
        .getByRole("checkbox", { name: "Password vault" })
        .getAttribute("aria-checked"),
    ).toBe(String(enabled));
    save();
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({
      id: 40,
      name: record.name,
      description: "Keep this description",
      meta: {
        ...record.meta,
        password_vault_enabled: enabled,
        concurrent_setting: "Keep fresh metadata",
      },
    });
  },
);

it("does not validate an invalid draft before its first submission on reload", async () => {
  mocks.byId.mockResolvedValue({ org: { ...record, email: "invalid-email" } });
  mount("region", record.id);
  await waitFor(() => expect(field("Name").value).toBe(record.name));
  fireEvent.change(field("Name"), { target: { value: "" } });
  mocks.byId.mockResolvedValue({
    org: {
      ...record,
      email: "invalid-email",
      description: "Fresh unsubmitted description",
    },
  });
  await act(async () => {
    await clients.at(-1)!.invalidateQueries({ queryKey: ["org", "byId"] });
    await new Promise<void>((resolve) => notifyManager.schedule(resolve));
  });
  await waitFor(() =>
    expect(field("Description").value).toBe("Fresh unsubmitted description"),
  );
  expect(field("Name").value).toBe("");
  expect(field("Name").getAttribute("aria-invalid")).toBe("false");
  expect(field("Email").getAttribute("aria-invalid")).toBe("false");
  expect(screen.queryByText("Name is required")).toBeNull();
  expect(mocks.save).not.toHaveBeenCalled();
});

it("clears stale validation errors when an untouched field refreshes to a valid value", async () => {
  mocks.byId.mockResolvedValue({ org: { ...record, email: "invalid-email" } });
  mount("region", record.id);
  await waitFor(() => expect(field("Name").value).toBe(record.name));
  save();
  await waitFor(() =>
    expect(field("Email").getAttribute("aria-invalid")).toBe("true"),
  );
  fireEvent.change(field("Name"), { target: { value: "Keep this draft" } });
  mocks.byId.mockResolvedValue({
    org: { ...record, email: "valid@example.invalid" },
  });
  await act(async () => {
    await clients.at(-1)!.invalidateQueries({ queryKey: ["org", "byId"] });
    await new Promise<void>((resolve) => notifyManager.schedule(resolve));
  });
  await waitFor(() =>
    expect(field("Email").value).toBe("valid@example.invalid"),
  );
  await waitFor(() =>
    expect(field("Email").getAttribute("aria-invalid")).toBe("false"),
  );
  expect(field("Name").value).toBe("Keep this draft");
  expect(mocks.save).not.toHaveBeenCalled();
});

it("retains validation feedback across reloads and validates subsequent edits", async () => {
  mount("region", record.id);
  await waitFor(() => expect(field("Name").value).toBe(record.name));
  fireEvent.change(field("Name"), { target: { value: "" } });
  save();
  await screen.findByText("Name is required");
  mocks.byId.mockResolvedValue({
    org: {
      ...record,
      description: "Fresh description",
      email: "new-invalid-email",
    },
  });
  await act(async () => {
    await clients.at(-1)!.invalidateQueries({ queryKey: ["org", "byId"] });
    await new Promise<void>((resolve) => notifyManager.schedule(resolve));
  });
  await waitFor(() =>
    expect(field("Description").value).toBe("Fresh description"),
  );
  await screen.findByText("Name is required");
  await waitFor(() =>
    expect(field("Email").getAttribute("aria-invalid")).toBe("true"),
  );
  expect(mocks.save).not.toHaveBeenCalled();
  fireEvent.change(field("Name"), { target: { value: "Valid name" } });
  await waitFor(() =>
    expect(screen.queryByText("Name is required")).toBeNull(),
  );
});

describe.each([
  { type: "nation" as const, label: "Nation" },
  { type: "sector" as const, label: "Sector" },
  { type: "territory" as const, label: "Territory" },
  { type: "area" as const, label: "Area" },
  { type: "ao" as const, label: "AO" },
])("existing $label record loading", ({ type, label }) => {
  const saveButton = () =>
    screen.getByRole<HTMLButtonElement>("button", { name: "Save Changes" });
  const reload = () =>
    act(async () => {
      await clients.at(-1)!.invalidateQueries({ queryKey: ["org", "byId"] });
      await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    });
  beforeEach(() => {
    // AO parents are Regions; the picker filters out other types.
    if (type === "ao") {
      mocks.all.mockResolvedValue({
        orgs: parents.map((parent) => ({ ...parent, orgType: "region" })),
      });
    }
  });
  const fillRequiredFields = async () => {
    fireEvent.change(field("Name"), { target: { value: "Early edit" } });
    if (type === "nation") return;
    await waitFor(() => expect(parentOptions().length).toBeGreaterThan(0));
    fireEvent.change(parentSelect(), { target: { value: "3" } });
  };
  const submitBlocked = async (message: string) => {
    expect(screen.getByRole("heading").textContent).toBe(`Edit ${label}`);
    expect(saveButton().disabled).toBe(true);
    expect(screen.getByRole("status").textContent).toBe(message);
    fireEvent.submit(field("Name").closest("form")!);
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith(message));
    expect(mocks.save).not.toHaveBeenCalled();
  };
  const saveExisting = async () => {
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    expect(screen.queryByRole("status")).toBeNull();
    save();
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({
      id: record.id,
      orgType: type,
    });
  };

  it("does not submit before the record arrives, then saves its ID", async () => {
    let resolveRecord!: (value: unknown) => void;
    mocks.byId.mockReturnValue(
      new Promise((resolve) => {
        resolveRecord = resolve;
      }),
    );
    mount(type, record.id);
    await fillRequiredFields();
    await submitBlocked(`Loading ${label} details. Wait before saving.`);
    await act(async () => {
      resolveRecord({ org: record });
    });
    await saveExisting();
    expect(field("ID").value).toBe("40");
  });

  it.each(["failed", "missing"])(
    "blocks saving while the record is %s and saves once it loads",
    async (state) => {
      if (state === "failed") {
        mocks.byId.mockRejectedValue(new Error("Synthetic load failure"));
      } else {
        mocks.byId.mockResolvedValue({ org: null });
      }
      mount(type, record.id);
      const message =
        state === "failed"
          ? `Unable to load this ${label}. Try again before saving.`
          : `This ${label} could not be found. Reload before saving.`;
      await screen.findByText(message);
      await fillRequiredFields();
      await submitBlocked(message);
      mocks.byId.mockResolvedValue({ org: record });
      await reload();
      await saveExisting();
      expect(field("ID").value).toBe("40");
    },
  );

  it("does not load a different record cached before the editor opens", async () => {
    mocks.byId.mockResolvedValue({ org: { ...record, id: 41 } });
    const client = createTestQueryClient();
    client.setQueryData(["org", "byId", { id: record.id, orgType: type }], {
      org: { ...record, id: 41 },
    });
    render(
      <QueryClientProvider client={client}>
        <AdminOrgEditModal orgType={type} id={record.id} />
      </QueryClientProvider>,
    );
    expect(field("ID").value).toBe("");
    await fillRequiredFields();
    await submitBlocked(
      `${label} details are not ready. Reload before saving.`,
    );
  });

  it("blocks saving a different record and saves once the requested one loads", async () => {
    mocks.byId.mockResolvedValue({ org: { ...record, id: 41 } });
    mount(type, record.id);
    const message = `${label} details are not ready. Reload before saving.`;
    await screen.findByText(message);
    // The other record reaches neither the form nor the Deactivate action.
    expect(field("ID").value).toBe("");
    expect(screen.queryByRole("button", { name: /Deactivate/ })).toBeNull();
    await fillRequiredFields();
    await submitBlocked(message);
    expect(mocks.close).not.toHaveBeenCalled();
    mocks.byId.mockResolvedValue({ org: record });
    await reload();
    await saveExisting();
    expect(field("ID").value).toBe("40");
  });
});

it.each(["nation", "sector", "territory", "area", "region", "ao"] as const)(
  "preserves a %s draft across repeated background reloads without a logo change",
  async (type) => {
    mount(type, record.id);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    fireEvent.change(field("Name"), { target: { value: "Unsaved name" } });
    for (const name of ["First external rename", "Second external rename"]) {
      mocks.byId.mockResolvedValue({
        org: { ...record, name, description: name },
      });
      await act(async () => {
        await clients.at(-1)!.invalidateQueries({ queryKey: ["org", "byId"] });
        await new Promise<void>((resolve) => notifyManager.schedule(resolve));
      });
      await waitFor(() => expect(field("Description").value).toBe(name));
      expect(field("Name").value).toBe("Unsaved name");
    }
    expect(mocks.byId).toHaveBeenCalledTimes(3);
    save();
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({
      id: record.id,
      name: "Unsaved name",
      description: "Second external rename",
      orgType: type,
    });
    expect(mocks.upload).not.toHaveBeenCalled();
  },
);

describe.each(["region", "ao"] as const)("%s logo editor", (type) => {
  const label = type === "region" ? "Region" : "AO";
  const createObjectURL = vi.fn<() => string>();
  const revokeObjectURL = vi.fn<(url: string) => void>();
  const originalURL = URL;
  const originalCreateObjectURL = Object.getOwnPropertyDescriptor(
    URL,
    "createObjectURL",
  );
  const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(
    URL,
    "revokeObjectURL",
  );
  beforeEach(() => {
    mocks.all.mockResolvedValue({
      orgs: parents.map((parent) => ({
        ...parent,
        orgType: type === "region" ? "area" : "region",
      })),
    });
    mocks.upload.mockResolvedValue("https://example.com/new-logo.png");
    createObjectURL.mockReturnValue("blob:preview");
    class TestURL extends originalURL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = revokeObjectURL;
    }
    vi.stubGlobal("URL", TestURL);
  });
  it("preserves URL construction and restores the original global methods", () => {
    expect(new URL("/logo.png", "https://example.com").href).toBe(
      "https://example.com/logo.png",
    );
    expect(URL.createObjectURL(new Blob())).toBe("blob:preview");
    vi.unstubAllGlobals();
    expect(URL).toBe(originalURL);
    expect(Object.getOwnPropertyDescriptor(URL, "createObjectURL")).toEqual(
      originalCreateObjectURL,
    );
    expect(Object.getOwnPropertyDescriptor(URL, "revokeObjectURL")).toEqual(
      originalRevokeObjectURL,
    );
  });
  it("preserves contact fields, metadata and stored logo on rename", async () => {
    mount(type, 40);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    expect(screen.getByAltText(`${label} Logo`).getAttribute("src")).toBe(
      record.logoUrl,
    );
    fireEvent.change(field("Name"), { target: { value: "New name" } });
    save();
    await waitFor(() =>
      expect(mocks.success).toHaveBeenCalledWith(
        `Successfully updated ${type}`,
      ),
    );
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith({
      ...record,
      lastAnnualReview: undefined,
      name: "New name",
      badImage: false,
      orgType: type,
    });
    expect(mocks.upload).not.toHaveBeenCalled();
  });
  it("preserves edits and a picked logo when org.byId returns changed data", async () => {
    const view = mount(type, 40);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    fireEvent.change(field("Name"), { target: { value: "Unsaved name" } });
    if (type === "region") {
      fireEvent.click(screen.getByRole("checkbox", { name: "Password vault" }));
      fireEvent.click(await screen.findByRole("button", { name: "Turn on" }));
    }
    expect(
      screen.getByRole("button", { name: `Deactivate ${label}` }),
    ).toBeTruthy();
    const file = new File(["synthetic"], "logo.png", { type: "image/png" });
    fireEvent.change(view.container.querySelector('input[type="file"]')!, {
      target: { files: [file] },
    });
    expect(screen.getByAltText(`${label} Logo`).getAttribute("src")).toBe(
      "blob:preview",
    );

    mocks.byId.mockResolvedValue({
      org: { ...record, name: "Renamed elsewhere", isActive: false },
    });
    await act(async () => {
      await clients.at(-1)!.invalidateQueries({ queryKey: ["org", "byId"] });
      await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: `Deactivate ${label}` }),
      ).toBeNull(),
    );
    expect(mocks.byId).toHaveBeenCalledTimes(2);
    expect(field("Name").value).toBe("Unsaved name");
    expect(screen.getByAltText(`${label} Logo`).getAttribute("src")).toBe(
      "blob:preview",
    );
    expect(revokeObjectURL).not.toHaveBeenCalledWith("blob:preview");
    fireEvent.load(screen.getByAltText(`${label} Logo`));
    if (type === "region") {
      expect(
        screen
          .getByRole("checkbox", { name: "Password vault" })
          .getAttribute("aria-checked"),
      ).toBe("true");
    }
    save();
    await waitFor(() =>
      expect(mocks.success).toHaveBeenCalledWith(
        `Successfully updated ${type}`,
      ),
    );
    expect(mocks.upload).toHaveBeenCalledExactlyOnceWith({
      file,
      orgId: record.id,
    });
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith({
      ...record,
      lastAnnualReview: undefined,
      name: "Unsaved name",
      isActive: false,
      logoUrl: "https://example.com/new-logo.png",
      badImage: false,
      orgType: type,
      meta: {
        ...record.meta,
        ...(type === "region" ? { password_vault_enabled: true } : {}),
      },
    });
  });
  it("hydrates the existing record after a logo is picked during its initial load", async () => {
    let resolveRecord!: (value: unknown) => void;
    mocks.byId.mockReturnValue(
      new Promise((resolve) => {
        resolveRecord = resolve;
      }),
    );
    const view = mount(type, record.id);
    const file = new File(["synthetic"], "logo.png", { type: "image/png" });
    fireEvent.change(view.container.querySelector('input[type="file"]')!, {
      target: { files: [file] },
    });
    await act(async () => {
      resolveRecord({ org: record });
    });
    await waitFor(() => expect(field("ID").value).toBe("40"));
    fireEvent.load(screen.getByAltText(`${label} Logo`));
    save();
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.upload).toHaveBeenCalledExactlyOnceWith({ file, orgId: 40 });
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({
      id: 40,
      name: record.name,
      orgType: type,
    });
  });
  it("keeps a picked logo while refreshing untouched fields", async () => {
    const view = mount(type, record.id);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    const file = new File(["synthetic"], "logo.png", { type: "image/png" });
    fireEvent.change(view.container.querySelector('input[type="file"]')!, {
      target: { files: [file] },
    });
    mocks.byId.mockResolvedValue({
      org: { ...record, name: "External name", isActive: false },
    });
    await act(async () => {
      await clients.at(-1)!.invalidateQueries({ queryKey: ["org", "byId"] });
    });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: `Deactivate ${label}` }),
      ).toBeNull(),
    );
    await waitFor(() => expect(field("Name").value).toBe("External name"));
    expect(screen.getByAltText(`${label} Logo`).getAttribute("src")).toBe(
      "blob:preview",
    );
    fireEvent.load(screen.getByAltText(`${label} Logo`));
    save();
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.upload).toHaveBeenCalledExactlyOnceWith({ file, orgId: 40 });
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({
      id: 40,
      name: "External name",
      logoUrl: "https://example.com/new-logo.png",
      isActive: false,
    });
  });
  it("loads another record and releases the previous draft's logo", async () => {
    const view = mount(type, record.id);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    fireEvent.change(field("Name"), {
      target: { value: "Discard this draft" },
    });
    const file = new File(["synthetic"], "logo.png", { type: "image/png" });
    fireEvent.change(view.container.querySelector('input[type="file"]')!, {
      target: { files: [file] },
    });
    const other = {
      ...record,
      id: 41,
      name: "Other organization",
      logoUrl: "https://example.com/other.png",
    };
    mocks.byId.mockResolvedValue({ org: other });
    view.rerender(
      <QueryClientProvider client={clients.at(-1)!}>
        <AdminOrgEditModal orgType={type} id={other.id} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(field("Name").value).toBe(other.name));
    expect(field("ID").value).toBe("41");
    expect(screen.getByAltText(`${label} Logo`).getAttribute("src")).toBe(
      other.logoUrl,
    );
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:preview");
    save();
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledExactlyOnceWith({
        ...other,
        lastAnnualReview: undefined,
        orgType: type,
        badImage: false,
      }),
    );
    expect(mocks.upload).not.toHaveBeenCalled();
  });
  it.each([false, true])(
    "creates then updates with upload=%s",
    async (withFile) => {
      const events: string[] = [];
      mocks.save.mockImplementation(async (input) => {
        events.push(input.id ? "update" : "create");
        return { org: { ...record, id: 60 } };
      });
      mocks.upload.mockImplementation(async () => {
        events.push("upload");
        return "https://example.com/new-logo.png";
      });
      const view = mount(type);
      fireEvent.change(field("Name"), { target: { value: "New org" } });
      await waitFor(() => expect(parentOptions()).toHaveLength(2));
      fireEvent.change(parentSelect(), { target: { value: "3" } });
      const file = new File(["synthetic"], "logo.png", { type: "image/png" });
      if (withFile)
        fireEvent.change(view.container.querySelector('input[type="file"]')!, {
          target: { files: [file] },
        });
      save();
      await waitFor(() => expect(mocks.success).toHaveBeenCalledTimes(1));
      expect(events).toEqual(
        withFile ? ["create", "upload", "update"] : ["create", "update"],
      );
      expect(mocks.save.mock.calls[0]![0]).toMatchObject({
        name: "New org",
        parentId: 3,
        orgType: type,
        logoUrl: null,
        badImage: false,
      });
      expect(mocks.save.mock.calls[1]![0]).toMatchObject({
        id: 60,
        logoUrl: withFile ? "https://example.com/new-logo.png" : null,
      });
      if (withFile)
        expect(mocks.upload).toHaveBeenCalledWith({ file, orgId: 60 });
      expect(mocks.success).toHaveBeenCalledWith(
        `Successfully ${type === "ao" ? "updated" : "added"} ${type}`,
      );
    },
  );
  const prepareCreation = async () => {
    const view = mount(type);
    fireEvent.change(field("Name"), { target: { value: "New org" } });
    fireEvent.change(field("Website"), {
      target: { value: "https://example.com/retained" },
    });
    await waitFor(() => expect(parentOptions()).toHaveLength(2));
    fireEvent.change(parentSelect(), { target: { value: "3" } });
    const file = new File(["synthetic"], "logo.png", { type: "image/png" });
    fireEvent.change(view.container.querySelector('input[type="file"]')!, {
      target: { files: [file] },
    });
    return { view, file, form: field("Name").closest("form")! };
  };

  it.each(["upload", "final update"])(
    "retries the same created record after a %s failure and preserves entered values",
    async (stage) => {
      mocks.save.mockImplementation(async (input) => {
        if (input.id == null) return { org: { ...record, id: 60 } };
        return { org: { ...record, ...input } };
      });
      if (stage === "upload") {
        mocks.upload.mockRejectedValueOnce(new Error("Upload failed"));
      } else {
        mocks.save
          .mockResolvedValueOnce({ org: { ...record, id: 60 } })
          .mockRejectedValueOnce(new Error("Final save failed"));
      }
      const { file } = await prepareCreation();
      save();
      await waitFor(() => expect(mocks.error).toHaveBeenCalledTimes(1));
      await screen.findByRole("button", { name: "Save Changes" });

      expect(field("ID").value).toBe("60");
      expect(field("Name").value).toBe("New org");
      expect(field("Website").value).toBe("https://example.com/retained");
      expect(parentSelect().value).toBe("3");
      const detail =
        type === "ao"
          ? stage === "upload"
            ? "Upload failed"
            : "Final save failed"
          : "Failed to update region";
      const partialMessage = `This ${label} was created, but ${stage === "upload" ? "uploading its logo" : "saving its remaining changes"} failed. ${detail}`;
      expect(mocks.error).toHaveBeenCalledExactlyOnceWith(partialMessage);
      expect(screen.getByRole("status").textContent).toBe(
        `${partialMessage} Your entries are kept. Save Changes will retry the same ${label} (ID 60).`,
      );
      expect(mocks.success).not.toHaveBeenCalled();
      expect(mocks.close).not.toHaveBeenCalled();
      expect(mocks.invalidate).not.toHaveBeenCalled();
      expect(mocks.refresh).not.toHaveBeenCalled();
      await act(async () => {
        await clients.at(-1)!.invalidateQueries({ queryKey: [["org", "all"]] });
      });
      expect(field("ID").value).toBe("60");
      expect(field("Name").value).toBe("New org");
      fireEvent.change(field("Name"), { target: { value: "Retry name" } });
      save();

      await waitFor(() => expect(mocks.success).toHaveBeenCalledTimes(1));
      expect(
        mocks.save.mock.calls.filter(([input]) => input.id == null),
      ).toHaveLength(1);
      expect(mocks.save.mock.calls.at(-1)![0]).toMatchObject({
        id: 60,
        name: "Retry name",
        website: "https://example.com/retained",
        parentId: 3,
        orgType: type,
        logoUrl: "https://example.com/new-logo.png",
      });
      expect(mocks.upload.mock.calls).toEqual([
        [{ file, orgId: 60 }],
        [{ file, orgId: 60 }],
      ]);
      expect(mocks.close).toHaveBeenCalledTimes(1);
      expect(mocks.invalidate).toHaveBeenCalledExactlyOnceWith("org");
      expect(mocks.refresh).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("status")).toBeNull();
      expect(mocks.success).toHaveBeenCalledWith(
        `Successfully ${type === "ao" ? "updated" : "added"} ${type}`,
      );
    },
  );

  it("preserves the cause of an upload failure after creation", async () => {
    mocks.upload.mockRejectedValueOnce(new Error("Invalid file type"));
    await prepareCreation();
    save();
    await screen.findByRole("status");
    const detail =
      type === "ao" ? "Invalid file type" : "Failed to update region";
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith(
      `This ${label} was created, but uploading its logo failed. ${detail}`,
    );
    expect(screen.getByRole("status").textContent).toContain(detail);
  });

  it("preserves authorization feedback after a final update fails", async () => {
    mocks.save
      .mockResolvedValueOnce({ org: { ...record, id: 60 } })
      .mockRejectedValueOnce(
        new ORPCError("UNAUTHORIZED", { message: "Permission denied" }),
      );
    await prepareCreation();
    save();
    await screen.findByRole("status");
    const detail =
      type === "ao"
        ? "Permission denied"
        : "You are not authorized to update this region";
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith(
      `This ${label} was created, but saving its remaining changes failed. ${detail}`,
    );
    expect(screen.getByRole("status").textContent).toContain(detail);
  });

  it("retries creation when the creation request fails before a confirmed ID", async () => {
    mocks.save.mockRejectedValueOnce(new Error("Creation failed"));
    const { file } = await prepareCreation();
    save();
    await waitFor(() => expect(mocks.error).toHaveBeenCalledTimes(1));
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith(
      type === "ao" ? "Creation failed" : "Failed to add region",
    );
    await screen.findByRole("button", { name: "Save Changes" });
    expect(field("ID").value).toBe("");
    expect(field("Name").value).toBe("New org");
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).toBeNull();
    save();
    await waitFor(() => expect(mocks.success).toHaveBeenCalledTimes(1));
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Save Changes" })
        .disabled,
    ).toBe(true);
    expect(
      mocks.save.mock.calls.filter(([input]) => input.id == null),
    ).toHaveLength(2);
    expect(mocks.upload).toHaveBeenCalledExactlyOnceWith({ file, orgId: 40 });
  });

  it.each([undefined, null, 0, -1, 1.5, "60"])(
    "stops after creation returns an unusable ID (%s), including native resubmission",
    async (id) => {
      mocks.save.mockResolvedValue({ org: { id } });
      const { form } = await prepareCreation();
      save();
      await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
      await screen.findByRole("status");
      expect(screen.getByRole("status").textContent).toMatch(
        /may have been created.*ID.*Close this form, reload the page, and check the organization list/i,
      );
      const button = screen.getByRole<HTMLButtonElement>("button", {
        name: "Save Changes",
      });
      expect(button.disabled).toBe(true);
      expect(field("Name").value).toBe("New org");
      fireEvent.click(button);
      await act(async () => form.requestSubmit());
      expect(mocks.save).toHaveBeenCalledTimes(1);
      expect(mocks.upload).not.toHaveBeenCalled();
      expect(mocks.close).not.toHaveBeenCalled();
      expect(mocks.success).not.toHaveBeenCalled();
    },
  );

  it("retains a confirmed ID when a no-logo final update fails", async () => {
    mocks.save
      .mockResolvedValueOnce({ org: { ...record, id: 60 } })
      .mockRejectedValueOnce(new Error("Final save failed"));
    mount(type);
    fireEvent.change(field("Name"), { target: { value: "No logo" } });
    await waitFor(() => expect(parentOptions()).toHaveLength(2));
    fireEvent.change(parentSelect(), { target: { value: "3" } });
    save();
    await waitFor(() => expect(mocks.error).toHaveBeenCalledTimes(1));
    await screen.findByRole("button", { name: "Save Changes" });
    expect(field("ID").value).toBe("60");
    const detail =
      type === "ao" ? "Final save failed" : "Failed to update region";
    expect(screen.getByRole("status").textContent).toBe(
      `This ${label} was created, but saving its remaining changes failed. ${detail} Your entries are kept. Save Changes will retry the same ${label} (ID 60).`,
    );
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith(
      `This ${label} was created, but saving its remaining changes failed. ${detail}`,
    );
    save();
    await waitFor(() => expect(mocks.success).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls.map(([input]) => input.id)).toEqual([
      undefined,
      60,
      60,
    ]);
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it("blocks same-tick submissions while saving and after success before unmount", async () => {
    let finishCreate!: (value: unknown) => void;
    mocks.save.mockReturnValueOnce(
      new Promise((resolve) => {
        finishCreate = resolve;
      }),
    );
    const { form } = await prepareCreation();
    await act(async () => {
      form.requestSubmit();
      form.requestSubmit();
    });
    try {
      await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: /^Saving/ })
          .disabled,
      ).toBe(true);
      await act(async () => form.requestSubmit());
      expect(mocks.save).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => finishCreate({ org: { ...record, id: 60 } }));
    }
    await waitFor(() => expect(mocks.success).toHaveBeenCalledTimes(1));
    await act(async () => form.requestSubmit());
    expect(mocks.save.mock.calls.map(([input]) => input.id)).toEqual([
      undefined,
      60,
    ]);
    expect(mocks.upload).toHaveBeenCalledTimes(1);
  });

  it("does not reuse a partial creation ID after switching to another record", async () => {
    mocks.upload.mockRejectedValueOnce(new Error("Upload failed"));
    mocks.save.mockResolvedValue({ org: { ...record, id: 60 } });
    const { view } = await prepareCreation();
    save();
    await waitFor(() => expect(mocks.error).toHaveBeenCalledTimes(1));
    await screen.findByRole("status");
    view.rerender(
      <QueryClientProvider client={clients.at(-1)!}>
        <AdminOrgEditModal orgType={type} id={40} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    expect(field("ID").value).toBe("40");
    expect(screen.queryByRole("status")).toBeNull();
    save();
    await waitFor(() => expect(mocks.success).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls.at(-1)![0].id).toBe(40);
    expect(mocks.upload).toHaveBeenCalledTimes(1);
  });

  it("clears unknown-ID recovery when the mounted editor switches records", async () => {
    mocks.save.mockResolvedValueOnce({ org: null });
    const { view } = await prepareCreation();
    save();
    await screen.findByRole("status");
    view.rerender(
      <QueryClientProvider client={clients.at(-1)!}>
        <AdminOrgEditModal orgType={type} id={40} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    expect(screen.queryByRole("status")).toBeNull();
    expect(field("ID").value).toBe("40");
    save();
    await waitFor(() => expect(mocks.success).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls.map(([input]) => input.id)).toEqual([
      undefined,
      40,
    ]);
  });

  if (type === "region") {
    it("keeps destination permission checks on a partially created Region retry", async () => {
      mocks.upload.mockRejectedValueOnce(new Error("Upload failed"));
      mocks.save.mockResolvedValue({ org: { ...record, id: 60 } });
      const { form } = await prepareCreation();
      save();
      await screen.findByRole("status");
      mocks.all.mockResolvedValue({ orgs: [] });
      await act(async () => {
        await clients.at(-1)!.invalidateQueries({ queryKey: [["org", "all"]] });
      });
      await screen.findByText(
        "No active editable Area or Territory is available.",
      );
      await act(async () => form.requestSubmit());
      expect(mocks.save).toHaveBeenCalledTimes(1);
      expect(mocks.upload).toHaveBeenCalledTimes(1);
      expect(mocks.error).toHaveBeenLastCalledWith(
        "You need editor or admin access to the selected Area or Territory",
      );
      expect(field("ID").value).toBe("60");
    });
  }

  it("distinguishes a saved record from an unexpected UI-completion exception and prevents duplicate saving", async () => {
    // Region awaits invalidation; AO refreshes after closing the form.
    if (type === "region") {
      mocks.invalidate.mockRejectedValueOnce(new Error("Completion failed"));
    } else {
      mocks.refresh.mockImplementationOnce(() => {
        throw new Error("Completion failed");
      });
    }
    mocks.save.mockResolvedValue({ org: { ...record, id: 60 } });
    const { form } = await prepareCreation();
    save();
    await screen.findByRole("status");
    expect(screen.getByRole("status").textContent).toBe(
      `This ${label} was saved, but the screen could not finish updating. Close this form, reload the page, and check the organization list before making more changes.`,
    );
    expect(screen.getByRole("status").textContent).not.toMatch(
      /remaining changes/,
    );
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Save Changes" })
        .disabled,
    ).toBe(true);
    await act(async () => form.requestSubmit());
    expect(mocks.save.mock.calls.map(([input]) => input.id)).toEqual([
      undefined,
      60,
    ]);
    expect(mocks.upload).toHaveBeenCalledTimes(1);
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith(
      `This ${label} was saved, but the screen could not finish updating. Close this form, reload the page, and check the organization list before making more changes.`,
    );
    expect(mocks.close).toHaveBeenCalledTimes(type === "ao" ? 1 : 0);
    expect(mocks.success).toHaveBeenCalledTimes(type === "ao" ? 1 : 0);
  });

  it("retains edits and stops before update after an upload failure", async () => {
    mocks.upload.mockRejectedValueOnce(new Error("Upload failed"));
    const view = mount(type, 40);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    fireEvent.change(view.container.querySelector('input[type="file"]')!, {
      target: { files: [new File(["synthetic"], "logo.png")] },
    });
    save();
    await waitFor(() =>
      expect(mocks.error).toHaveBeenCalledExactlyOnceWith(
        type === "ao" ? "Upload failed" : "Failed to update region",
      ),
    );
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.close).not.toHaveBeenCalled();
    expect(field("Name").value).toBe(record.name);
    expect(screen.getByRole("button", { name: "Save Changes" })).toBeTruthy();
  });
  it("clears failed image feedback when the same stored logo loads", async () => {
    mocks.save.mockRejectedValueOnce(new Error("Synthetic save failure"));
    mount(type, 40);
    const image = await screen.findByAltText(`${label} Logo`);
    fireEvent.error(image);
    save();
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    const failedPayload = mocks.save.mock.calls[0]![0];
    expect(failedPayload).toMatchObject({
      logoUrl: record.logoUrl,
      badImage: true,
    });
    await screen.findByRole("button", { name: "Save Changes" });
    expect(mocks.close).not.toHaveBeenCalled();

    fireEvent.load(image);
    save();
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
    expect(mocks.save.mock.calls[1]![0]).toEqual({
      ...failedPayload,
      badImage: false,
    });
    expect(mocks.upload).not.toHaveBeenCalled();
  });
  it("preserves edits and the picked logo through cancellation and a pending upload", async () => {
    const stored = { ...record, logoUrl: null };
    mocks.byId.mockResolvedValue({ org: stored });
    let finishUpload: (url: string) => void = () => undefined;
    const upload = new Promise<string>((resolve) => {
      finishUpload = resolve;
    });
    mocks.upload.mockReturnValueOnce(upload);
    const view = mount(type, 40);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    const input =
      view.container.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [] } });
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(screen.queryByAltText(`${label} Logo`)).toBeNull();

    fireEvent.change(field("Name"), {
      target: { value: "Renamed during upload" },
    });
    const file = new File(["synthetic"], "logo.png", { type: "image/png" });
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.change(input, { target: { files: [] } });
    expect(screen.getByAltText(`${label} Logo`).getAttribute("src")).toBe(
      "blob:preview",
    );
    try {
      save();
      await screen.findByText("Uploading...");
      expect(input.disabled).toBe(true);
      expect(
        screen.getByRole("button", { name: /^Saving\.\.\./ }),
      ).toBeTruthy();
      expect(mocks.upload).toHaveBeenCalledExactlyOnceWith({ file, orgId: 40 });
      expect(mocks.save).not.toHaveBeenCalled();
      expect(mocks.close).not.toHaveBeenCalled();
    } finally {
      await act(async () => {
        finishUpload("https://example.com/new-logo.png");
        await upload;
      });
    }
    await waitFor(() => expect(mocks.success).toHaveBeenCalledTimes(1));
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith({
      ...stored,
      lastAnnualReview: undefined,
      name: "Renamed during upload",
      logoUrl: "https://example.com/new-logo.png",
      badImage: false,
      orgType: type,
    });
    expect(screen.queryByText("Uploading...")).toBeNull();
    expect(input.disabled).toBe(false);
  });
});

it.each([null, undefined])(
  "saves a Region location description when loaded metadata is %s",
  async (meta) => {
    mocks.byId.mockResolvedValue({ org: { ...record, meta } });
    mount("region", 40);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    fireEvent.change(field("Short Location Description"), {
      target: { value: "Synthetic City" },
    });
    save();
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({
      id: 40,
      orgType: "region",
      meta: { region_location_short_description: "Synthetic City" },
      badImage: false,
    });
  },
);

it("changes Region location description without losing other metadata", async () => {
  mocks.byId.mockResolvedValue({
    org: {
      ...record,
      meta: { ...record.meta, website: "https://example.com/keep" },
    },
  });
  mount("region", 40);
  await waitFor(() => expect(field("Name").value).toBe(record.name));
  fireEvent.change(field("Short Location Description"), {
    target: { value: "Synthetic City" },
  });
  save();
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
  expect(mocks.save.mock.calls[0]![0].meta).toEqual({
    region_location_short_description: "Synthetic City",
    website: "https://example.com/keep",
  });
});

it("keeps the AO fake-data action restricted to development", async () => {
  const view = mount("ao", undefined, true);
  expect(screen.queryByText("(DEV) Fake data")).toBeNull();
  view.unmount();
  mount("ao", undefined, false);
  fireEvent.click(screen.getByText("(DEV) Fake data"));
  expect(field("Name").value).toBe("Fake AO");
  expect(field("Website").value).toBe("https://fakeao.com");
  expect(field("Email").value).toBe("fakeao@example.com");
  expect(field("Twitter").value).toBe("@fakeao");
  expect(field("Facebook").value).toBe("https://facebook.com/fakeao");
  expect(field("Instagram").value).toBe("https://instagram.com/fakeao");
  expect(field("Description").value).toBe("Fake AO description");
});

describe.each([
  { mode: "create", id: undefined },
  { mode: "edit", id: record.id },
])("AO fake-data parent selection in $mode mode", ({ id }) => {
  const inactiveParents = [
    { id: 21, name: "Other Inactive", orgType: "region", isActive: false },
    {
      id: record.parentId,
      name: "Inactive Current",
      orgType: "region",
      isActive: false,
    },
  ];

  const fillFakeData = () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      fireEvent.click(screen.getByText("(DEV) Fake data"));
    } finally {
      random.mockRestore();
    }
    // The development preset's handle is invalid under the URL validator.
    // Correct it so these tests isolate parent selection and submission.
    fireEvent.change(field("Twitter"), {
      target: { value: "https://x.com/fakeao" },
    });
  };

  it("chooses an active parent instead of an inactive current or unrelated parent", async () => {
    mocks.all.mockResolvedValue({
      orgs: [
        ...inactiveParents,
        { id: 3, name: "Active Parent", orgType: "region", isActive: true },
      ],
      total: 3,
    });
    mount("ao", id, false);
    await waitFor(() => expect(parentOptions()).toHaveLength(id ? 2 : 1));
    if (id) expect(parentSelect().value).toBe(String(record.parentId));

    fillFakeData();
    save();

    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(id ? 1 : 2));
    for (const [payload] of mocks.save.mock.calls) {
      expect(payload).toMatchObject({
        name: "Fake AO",
        orgType: "ao",
        parentId: 3,
      });
    }
  });

  it("requires a valid selection without saving when no active parent exists", async () => {
    mocks.all.mockResolvedValue({ orgs: inactiveParents, total: 2 });
    mount("ao", id, false);
    await waitFor(() => expect(mocks.all).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(clients.at(-1)!.isFetching()).toBe(0));
    expect(parentOptions()).toHaveLength(id ? 1 : 0);

    fillFakeData();
    save();

    await screen.findByText("Invalid selection");
    expect(mocks.save).not.toHaveBeenCalled();
  });
});

describe("Territory organization integration", () => {
  it("hides Add when Territory creation is disabled in configuration", async () => {
    const original = orgAdminConfig.territory.add;
    try {
      orgAdminConfig.territory.add = false;
      const page = await OrgPage({
        params: Promise.resolve({ orgSegment: "territories" }),
      });
      const client = createTestQueryClient();
      render(<QueryClientProvider client={client}>{page}</QueryClientProvider>);
      expect(screen.getByRole("heading", { name: "Territories" })).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Add Territory" }),
      ).toBeNull();
    } finally {
      orgAdminConfig.territory.add = original;
    }
  });

  function EditorHost() {
    const modal = useOpenModal();
    if (modal?.type !== ModalType.ADMIN_ORG) return null;
    const data = modal.data as ModalStore.DataType[ModalType.ADMIN_ORG];
    return <AdminOrgEditModal {...data} isProd={false} />;
  }
  it("uses the real route, navigation, table, add/edit and successful API flow", async () => {
    const actualStore = await vi.importActual<typeof ModalStore>(
      "~/utils/store/modal",
    );
    // Keep modal-close timeouts owned by this test while async queries settle.
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout"],
      shouldAdvanceTime: true,
    });
    onTestFinished(async () => {
      try {
        vi.setTimerTickMode("manual");
        actualStore.closeModal(undefined, "all");
        await vi.runOnlyPendingTimersAsync();
      } finally {
        vi.useRealTimers();
      }
    });
    actualStore.closeModal(undefined, "all");
    mocks.open.mockImplementation(actualStore.openModal);
    mocks.close.mockImplementation(actualStore.closeModal);
    mocks.all.mockImplementation(async (input) => {
      const query = input as { orgTypes: string[] };
      return {
        orgs: query.orgTypes.includes("territory")
          ? [{ ...record, orgType: "territory", created: "2026-01-01" }]
          : parents,
        total: 1,
      };
    });
    mocks.byId.mockResolvedValue({ org: { ...record, orgType: "territory" } });
    const page = await OrgPage({
      params: Promise.resolve({ orgSegment: "territories" }),
    });
    const client = createTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <AdminNavLinks mapUrl="https://example.com/map" />
        {page}
        <EditorHost />
      </QueryClientProvider>,
    );
    expect(
      screen.getByRole("link", { name: "Territories" }).getAttribute("href"),
    ).toBe("/territories");
    expect(screen.getByRole("heading", { name: "Territories" })).toBeTruthy();
    fireEvent.click(await screen.findByText(record.name));
    await screen.findByRole("heading", { name: "Edit Territory" });
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    expect(mocks.byId).toHaveBeenCalledWith({ id: 40, orgType: "territory" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Add Territory" }));
    await screen.findByRole("heading", { name: "Add Territory" });
    const parent = screen.getByRole("dialog").querySelector("select")!;
    await waitFor(() => expect(parent.options.length).toBe(2));
    const statusSelect = () =>
      Array.from(screen.getByRole("dialog").querySelectorAll("select")).find(
        (select) =>
          Array.from(select.options).some(
            (option) => option.text === "Inactive",
          ),
      )!;
    fireEvent.change(statusSelect(), { target: { value: "false" } });
    expect(statusSelect().value).toBe("false");
    expect(screen.queryByText("(DEV) Fake data")).toBeNull();
    expect(field("Name").value).toBe("");
    fireEvent.change(field("Name"), { target: { value: "Test Territory" } });
    fireEvent.change(field("Twitter"), { target: { value: "@testterritory" } });
    // Invalid input is rejected through the real shared form validator.
    save();
    await screen.findByText(
      "Please enter a valid X/Twitter URL (e.g. https://x.com/f3nation)",
    );
    expect(mocks.save).not.toHaveBeenCalled();
    // Replace the rejected handle with a valid URL, then submit again.
    fireEvent.change(field("Twitter"), {
      target: { value: "https://x.com/testterritory" },
    });
    fireEvent.change(screen.getByRole("dialog").querySelector("select")!, {
      target: { value: "3" },
    });
    save();
    await waitFor(() =>
      expect(mocks.success).toHaveBeenCalledWith(
        "Successfully added territory",
      ),
    );
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({
      orgType: "territory",
      name: "Test Territory",
      parentId: 3,
      twitter: "https://x.com/testterritory",
      isActive: false,
    });
    expect(mocks.all).toHaveBeenCalledWith(
      expect.objectContaining({ orgTypes: ["territory"] }),
    );
    expect(mocks.all).toHaveBeenCalledWith({
      orgTypes: ["sector"],
      statuses: ["active", "inactive"],
      pageIndex: 0,
      pageSize: 100,
    });
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    // Heaviest test in the suite (full render + navigation + validation
    // round-trip + save); the default 5s timeout flakes under parallel CI load.
  }, 15_000);

  it.each(["unknown-org", "arbitrary-path", "constructor", "__proto__"])(
    "rejects %s before issuing organization queries",
    async (orgSegment) => {
      await expect(
        OrgPage({ params: Promise.resolve({ orgSegment }) }),
      ).rejects.toThrow("NOT_FOUND");
      expect(mocks.all).not.toHaveBeenCalled();
      expect(mocks.byId).not.toHaveBeenCalled();
    },
  );
});

it("retains AO loaded schema fields beyond the visible controls", async () => {
  mocks.byId.mockResolvedValue({
    org: {
      ...record,
      created: "2026-01-01T12:00:00Z",
      updated: "2026-02-01T12:00:00Z",
    },
  });
  mount("ao", 40);
  await waitFor(() => expect(field("Name").value).toBe(record.name));
  save();
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
  expect(mocks.save.mock.calls[0]![0]).toMatchObject({
    created: "2026-01-01T12:00:00Z",
    updated: "2026-02-01T12:00:00Z",
  });
});

describe("Annual review confirmation", () => {
  const reviewBox = () =>
    screen.getByRole("checkbox", { name: "Is everything accurate?" });
  const loadArea = async () => {
    mount("area", record.id);
    await waitFor(() => expect(parentSelect().value).toBe("2"));
  };

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("starts unchecked and shows the stored review date", async () => {
    await loadArea();

    expect(reviewBox().getAttribute("aria-checked")).toBe("false");
    expect(
      screen.getByText(
        `Last reviewed: ${new Date(2026, 7, 1).toLocaleDateString()}`,
      ),
    ).toBeTruthy();
  });

  it("says an org was never reviewed", async () => {
    mocks.byId.mockResolvedValue({
      org: { ...record, lastAnnualReview: null },
    });
    await loadArea();

    expect(screen.getByText("Never reviewed")).toBeTruthy();
  });

  it("doesn't carry a checked box over to another org shown in the same window", async () => {
    mocks.byId.mockImplementation((input) => {
      const id = (input as { id: number }).id;
      return Promise.resolve({
        org: { ...record, id, name: id === 40 ? "Example Org" : "Other Org" },
      });
    });
    const client = createTestQueryClient();
    const show = (id: number) => (
      <QueryClientProvider client={client}>
        <AdminOrgEditModal orgType="area" id={id} isProd />
      </QueryClientProvider>
    );
    const { rerender } = render(show(40));
    await waitFor(() => expect(field("Name").value).toBe("Example Org"));
    fireEvent.click(reviewBox());
    expect(reviewBox().getAttribute("aria-checked")).toBe("true");

    rerender(show(41));
    await waitFor(() => expect(field("Name").value).toBe("Other Org"));
    expect(reviewBox().getAttribute("aria-checked")).toBe("false");
    save();

    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({ id: 41 });
    expect(mocks.save.mock.calls[0]![0]).not.toHaveProperty("lastAnnualReview");
  });

  it("saves the admin's local date when checked", async () => {
    // Late evening west of UTC, when the UTC date is already tomorrow.
    vi.stubEnv("TZ", "America/Los_Angeles");
    vi.useFakeTimers({ toFake: ["Date"] });
    const lateEvening = new Date(2026, 10, 3, 23, 30);
    expect(lateEvening.toISOString().slice(0, 10)).toBe("2026-11-04");
    vi.setSystemTime(lateEvening);
    await loadArea();

    fireEvent.click(reviewBox());
    save();

    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({
      id: record.id,
      lastAnnualReview: "2026-11-03",
    });
  });

  it("leaves the review date out of the save when unchecked", async () => {
    await loadArea();

    fireEvent.change(field("Name"), { target: { value: "Renamed Org" } });
    save();

    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    const sent = mocks.save.mock.calls[0]![0];
    expect(sent).toMatchObject({ id: record.id, name: "Renamed Org" });
    expect(sent).not.toHaveProperty("lastAnnualReview");
  });

  it("isn't offered when adding an org", async () => {
    mount("area");
    await screen.findByRole("button", { name: "Save Changes" });

    expect(
      screen.queryByRole("checkbox", { name: "Is everything accurate?" }),
    ).toBeNull();
  });
});

describe("AO default location", () => {
  const regionLocations = [
    { id: 8, locationName: "Saved Park", regionId: 2, isActive: true },
    { id: 9, locationName: "New Park", regionId: 2, isActive: true },
    { id: 10, locationName: "Inactive Lot", regionId: 2, isActive: false },
    { id: 11, locationName: "Other Region", regionId: 3, isActive: true },
  ];
  const region3Locations = [
    { id: 12, locationName: "Third Park", regionId: 3, isActive: true },
  ];
  const locationSelect = () =>
    screen.getAllByRole<HTMLSelectElement>("combobox")[1]!;
  const locationOptionTexts = () =>
    Array.from(locationSelect().options).map((option) => option.text);

  beforeEach(() => {
    mocks.all.mockResolvedValue({
      orgs: [
        { id: 2, name: "Zulu", orgType: "region", isActive: true },
        { id: 3, name: "Alpha", orgType: "region", isActive: true },
      ],
      total: 2,
    });
  });

  it("shows the saved default and offers only active locations in the AO region", async () => {
    mocks.locationAll.mockResolvedValue({
      locations: regionLocations,
      totalCount: regionLocations.length,
    });
    mount("ao", record.id);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    expect(
      screen.getByText(/Slack suggests this location for new unscheduled/),
    ).toBeTruthy();
    await waitFor(() =>
      expect(locationOptionTexts()).toEqual([
        "No default",
        "New Park · ID 9",
        "Saved Park · ID 8",
      ]),
    );
    expect(locationSelect().value).toBe("8");
    expect(mocks.locationAll).toHaveBeenCalledWith({
      regionIds: [record.parentId],
      statuses: ["active"],
      pageIndex: 0,
      pageSize: 100,
    });
  });

  it("associates the Default Location label with the select trigger", async () => {
    mocks.locationAll.mockResolvedValue({
      locations: regionLocations,
      totalCount: regionLocations.length,
    });
    mount("ao", record.id);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    const label = screen.getByText("Default Location").closest("label");
    expect(label).not.toBeNull();
    expect(label!.htmlFor).not.toBe("");
    expect(screen.getByLabelText("Default Location").tagName).toBe("BUTTON");
  });

  it("shows No default when unset and saves a chosen active location", async () => {
    mocks.byId.mockResolvedValue({
      org: { ...record, defaultLocationId: null },
    });
    mocks.locationAll.mockResolvedValue({
      locations: regionLocations,
      totalCount: regionLocations.length,
    });
    mount("ao", record.id);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    await waitFor(() => expect(locationSelect().value).toBe("none"));
    expect(locationSelect().options[0]!.text).toBe("No default");
    fireEvent.change(locationSelect(), { target: { value: "9" } });
    save();
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({
      id: 40,
      parentId: record.parentId,
      defaultLocationId: 9,
    });
  });

  it("keeps a saved default outside the active region choices and can clear it", async () => {
    mocks.byId.mockResolvedValue({
      org: { ...record, defaultLocationId: 99 },
    });
    mocks.locationAll.mockResolvedValue({
      locations: regionLocations,
      totalCount: regionLocations.length,
    });
    mount("ao", record.id);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    await waitFor(() => expect(locationSelect().value).toBe("99"));
    expect(locationSelect().options[1]!.text).toBe("Current default (#99)");
    fireEvent.change(locationSelect(), { target: { value: "none" } });
    expect(locationSelect().value).toBe("none");
    expect(locationOptionTexts()).toContain("Current default (#99)");
    fireEvent.change(locationSelect(), { target: { value: "99" } });
    expect(locationSelect().value).toBe("99");
    fireEvent.change(locationSelect(), { target: { value: "none" } });
    save();
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({
      id: 40,
      parentId: record.parentId,
      defaultLocationId: null,
    });
  });

  it("distinguishes repeated and unnamed location labels and sorts by name", async () => {
    mocks.byId.mockResolvedValue({
      org: { ...record, defaultLocationId: 31 },
    });
    const labelledLocations = [
      {
        id: 30,
        locationName: "Twin Park",
        regionId: 2,
        isActive: true,
        addressStreet: "9 Second St",
        addressCity: "B",
      },
      { id: 31, locationName: "", regionId: 2, isActive: true },
      {
        id: 32,
        locationName: "Twin Park",
        regionId: 2,
        isActive: true,
        addressStreet: "1 First St",
        addressCity: "A",
      },
      { id: 33, locationName: "Alpha Park", regionId: 2, isActive: true },
    ];
    mocks.locationAll.mockResolvedValue({
      locations: labelledLocations,
      totalCount: labelledLocations.length,
    });
    mount("ao", record.id);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    await waitFor(() =>
      expect(locationOptionTexts()).toEqual([
        "No default",
        "Location · ID 31",
        "Alpha Park · ID 33",
        "Twin Park · 9 Second St, B",
        "Twin Park · 1 First St, A",
      ]),
    );
    expect(locationSelect().value).toBe("31");
    expect(new Set(locationOptionTexts()).size).toBe(
      locationOptionTexts().length,
    );
  });

  it("shows an inline error with retry when locations fail to load", async () => {
    mocks.locationAll
      .mockRejectedValueOnce(new Error("locations unavailable"))
      .mockResolvedValue({
        locations: regionLocations,
        totalCount: regionLocations.length,
      });
    mount("ao", record.id);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    expect(await screen.findByText("Could not load locations.")).toBeTruthy();
    expect(locationOptionTexts()).toEqual([
      "No default",
      "Current default (#8)",
    ]);
    fireEvent.change(field("Name"), { target: { value: "Edited Name" } });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(locationOptionTexts()).toEqual([
        "No default",
        "New Park · ID 9",
        "Saved Park · ID 8",
      ]),
    );
    expect(field("Name").value).toBe("Edited Name");
    expect(locationSelect().value).toBe("8");
    fireEvent.change(locationSelect(), { target: { value: "9" } });
    save();
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({
      id: 40,
      name: "Edited Name",
      parentId: record.parentId,
      defaultLocationId: 9,
    });
  });

  it("loads the new region's locations when Region changes before choosing a default", async () => {
    mocks.locationAll.mockImplementation(async (input) => {
      const { regionIds } = input as { regionIds?: number[] };
      const locations =
        regionIds?.[0] === 3 ? region3Locations : regionLocations;
      return { locations, totalCount: locations.length };
    });
    mount("ao", record.id);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    await waitFor(() => expect(parentSelect().options.length).toBe(2));
    await waitFor(() => expect(locationSelect().value).toBe("8"));
    fireEvent.change(parentSelect(), { target: { value: "3" } });
    await waitFor(() =>
      expect(mocks.locationAll).toHaveBeenCalledWith(
        expect.objectContaining({ regionIds: [3], statuses: ["active"] }),
      ),
    );
    await waitFor(() =>
      expect(locationOptionTexts()).toEqual([
        "No default",
        "Current default (#8)",
        "Third Park · ID 12",
      ]),
    );
    expect(locationSelect().value).toBe("8");
    fireEvent.change(locationSelect(), { target: { value: "12" } });
    save();
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({
      id: 40,
      parentId: 3,
      defaultLocationId: 12,
    });
  });

  it("clears a newly chosen default when Region changes after choosing it", async () => {
    mocks.locationAll.mockImplementation(async (input) => {
      const { regionIds } = input as { regionIds?: number[] };
      const locations =
        regionIds?.[0] === 3 ? region3Locations : regionLocations;
      return { locations, totalCount: locations.length };
    });
    mount("ao", record.id);
    await waitFor(() => expect(field("Name").value).toBe(record.name));
    await waitFor(() => expect(parentSelect().options.length).toBe(2));
    await waitFor(() => expect(locationSelect().value).toBe("8"));
    fireEvent.change(locationSelect(), { target: { value: "9" } });
    expect(locationSelect().value).toBe("9");
    fireEvent.change(parentSelect(), { target: { value: "3" } });
    await waitFor(() =>
      expect(mocks.locationAll).toHaveBeenCalledWith(
        expect.objectContaining({ regionIds: [3], statuses: ["active"] }),
      ),
    );
    await waitFor(() => expect(locationSelect().value).toBe("none"));
    expect(locationOptionTexts()).toContain("Current default (#8)");
    save();
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({
      id: 40,
      parentId: 3,
      defaultLocationId: null,
    });
  });

  it("keeps an unavailable draft selection visible after the location list refresh", async () => {
    mocks.locationAll.mockResolvedValue({
      locations: regionLocations,
      totalCount: regionLocations.length,
    });
    mount("ao", record.id);
    await waitFor(() =>
      expect(locationOptionTexts()).toEqual([
        "No default",
        "New Park · ID 9",
        "Saved Park · ID 8",
      ]),
    );
    expect(locationSelect().value).toBe("8");
    fireEvent.change(locationSelect(), { target: { value: "9" } });
    expect(locationSelect().value).toBe("9");
    const remaining = regionLocations.filter((location) => location.id !== 9);
    mocks.locationAll.mockResolvedValue({
      locations: remaining,
      totalCount: remaining.length,
    });
    await act(async () => {
      await clients.at(-1)!.invalidateQueries({
        queryKey: [
          ["location", "all"],
          { fetchAll: true, key: ["location.all.aoDefault", 2] },
        ],
      });
    });
    await waitFor(() =>
      expect(locationOptionTexts()).toContain("Unavailable selection (#9)"),
    );
    expect(locationSelect().value).toBe("9");
    expect(
      locationOptionTexts().filter((text) =>
        text.includes("Unavailable selection (#9)"),
      ),
    ).toHaveLength(1);
  });

  it("does not show the picker for a new AO", async () => {
    mount("ao");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Save Changes" })).toBeTruthy(),
    );
    expect(
      screen.queryByText(/Slack suggests this location for new unscheduled/),
    ).toBeNull();
  });
});
