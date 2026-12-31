import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { ORPCError } from "@orpc/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import AdminDeleteModal from "~/app/_components/modal/admin-delete-modal";
import type { DataType, ModalType } from "~/utils/store/modal";
import { DeleteType } from "~/utils/store/modal";

type DeleteData = DataType[ModalType.ADMIN_DELETE_CONFIRMATION];

const mocks = vi.hoisted(() => ({
  // Records which endpoint was called, so a type wired to the wrong one fails.
  remove: vi.fn<(endpoint: string, input: unknown) => Promise<void>>(),
  invalidateQueries: vi.fn<(segment: string) => Promise<void>>(),
  closeModal: vi.fn<() => void>(),
  refresh: vi.fn<() => void>(),
  toast: {
    success: vi.fn<(message: string) => void>(),
    error: vi.fn<(message: string) => void>(),
  },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));
vi.mock("@acme/ui/toast", () => ({ toast: mocks.toast }));
vi.mock("~/utils/store/modal", async (original) => ({
  ...(await original<object>()),
  closeModal: () => mocks.closeModal(),
}));
vi.mock("~/orpc/react", async () => {
  const { ORPCError } = await import("@orpc/client");
  const endpoint = (name: string) => ({
    delete: { call: (input: unknown) => mocks.remove(name, input) },
  });
  return {
    ORPCError,
    invalidateQueries: mocks.invalidateQueries,
    orpc: {
      org: endpoint("org"),
      event: endpoint("event"),
      eventType: endpoint("eventType"),
      user: endpoint("user"),
      location: endpoint("location"),
      position: endpoint("position"),
      eventInstance: endpoint("eventInstance"),
    },
  };
});

const deactivate = () =>
  fireEvent.click(screen.getByRole("button", { name: "Deactivate" }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.remove.mockResolvedValue(undefined);
  mocks.invalidateQueries.mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("AdminDeleteModal", () => {
  it.each<{
    data: DeleteData;
    label: string;
    endpoint: string;
    refreshed: string[];
  }>([
    {
      data: { id: 11, type: DeleteType.ORG, orgType: "region" },
      label: "Region",
      endpoint: "org",
      refreshed: ["org", "map"],
    },
    {
      data: { id: 12, type: DeleteType.ORG, orgType: "ao" },
      label: "AO",
      endpoint: "org",
      refreshed: ["org", "map"],
    },
    {
      data: { id: 13, type: DeleteType.EVENT },
      label: "Event",
      endpoint: "event",
      refreshed: ["event", "map"],
    },
    {
      data: { id: 14, type: DeleteType.EVENT_TYPE },
      label: "Event Type",
      endpoint: "eventType",
      refreshed: ["eventType", "map"],
    },
    {
      data: { id: 15, type: DeleteType.USER },
      label: "User",
      endpoint: "user",
      refreshed: ["user"],
    },
    {
      data: { id: 16, type: DeleteType.LOCATION },
      label: "Location",
      endpoint: "location",
      refreshed: ["location", "map"],
    },
    {
      data: { id: 17, type: DeleteType.POSITION },
      label: "Position",
      endpoint: "position",
      refreshed: ["position"],
    },
    {
      data: { id: 18, type: DeleteType.EVENT_INSTANCE },
      label: "Event Instance",
      endpoint: "eventInstance",
      refreshed: ["eventInstance", "map"],
    },
  ])(
    "deactivates the $label it names and refreshes $refreshed",
    async ({ data, label, endpoint, refreshed }) => {
      render(<AdminDeleteModal data={data} />);
      expect(
        screen.getByText(`Are you sure you want to deactivate this ${label}?`),
      ).toBeTruthy();
      expect(mocks.remove).not.toHaveBeenCalled();

      deactivate();

      await waitFor(() => expect(mocks.closeModal).toHaveBeenCalledTimes(1));
      expect(mocks.remove.mock.calls).toEqual([[endpoint, { id: data.id }]]);
      expect(mocks.invalidateQueries.mock.calls).toEqual(
        refreshed.map((segment) => [segment]),
      );
      expect(mocks.refresh).toHaveBeenCalledTimes(1);
      expect(mocks.toast.success).toHaveBeenCalledWith(
        `Successfully deactivated ${label.toLowerCase()}`,
      );
      expect(mocks.toast.error).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      reason: "a refusal",
      error: new ORPCError("UNAUTHORIZED", { message: "No access" }),
      message: "You are not authorized to deactivate this user",
    },
    {
      reason: "a conflict",
      error: new ORPCError("CONFLICT", { message: "User has history" }),
      message: "Failed to deactivate: User has history",
    },
    {
      reason: "a failure with no message",
      error: "offline",
      message: "Failed to deactivate",
    },
  ])("reports $reason and stays open for a retry", async (failure) => {
    mocks.remove.mockRejectedValueOnce(failure.error);
    render(<AdminDeleteModal data={{ id: 15, type: DeleteType.USER }} />);

    deactivate();

    await waitFor(() =>
      expect(mocks.toast.error.mock.calls).toEqual([[failure.message]]),
    );
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(mocks.invalidateQueries).not.toHaveBeenCalled();
    expect(mocks.closeModal).not.toHaveBeenCalled();

    const retry = screen.getByRole<HTMLButtonElement>("button", {
      name: "Deactivate",
    });
    await waitFor(() => expect(retry.disabled).toBe(false));
    fireEvent.click(retry);
    await waitFor(() => expect(mocks.closeModal).toHaveBeenCalledTimes(1));
    expect(mocks.remove).toHaveBeenCalledTimes(2);
  });

  it("disables both buttons while the request is running", async () => {
    let finish: () => void = () => undefined;
    mocks.remove.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    render(<AdminDeleteModal data={{ id: 13, type: DeleteType.EVENT }} />);

    deactivate();

    for (const name of ["Deactivate", "Cancel"]) {
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name }).disabled,
      ).toBe(true);
    }
    finish();
    await waitFor(() => expect(mocks.closeModal).toHaveBeenCalledTimes(1));
  });

  it("closes without deactivating anything on Cancel", () => {
    render(<AdminDeleteModal data={{ id: 13, type: DeleteType.EVENT }} />);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(mocks.closeModal).toHaveBeenCalledTimes(1);
    expect(mocks.remove).not.toHaveBeenCalled();
  });
});
