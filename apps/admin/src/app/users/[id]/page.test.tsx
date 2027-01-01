import { beforeEach, describe, expect, it, vi } from "vitest";

import UserEditPage from "./page";

const mocks = vi.hoisted(() => ({
  byId: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("next/navigation", () => ({ notFound: mocks.notFound }));
vi.mock("~/lib/api/client", () => ({ getUserById: mocks.byId }));
vi.mock("./user-mutate", () => ({ default: () => null }));

function renderPage(id: string) {
  return UserEditPage({ params: Promise.resolve({ id }) });
}

describe("UserEditPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each(["abc", "1.5", "-1", "2147483648"])(
    "404s on id %s without calling the API",
    async (id) => {
      await expect(renderPage(id)).rejects.toThrow("NEXT_NOT_FOUND");
      expect(mocks.byId).not.toHaveBeenCalled();
    },
  );

  it("404s when the user does not exist", async () => {
    mocks.byId.mockResolvedValue({ user: null, includePii: false });
    await expect(renderPage("7")).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.byId).toHaveBeenCalledExactlyOnceWith(7);
  });

  it("calls the API for the largest int4 id", async () => {
    mocks.byId.mockResolvedValue({
      user: { id: 2147483647 },
      includePii: true,
    });
    await renderPage("2147483647");
    expect(mocks.byId).toHaveBeenCalledExactlyOnceWith(2147483647);
  });

  it("renders the form for an existing user", async () => {
    const user = { id: 7 };
    mocks.byId.mockResolvedValue({ user, includePii: false });
    const element = await renderPage("7");
    expect(element.props).toEqual({ user, includePii: false });
    expect(mocks.notFound).not.toHaveBeenCalled();
  });

  it("lets API errors reach the error boundary", async () => {
    mocks.byId.mockRejectedValue(new Error("UNAUTHORIZED"));
    await expect(renderPage("7")).rejects.toThrow("UNAUTHORIZED");
    expect(mocks.notFound).not.toHaveBeenCalled();
  });
});
