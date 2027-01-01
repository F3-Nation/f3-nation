import type * as OrpcClient from "@orpc/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { API_REQUEST_TIMEOUT_MS } from "~/lib/api/availability";

const { cookiesMock, profileMock, byIdMock } = vi.hoisted(() => ({
  cookiesMock: vi.fn(),
  profileMock: vi.fn(),
  byIdMock: vi.fn(),
}));

vi.mock("next/headers", () => ({ cookies: cookiesMock }));

vi.mock("@orpc/client", async (importOriginal) => ({
  ...(await importOriginal<typeof OrpcClient>()),
  createORPCClient: () => ({
    me: { profile: profileMock },
    user: { byId: byIdMock },
  }),
}));

describe("getMyProfile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("F3_API_BASE_URL", "https://api.test.com");
    cookiesMock.mockResolvedValue({
      get: vi.fn().mockReturnValue({ value: "token" }),
    });
  });

  it("bounds the profile request with a timeout", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    profileMock.mockResolvedValue({ user: { roles: [] } });

    const { getMyProfile } = await import("~/lib/api/client");
    await getMyProfile();

    expect(timeoutSpy).toHaveBeenCalledWith(API_REQUEST_TIMEOUT_MS);
    const signal: unknown = timeoutSpy.mock.results[0]?.value;
    expect(profileMock).toHaveBeenCalledWith(undefined, { signal });
  });
});

describe("getUserById", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.stubEnv("F3_API_BASE_URL", "https://api.test.com");
    cookiesMock.mockResolvedValue({
      get: vi.fn().mockReturnValue({ value: "token" }),
    });
  });

  it("asks the API for the person and their contact details, with a time limit", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const user = { id: 7 };
    const response = { user, includePii: true };
    byIdMock.mockResolvedValue(response);

    const { getUserById } = await import("~/lib/api/client");
    await expect(getUserById(7)).resolves.toBe(response);

    expect(timeoutSpy).toHaveBeenCalledExactlyOnceWith(API_REQUEST_TIMEOUT_MS);
    const signal: unknown = timeoutSpy.mock.results[0]?.value;
    expect(byIdMock).toHaveBeenCalledExactlyOnceWith(
      { id: 7, includePii: true },
      { signal },
    );
  });

  it("doesn't call the API without a signed-in caller", async () => {
    cookiesMock.mockResolvedValue({ get: vi.fn() });

    const { getUserById } = await import("~/lib/api/client");

    await expect(getUserById(7)).rejects.toThrow("Missing access token");
    expect(byIdMock).not.toHaveBeenCalled();
  });
});
