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
import type { Control } from "react-hook-form";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OrgType } from "@acme/shared/app/enums";
import { toast } from "@acme/ui/toast";

import AdminPositionsModal from "~/app/_components/modal/admin-positions-modal";
import type * as ModalStore from "~/utils/store/modal";

const mocks = vi.hoisted(() => ({
  byId: vi.fn<(input: unknown) => Promise<unknown>>(),
  all: vi.fn<(input: unknown) => Promise<unknown>>(),
  save: vi.fn<(input: unknown) => Promise<unknown>>(),
  isNationAdmin: false,
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("~/utils/hooks/use-auth", () => ({
  useAuth: () => ({ isNationAdmin: mocks.isNationAdmin }),
}));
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
// Exercise the real form state through native controls without popover layout.
vi.mock("@acme/ui/select", async () => {
  const { useController } = await import("react-hook-form");
  return {
    ControlledSelect: ({
      control,
      name,
      label,
      options,
      onValueChange,
    }: {
      control: Control<{ orgType: string }>;
      onValueChange?: (value: string) => void;
      name: "orgType";
      label: string;
      options: { value: string; label: string }[];
    }) => {
      const { field } = useController({ control, name });
      return (
        <select
          aria-label={label}
          // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- react-hook-form values are undefined until reset() fills them
          value={field.value ?? ""}
          onChange={(event) => {
            if (onValueChange) onValueChange(event.target.value);
            else field.onChange(event);
          }}
        >
          <option value="">Choose</option>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      );
    },
  };
});
vi.mock("@acme/ui/virtualized-combobox", () => ({
  VirtualizedCombobox: ({
    value,
    options,
    onSelect,
    disabled,
  }: {
    value?: string;
    disabled?: boolean;
    options: { value: string; label: string }[];
    onSelect: (value: string) => void;
  }) => (
    <select
      aria-label="Organization"
      disabled={disabled}
      value={value ?? ""}
      onChange={(event) => onSelect(event.target.value)}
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
    position: {
      byId: {
        queryOptions: ({
          input,
          enabled,
        }: {
          input: unknown;
          enabled: boolean;
        }) => ({
          queryKey: ["position", input],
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

// The org dropdown needs every editable org, so admin-positions-modal.tsx
// pages through org.all via useFetchAllPages, calling the imperative
// client directly rather than going through orpc.org.all's queryOptions --
// route it to the same mocks.all so existing mocks.all.mockResolvedValue
// setups still apply.
vi.mock("~/orpc/client", () => ({
  client: { org: { all: (input: unknown) => mocks.all(input) } },
}));

const clients: QueryClient[] = [];
function mount(id?: number) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <AdminPositionsModal data={{ id }} />
      </QueryClientProvider>,
    ),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isNationAdmin = false;
  mocks.byId.mockResolvedValue({ position: null });
  mocks.all.mockResolvedValue({
    orgs: [{ id: 42, name: "Example Territory" }],
  });
  mocks.save.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.clear());
});

// React deduplicates this warning, so check it before other position loads.
describe("Position ID field", () => {
  it("keeps the disabled ID controlled while the position loads", async () => {
    let resolvePosition!: (value: unknown) => void;
    const positionLookup = new Promise((resolve) => {
      resolvePosition = resolve;
    });
    mocks.byId.mockReturnValue(positionLookup);
    const consoleError = vi.spyOn(console, "error");

    try {
      mount(7);
      const id = screen.getByPlaceholderText<HTMLInputElement>("ID");
      expect(id.disabled).toBe(true);
      expect(id.value).toBe("");
      expect(mocks.all).not.toHaveBeenCalled();

      await act(async () => {
        resolvePosition({
          position: {
            id: 7,
            name: "Weasel Shaker",
            orgType: "region",
            orgId: 42,
            orgName: "Example Region",
            isActive: true,
          },
        });
        await positionLookup;
      });
      await waitFor(() => expect(id.value).toBe("7"));
      expect(consoleError.mock.calls.flat().join("\n")).not.toMatch(
        /uncontrolled input to be controlled|controlled input to be uncontrolled/,
      );
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe("Background reloads", () => {
  it("keeps edited fields and refreshes untouched ones", async () => {
    const position = {
      id: 7,
      name: "Weasel Shaker",
      description: "Old description",
      orgType: "region",
      orgId: 42,
      orgName: "Example Region",
      isActive: true,
    };
    mocks.byId.mockResolvedValue({ position });
    const { client } = mount(7);
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe(
        "Weasel Shaker",
      ),
    );
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "My draft" },
    });

    mocks.byId.mockResolvedValue({
      position: {
        ...position,
        name: "Renamed",
        description: "New description",
      },
    });
    await act(async () => {
      await client.invalidateQueries();
    });

    await waitFor(() =>
      expect(document.querySelector("textarea")?.value).toBe("New description"),
    );
    expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe(
      "My draft",
    );
    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 7,
          name: "My draft",
          description: "New description",
          orgType: undefined,
          orgId: undefined,
        }),
        expect.anything(),
      ),
    );
  });

  it("keeps an edited Organization with its Org Level", async () => {
    const position = {
      id: 7,
      name: "Weasel Shaker",
      description: "Old description",
      orgType: "region",
      orgId: 42,
      orgName: "Example Region",
      isActive: true,
    };
    mocks.byId.mockResolvedValue({ position });
    mocks.all.mockResolvedValue({
      orgs: [
        { id: 42, name: "Example Region", orgType: "region" },
        { id: 43, name: "Other Region", orgType: "region" },
      ],
    });
    const { client } = mount(7);
    await screen.findByRole("option", { name: "Other Region" });
    fireEvent.change(screen.getByLabelText("Organization"), {
      target: { value: "43" },
    });

    mocks.byId.mockResolvedValue({
      position: {
        ...position,
        orgType: "area",
        orgId: 99,
        description: "New description",
      },
    });
    await act(async () => {
      await client.invalidateQueries();
    });

    await waitFor(() =>
      expect(document.querySelector("textarea")?.value).toBe("New description"),
    );
    expect(screen.getByLabelText<HTMLSelectElement>("Org Level").value).toBe(
      "region",
    );
    expect(screen.getByLabelText<HTMLSelectElement>("Organization").value).toBe(
      "43",
    );
    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 7,
          orgType: "region",
          orgId: 43,
          description: "New description",
        }),
        expect.anything(),
      ),
    );
  });

  it("saves an unchanged All level as null when the Organization is kept", async () => {
    const position = {
      id: 7,
      name: "Weasel Shaker",
      orgType: null,
      orgId: 42,
      orgName: "Example Region",
      isActive: true,
    };
    mocks.byId.mockResolvedValue({ position });
    mocks.all.mockResolvedValue({
      orgs: [
        { id: 42, name: "Example Region", orgType: "region" },
        { id: 43, name: "Other Region", orgType: "region" },
      ],
    });
    const { client } = mount(7);
    await screen.findByRole("option", { name: "Other Region" });
    fireEvent.change(screen.getByLabelText("Organization"), {
      target: { value: "43" },
    });

    mocks.byId.mockResolvedValue({
      position: { ...position, orgType: "area", orgId: 99, name: "Renamed" },
    });
    await act(async () => {
      await client.invalidateQueries();
    });
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe(
        "Renamed",
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({ id: 7, orgType: null, orgId: 43 }),
        expect.anything(),
      ),
    );
  });

  it("leaves an untouched unset scope out of a name-only save", async () => {
    mocks.isNationAdmin = true;
    mocks.byId.mockResolvedValue({
      position: {
        id: 7,
        name: "National Q",
        orgType: null,
        orgId: null,
        orgName: null,
        isActive: true,
      },
    });
    mount(7);
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe(
        "National Q",
      ),
    );
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Renamed Q" },
    });
    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 7,
          name: "Renamed Q",
          orgType: undefined,
          orgId: undefined,
        }),
        expect.anything(),
      ),
    );
  });

  it("takes a server move once an All-level edit is undone", async () => {
    const position = {
      id: 7,
      name: "Weasel Shaker",
      orgType: null,
      orgId: 42,
      orgName: "Example Region",
      isActive: true,
    };
    mocks.byId.mockResolvedValue({ position });
    mocks.all.mockResolvedValue({
      orgs: [
        { id: 42, name: "Example Region", orgType: "region" },
        { id: 43, name: "Other Region", orgType: "region" },
      ],
    });
    const { client } = mount(7);
    await screen.findByRole("option", { name: "Other Region" });
    fireEvent.change(screen.getByLabelText("Organization"), {
      target: { value: "43" },
    });

    mocks.byId.mockResolvedValue({
      position: { ...position, name: "Renamed" },
    });
    await act(async () => {
      await client.invalidateQueries();
    });
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe(
        "Renamed",
      ),
    );
    fireEvent.change(screen.getByLabelText("Organization"), {
      target: { value: "42" },
    });

    mocks.byId.mockResolvedValue({
      position: {
        ...position,
        name: "Moved",
        orgType: "area",
        orgId: 99,
        orgName: "Other Area",
      },
    });
    await act(async () => {
      await client.invalidateQueries();
    });
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe(
        "Moved",
      ),
    );
    expect(screen.getByLabelText<HTMLSelectElement>("Org Level").value).toBe(
      "area",
    );
    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 7,
          orgType: undefined,
          orgId: undefined,
        }),
        expect.anything(),
      ),
    );
  });

  it("keeps the national label of a cleared level when the server moves the position", async () => {
    mocks.isNationAdmin = true;
    const position = {
      id: 7,
      name: "National Q",
      orgType: "nation",
      orgId: null,
      orgName: null,
      isActive: true,
    };
    mocks.byId.mockResolvedValue({ position });
    const { client } = mount(7);
    fireEvent.click(
      await screen.findByRole("button", { name: "Clear Org Level" }),
    );

    mocks.byId.mockResolvedValue({
      position: {
        ...position,
        name: "Moved",
        orgType: "area",
        orgId: 99,
        orgName: "Other Area",
      },
    });
    await act(async () => {
      await client.invalidateQueries();
    });
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe(
        "Moved",
      ),
    );
    expect(screen.getByLabelText<HTMLSelectElement>("Organization").value).toBe(
      "__national__",
    );
    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({ id: 7, orgType: null, orgId: null }),
        expect.anything(),
      ),
    );
  });

  it("drops the draft when switching to another position", async () => {
    mocks.byId.mockImplementation((input) =>
      Promise.resolve({
        position: {
          id: (input as { id: number }).id,
          name: `Position ${(input as { id: number }).id}`,
          orgType: "region",
          orgId: 42,
          orgName: "Example Region",
          isActive: true,
        },
      }),
    );
    const { client, rerender } = mount(7);
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe(
        "Position 7",
      ),
    );
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "My draft" },
    });

    rerender(
      <QueryClientProvider client={client}>
        <AdminPositionsModal data={{ id: 8 }} />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe(
        "Position 8",
      ),
    );
    expect(screen.getByPlaceholderText<HTMLInputElement>("ID").value).toBe("8");
    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({ id: 8, name: "Position 8" }),
        expect.anything(),
      ),
    );
  });
});

describe("Territory positions", () => {
  it("selects Territory and submits its organization and type", async () => {
    mount();
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Territory Q" },
    });
    fireEvent.change(screen.getByLabelText("Org Level"), {
      target: { value: "territory" },
    });
    await screen.findByRole("option", { name: "Example Territory" });
    expect(mocks.all).toHaveBeenCalledWith(
      expect.objectContaining({ orgTypes: ["territory"] }),
    );
    fireEvent.change(screen.getByLabelText("Organization"), {
      target: { value: "42" },
    });
    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Territory Q",
          orgType: "territory",
          orgId: 42,
        }),
        expect.anything(),
      ),
    );
    expect(screen.queryByRole("option", { name: "Nation" })).toBeNull();
  });

  it("preserves the existing Territory selection when fetched options arrive", async () => {
    let resolveOrgs!: (value: unknown) => void;
    const orgLookup = new Promise((resolve) => {
      resolveOrgs = resolve;
    });
    mocks.all.mockReturnValue(orgLookup);
    mocks.byId.mockResolvedValue({
      position: {
        id: 7,
        name: "Territory Q",
        orgType: "territory",
        orgId: 42,
        orgName: "Example Territory",
        isActive: true,
      },
    });
    mount(7);
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLSelectElement>("Org Level").value).toBe(
        "territory",
      ),
    );
    await waitFor(() =>
      expect(
        screen.getByLabelText<HTMLSelectElement>("Organization").value,
      ).toBe("42"),
    );
    // The persisted position provides a fallback before the org query resolves.
    expect(
      screen.getByRole("option", { name: "Example Territory" }),
    ).toBeTruthy();
    await act(async () => {
      resolveOrgs({ orgs: [{ id: 42, name: "Fetched Territory" }] });
      await orgLookup;
    });
    // A distinct fetched label proves the query result rendered; the fallback
    // alone must not let this test finish before option loading completes.
    await screen.findByRole("option", { name: "Fetched Territory" });
    expect(
      screen.queryByRole("option", { name: "Example Territory" }),
    ).toBeNull();
    expect(screen.getByLabelText<HTMLSelectElement>("Organization").value).toBe(
      "42",
    );
  });

  it("retains the Nation option for nation administrators", () => {
    mocks.isNationAdmin = true;
    mount();
    expect(screen.getByRole("option", { name: "Nation" })).toBeTruthy();
  });
});

describe("All org levels", () => {
  it("keeps an organization selected before choosing its matching level on a new position", async () => {
    mocks.all.mockResolvedValue({
      orgs: [{ id: 42, name: "Selected Region", orgType: "region" }],
      total: 1,
    });
    mount();
    await screen.findByRole("option", { name: "Selected Region" });
    fireEvent.change(screen.getByLabelText("Organization"), {
      target: { value: "42" },
    });
    fireEvent.change(screen.getByLabelText("Org Level"), {
      target: { value: "region" },
    });
    expect(screen.getByLabelText<HTMLSelectElement>("Organization").value).toBe(
      "42",
    );
    fireEvent.change(screen.getByPlaceholderText("Position name"), {
      target: { value: "New Region Q" },
    });
    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "New Region Q",
          orgType: "region",
          orgId: 42,
        }),
        expect.anything(),
      ),
    );
  });

  it("clears a saved All-level position's organization when its type differs from the chosen level", async () => {
    mocks.isNationAdmin = true;
    mocks.byId.mockResolvedValue({
      position: {
        id: 7,
        name: "Region Q",
        orgType: null,
        orgId: 42,
        orgName: "Saved Region",
        isActive: true,
      },
    });
    mocks.all.mockResolvedValue({
      orgs: [{ id: 42, name: "Loaded Region", orgType: "region" }],
      total: 1,
    });
    mount(7);
    await screen.findByRole("option", { name: "Loaded Region" });
    fireEvent.change(screen.getByLabelText("Org Level"), {
      target: { value: "ao" },
    });
    expect(screen.getByLabelText<HTMLSelectElement>("Organization").value).toBe(
      "",
    );
    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({ id: 7, orgType: "ao", orgId: null }),
        expect.anything(),
      ),
    );
  });

  it("does not discard ownership while the saved organization's type is unavailable", async () => {
    mocks.byId.mockResolvedValue({
      position: {
        id: 7,
        name: "Region Q",
        orgType: null,
        orgId: 42,
        orgName: "Saved Region",
        isActive: true,
      },
    });
    let resolveOrgs!: (value: unknown) => void;
    const orgLookup = new Promise((resolve) => {
      resolveOrgs = resolve;
    });
    mocks.all.mockReturnValue(orgLookup);
    mount(7);
    await screen.findByRole("option", { name: "Saved Region" });
    fireEvent.change(screen.getByLabelText("Org Level"), {
      target: { value: "region" },
    });
    expect(screen.getByLabelText<HTMLSelectElement>("Organization").value).toBe(
      "42",
    );
    expect(screen.getByLabelText<HTMLSelectElement>("Org Level").value).toBe(
      "",
    );
    expect(toast.error).toHaveBeenCalledWith(
      "Select an available organization before setting Org Level.",
    );
    await act(async () => {
      resolveOrgs({
        orgs: [{ id: 42, name: "Loaded Region", orgType: "region" }],
        total: 1,
      });
      await orgLookup;
    });
    await screen.findByRole("option", { name: "Loaded Region" });
    fireEvent.change(screen.getByLabelText("Org Level"), {
      target: { value: "region" },
    });
    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({ id: 7, orgType: "region", orgId: 42 }),
        expect.anything(),
      ),
    );
  });

  it("keeps the national ownership label when clearing the level", async () => {
    mocks.isNationAdmin = true;
    mocks.byId.mockResolvedValue({
      position: {
        id: 7,
        name: "National Q",
        orgType: "nation",
        orgId: null,
        orgName: null,
        isActive: true,
      },
    });
    mount(7);
    await screen.findByRole("button", { name: "Clear Org Level" });
    fireEvent.click(screen.getByRole("button", { name: "Clear Org Level" }));
    expect(screen.getByLabelText<HTMLSelectElement>("Organization").value).toBe(
      "__national__",
    );
    expect(
      screen.getByRole("option", { name: "National (no org)" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({ id: 7, orgType: null, orgId: null }),
        expect.anything(),
      ),
    );
  });

  it.each([false, true])(
    "keeps a saved All-level position's matching organization (nation admin: %s)",
    async (nationAdmin) => {
      mocks.isNationAdmin = nationAdmin;
      mocks.byId.mockResolvedValue({
        position: {
          id: 7,
          name: "Region Q",
          orgType: null,
          orgId: 42,
          orgName: "Saved Region",
          isActive: true,
        },
      });
      mocks.all.mockResolvedValue({
        orgs: [
          { id: 42, name: "Saved Region", orgType: "region" },
          { id: 43, name: "Available AO", orgType: "ao" },
        ],
        total: 2,
      });
      mount(7);
      await screen.findByRole("option", { name: "Available AO" });
      fireEvent.change(screen.getByLabelText("Org Level"), {
        target: { value: "region" },
      });
      expect(
        screen.getByLabelText<HTMLSelectElement>("Organization").value,
      ).toBe("42");
      fireEvent.click(screen.getByRole("button", { name: /save/i }));
      await waitFor(() =>
        expect(mocks.save).toHaveBeenCalledWith(
          expect.objectContaining({ id: 7, orgType: "region", orgId: 42 }),
          expect.anything(),
        ),
      );
    },
  );

  it.each([false, true])(
    "does not restore ownership after changing Organization (nation admin: %s)",
    async (nationAdmin) => {
      mocks.isNationAdmin = nationAdmin;
      mocks.all.mockResolvedValue({
        orgs: [
          { id: 42, name: "Saved Region" },
          { id: 43, name: "Selected AO" },
        ],
        total: 2,
      });
      mocks.byId.mockResolvedValue({
        position: {
          id: 7,
          name: "Region Q",
          orgType: "region",
          orgId: 42,
          orgName: "Saved Region",
          isActive: true,
        },
      });
      mount(7);
      await waitFor(() =>
        expect(
          screen.getByLabelText<HTMLSelectElement>("Org Level").value,
        ).toBe("region"),
      );
      fireEvent.click(screen.getByRole("button", { name: "Clear Org Level" }));
      await screen.findByRole("option", { name: "Selected AO" });
      fireEvent.change(screen.getByLabelText("Organization"), {
        target: { value: "43" },
      });
      fireEvent.change(screen.getByLabelText("Org Level"), {
        target: { value: "region" },
      });
      fireEvent.click(screen.getByRole("button", { name: /save/i }));
      if (nationAdmin) {
        await waitFor(() =>
          expect(mocks.save).toHaveBeenCalledWith(
            expect.objectContaining({ id: 7, orgType: "region", orgId: null }),
            expect.anything(),
          ),
        );
      } else {
        await waitFor(() =>
          expect(toast.error).toHaveBeenCalledWith(
            "Only F3 Nation admins can create national positions. Pick an organization.",
          ),
        );
        expect(mocks.save).not.toHaveBeenCalled();
      }
    },
  );

  it("keeps an unsaved organization's label while all-level options load", async () => {
    let resolveAll!: (value: unknown) => void;
    const allLookup = new Promise((resolve) => {
      resolveAll = resolve;
    });
    mocks.all.mockImplementation(async (input) => {
      const { orgTypes } = input as { orgTypes: string[] };
      if (orgTypes.length > 1) return allLookup;
      return {
        orgs: [
          { id: 42, name: "Saved Region" },
          { id: 43, name: "Selected Region" },
        ],
        total: 2,
      };
    });
    mocks.byId.mockResolvedValue({
      position: {
        id: 7,
        name: "Region Q",
        orgType: "region",
        orgId: 42,
        orgName: "Saved Region",
        isActive: true,
      },
    });
    mount(7);
    await screen.findByRole("option", { name: "Selected Region" });
    fireEvent.change(screen.getByLabelText("Organization"), {
      target: { value: "43" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Clear Org Level" }));
    expect(screen.getByLabelText<HTMLSelectElement>("Organization").value).toBe(
      "43",
    );
    expect(
      screen.getByRole("option", { name: "Selected Region" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({ id: 7, orgType: null, orgId: 43 }),
        expect.anything(),
      ),
    );
    await act(async () => {
      resolveAll({ orgs: [{ id: 43, name: "Selected Region" }], total: 1 });
      await allLookup;
    });
    expect(
      screen.getAllByRole("option", { name: "Selected Region" }),
    ).toHaveLength(1);
  });

  it("clears ownership when choosing a different level after clearing", async () => {
    mocks.isNationAdmin = true;
    mocks.all.mockImplementation(async (input) => {
      const { orgTypes } = input as { orgTypes: string[] };
      return {
        orgs:
          orgTypes.length === 1 && orgTypes[0] === "ao"
            ? [{ id: 44, name: "Available AO" }]
            : [
                { id: 42, name: "Saved Region" },
                { id: 43, name: "Selected Region" },
                ...(orgTypes.length > 1
                  ? [{ id: 45, name: "All-level Org" }]
                  : []),
              ],
        total: 2,
      };
    });
    mocks.byId.mockResolvedValue({
      position: {
        id: 7,
        name: "Region Q",
        orgType: "region",
        orgId: 42,
        orgName: "Example Region",
        isActive: true,
      },
    });
    mount(7);
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLSelectElement>("Org Level").value).toBe(
        "region",
      ),
    );
    await screen.findByRole("option", { name: "Selected Region" });
    fireEvent.change(screen.getByLabelText("Organization"), {
      target: { value: "43" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Clear Org Level" }));
    await screen.findByRole("option", { name: "All-level Org" });
    fireEvent.change(screen.getByLabelText("Org Level"), {
      target: { value: "ao" },
    });
    await screen.findByRole("option", { name: "Available AO" });
    expect(screen.getByLabelText<HTMLSelectElement>("Organization").value).toBe(
      "",
    );
    expect(
      screen.queryByRole("option", { name: "Selected Region" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({ id: 7, orgType: "ao", orgId: null }),
        expect.anything(),
      ),
    );
  });

  it.each([false, true])(
    "preserves ownership when restoring a cleared level (nation admin: %s)",
    async (nationAdmin) => {
      mocks.isNationAdmin = nationAdmin;
      mocks.byId.mockResolvedValue({
        position: {
          id: 7,
          name: "Region Q",
          orgType: "region",
          orgId: 42,
          orgName: "Example Region",
          isActive: true,
        },
      });
      mount(7);
      await waitFor(() =>
        expect(
          screen.getByLabelText<HTMLSelectElement>("Org Level").value,
        ).toBe("region"),
      );
      fireEvent.click(screen.getByRole("button", { name: "Clear Org Level" }));
      fireEvent.change(screen.getByLabelText("Org Level"), {
        target: { value: "region" },
      });
      fireEvent.click(screen.getByRole("button", { name: /save/i }));
      await waitFor(() =>
        expect(mocks.save).toHaveBeenCalledWith(
          expect.objectContaining({
            id: 7,
            orgType: undefined,
            orgId: undefined,
          }),
          expect.anything(),
        ),
      );
    },
  );

  it("restores a cleared level after a reload while organizations load", async () => {
    const position = {
      id: 7,
      name: "Region Q",
      orgType: "region",
      orgId: 42,
      orgName: "Example Region",
      isActive: true,
    };
    mocks.byId.mockResolvedValue({ position });
    const { client } = mount(7);
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLSelectElement>("Org Level").value).toBe(
        "region",
      ),
    );
    mocks.all.mockReturnValue(new Promise(() => undefined));
    fireEvent.click(screen.getByRole("button", { name: "Clear Org Level" }));

    mocks.byId.mockResolvedValue({
      position: { ...position, name: "Renamed" },
    });
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["position"] });
    });
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe(
        "Renamed",
      ),
    );

    fireEvent.change(screen.getByLabelText("Org Level"), {
      target: { value: "region" },
    });
    expect(toast.error).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 7,
          orgType: undefined,
          orgId: undefined,
        }),
        expect.anything(),
      ),
    );
  });

  it("keeps the cleared level's organization label after a reload", async () => {
    const position = {
      id: 7,
      name: "Region Q",
      orgType: "region",
      orgId: 42,
      orgName: "Example Region",
      isActive: true,
    };
    mocks.byId.mockResolvedValue({ position });
    mocks.all.mockResolvedValue({
      orgs: [{ id: 42, name: "Example Region", orgType: "region" }],
    });
    const { client } = mount(7);
    await screen.findByRole("option", { name: "Example Region" });
    mocks.all.mockReturnValue(new Promise(() => undefined));
    fireEvent.click(screen.getByRole("button", { name: "Clear Org Level" }));

    mocks.byId.mockResolvedValue({
      position: {
        ...position,
        name: "Renamed",
        orgType: "area",
        orgId: 99,
        orgName: "Other Area",
      },
    });
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["position"] });
    });
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe(
        "Renamed",
      ),
    );

    expect(screen.getByLabelText<HTMLSelectElement>("Organization").value).toBe(
      "42",
    );
    expect(screen.getByRole("option", { name: "Example Region" })).toBeTruthy();
  });

  it("ignores an empty level selection without clearing ownership", async () => {
    mocks.byId.mockResolvedValue({
      position: {
        id: 7,
        name: "Region Q",
        orgType: "region",
        orgId: 42,
        orgName: "Example Region",
        isActive: true,
      },
    });
    mount(7);
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLSelectElement>("Org Level").value).toBe(
        "region",
      ),
    );
    fireEvent.change(screen.getByLabelText("Org Level"), {
      target: { value: "" },
    });
    expect(screen.getByLabelText<HTMLSelectElement>("Org Level").value).toBe(
      "region",
    );
    expect(screen.getByLabelText<HTMLSelectElement>("Organization").value).toBe(
      "42",
    );
    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 7,
          orgType: undefined,
          orgId: undefined,
        }),
        expect.anything(),
      ),
    );
  });

  it("clears the organization when selecting a different concrete level", async () => {
    mocks.isNationAdmin = true;
    mocks.byId.mockResolvedValue({
      position: {
        id: 7,
        name: "Region Q",
        orgType: "region",
        orgId: 42,
        orgName: "Example Region",
        isActive: true,
      },
    });
    mount(7);
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLSelectElement>("Org Level").value).toBe(
        "region",
      ),
    );
    fireEvent.change(screen.getByLabelText("Org Level"), {
      target: { value: "ao" },
    });
    await screen.findByRole("option", { name: "Example Territory" });
    expect(screen.getByLabelText<HTMLSelectElement>("Organization").value).toBe(
      "",
    );
    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({ id: 7, orgType: "ao", orgId: null }),
        expect.anything(),
      ),
    );
  });

  it.each([false, true])(
    "clears the level without changing the existing organization (nation admin: %s)",
    async (nationAdmin) => {
      mocks.isNationAdmin = nationAdmin;
      mocks.all.mockImplementation(async (input) => {
        const { orgTypes } = input as { orgTypes?: string[] };
        return {
          orgs: orgTypes?.includes("ao")
            ? [{ id: 99, name: "Example AO" }]
            : [{ id: 42, name: "Example Region" }],
          total: 1,
        };
      });
      mocks.byId.mockResolvedValue({
        position: {
          id: 7,
          name: "Region Q",
          orgType: "region",
          orgId: 42,
          orgName: "Example Region",
          isActive: true,
        },
      });
      mount(7);
      await waitFor(() =>
        expect(
          screen.getByLabelText<HTMLSelectElement>("Org Level").value,
        ).toBe("region"),
      );
      fireEvent.click(screen.getByRole("button", { name: "Clear Org Level" }));
      await screen.findByRole("option", { name: "Example AO" });
      await waitFor(() =>
        expect(mocks.all).toHaveBeenCalledWith(
          expect.objectContaining({ orgTypes: [...OrgType], onlyMine: true }),
        ),
      );
      expect(
        screen.getByLabelText<HTMLSelectElement>("Organization").value,
      ).toBe("42");
      expect(
        screen.getByLabelText<HTMLSelectElement>("Organization").disabled,
      ).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: /save/i }));
      await waitFor(() =>
        expect(mocks.save).toHaveBeenCalledWith(
          expect.objectContaining({ id: 7, orgType: null, orgId: 42 }),
          expect.anything(),
        ),
      );
    },
  );
});
