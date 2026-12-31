import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as OrpcClient from "@orpc/client";
import { getUserById } from "./client";

const mocks = vi.hoisted(() => ({ byId: vi.fn(), cookie: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: mocks.cookie }),
}));
vi.mock("@orpc/client", async (importOriginal) => ({
  ...(await importOriginal<typeof OrpcClient>()),
  createORPCClient: () => ({ user: { byId: mocks.byId } }),
}));

describe("getUserById", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("F3_API_BASE_URL", "https://api.example.test");
    mocks.cookie.mockReturnValue({ value: "token" });
  });

  it("asks the API for the person with their contact details, with a time limit", async () => {
    const user = { id: 7 };
    mocks.byId.mockResolvedValue({ user });

    await expect(getUserById(7)).resolves.toBe(user);
    expect(mocks.byId).toHaveBeenCalledExactlyOnceWith(
      { id: 7, includePii: true },
      { signal: expect.any(AbortSignal) as AbortSignal },
    );
  });

  it("doesn't call the API without a signed-in caller", async () => {
    mocks.cookie.mockReturnValue(undefined);

    await expect(getUserById(7)).rejects.toThrow("Missing access token");
    expect(mocks.byId).not.toHaveBeenCalled();
  });
});
