import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useProfileEditorOrgs } from "./use-profile-editor-orgs";

const mocks = vi.hoisted(() => ({
  accessible: vi.fn(),
  data: undefined as { id: number; roles: string[] }[] | undefined,
  fetchPage: undefined as
    | ((page: { pageIndex: number; pageSize: number }) => Promise<unknown>)
    | undefined,
  isError: false,
}));

vi.mock("~/orpc/client", () => ({
  client: { org: { accessible: mocks.accessible } },
}));
vi.mock("~/utils/hooks/use-fetch-all-pages", () => ({
  useFetchAllPages: (options: { fetchPage: typeof mocks.fetchPage }) => {
    mocks.fetchPage = options.fetchPage;
    return { data: mocks.data, isError: mocks.isError };
  },
}));

describe("useProfileEditorOrgs", () => {
  it("keeps the orgs the user edits or administers, and those listed with no direct role", () => {
    mocks.data = [
      { id: 1, roles: [] },
      { id: 2, roles: ["admin"] },
      { id: 3, roles: ["editor"] },
      { id: 4, roles: ["user"] },
    ];
    const { result } = renderHook(() => useProfileEditorOrgs());

    expect(result.current.orgs.map((org) => org.id)).toEqual([1, 2, 3]);
    expect(result.current.isLoaded).toBe(true);
  });

  it("isn't loaded before the list arrives", () => {
    mocks.data = undefined;
    const { result } = renderHook(() => useProfileEditorOrgs());

    expect(result.current).toEqual({
      orgs: [],
      isLoaded: false,
      isError: false,
    });
  });

  it.each([
    [undefined, true],
    [[], false],
  ])(
    "reports a failed lookup only when there is no list (%o)",
    (data, isError) => {
      mocks.data = data;
      mocks.isError = true;
      const { result } = renderHook(() => useProfileEditorOrgs());

      expect(result.current.isError).toBe(isError);
      mocks.isError = false;
    },
  );

  it("pages through the accessible orgs", async () => {
    renderHook(() => useProfileEditorOrgs());
    mocks.accessible.mockResolvedValue({ orgs: [{ id: 1 }], total: 1 });

    await expect(
      mocks.fetchPage?.({ pageIndex: 2, pageSize: 50 }),
    ).resolves.toEqual({ items: [{ id: 1 }], total: 1 });
    expect(mocks.accessible).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ pageIndex: 2, pageSize: 50 }),
    );
  });
});
