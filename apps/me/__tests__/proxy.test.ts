import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  ACCESS_TOKEN_COOKIE_NAME,
  REFRESH_TOKEN_COOKIE_NAME,
} from "@/lib/auth/constants";

// Mocks must be declared before imports that trigger module evaluation.
vi.mock("@f3nation/sso-next-old", async () => {
  const actual = await vi.importActual("@f3nation/sso-next-old");
  return { ...(actual as object), verifyAccessToken: vi.fn() };
});

vi.mock("@/lib/auth/oauth", () => ({
  sso: { refreshToken: vi.fn() },
}));

vi.mock("@/lib/logging", () => ({
  logDebug: vi.fn(),
  logWarn: vi.fn(),
}));

describe("proxy middleware", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function makeRequest(
    pathname: string,
    init?: { headers?: Record<string, string> },
  ): NextRequest {
    return new NextRequest(`http://localhost:3003${pathname}`, init);
  }

  it("allows /health through without any auth check", async () => {
    const { proxy } = await import("../src/proxy");
    const response = await proxy(makeRequest("/health"));

    // NextResponse.next() produces a 200 response with no Location header.
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
  });

  it("allows / through without auth check", async () => {
    const { proxy } = await import("../src/proxy");
    const response = await proxy(makeRequest("/"));

    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
  });

  it.each([
    "/account-merge/decline",
    "/api/account-merge/decline",
    "/api/account-merge/decline/view",
  ])("allows %s through, since an email link opens it", async (path) => {
    const { proxy } = await import("../src/proxy");
    const response = await proxy(makeRequest(path));

    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
  });

  it("redirects an unauthenticated request to a protected path", async () => {
    const { proxy } = await import("../src/proxy");
    const response = await proxy(makeRequest("/profile"));

    // No tokens → redirect to login at "/"
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toMatch(
      /^http:\/\/localhost:3003/,
    );
  });

  it("returns 401 for a non-navigation request when the refresh token is dead", async () => {
    const { sso } = await import("@/lib/auth/oauth");
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const refreshToken = sso.refreshToken as ReturnType<typeof vi.fn>;
    refreshToken.mockRejectedValueOnce(new Error("invalid_grant"));

    const { proxy } = await import("../src/proxy");
    const response = await proxy(
      makeRequest("/profile", {
        headers: { cookie: `${REFRESH_TOKEN_COOKIE_NAME}=stale-token` },
      }),
    );

    // No sec-fetch-mode header (as any non-browser client would send) must
    // not be treated as a pass-through — it must be rejected outright.
    expect(response.status).toBe(401);
    expect(response.headers.get("location")).toBeNull();
    // Must not clobber a concurrent request's freshly-rotated cookies (#375).
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("redirects and clears cookies for a navigation request when the refresh token is dead", async () => {
    const { sso } = await import("@/lib/auth/oauth");
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const refreshToken = sso.refreshToken as ReturnType<typeof vi.fn>;
    refreshToken.mockRejectedValueOnce(new Error("invalid_grant"));

    const { proxy } = await import("../src/proxy");
    const response = await proxy(
      makeRequest("/profile", {
        headers: {
          cookie: `${REFRESH_TOKEN_COOKIE_NAME}=stale-token`,
          "sec-fetch-mode": "navigate",
        },
      }),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toMatch(
      /^http:\/\/localhost:3003/,
    );

    const setCookieHeader = response.headers.get("set-cookie");
    expect(setCookieHeader).toContain(`${ACCESS_TOKEN_COOKIE_NAME}=`);
    expect(setCookieHeader).toContain(`${REFRESH_TOKEN_COOKIE_NAME}=`);
    expect(setCookieHeader).toContain("Max-Age=0");
  });

  describe("a Breakdown address", () => {
    it("lets a visitor with no session through to the page", async () => {
      const { proxy } = await import("../src/proxy");
      for (const path of ["/2026", "/2026/", "/2011?from=slack"]) {
        const response = await proxy(makeRequest(path));

        expect(response.status).toBe(200);
        expect(response.headers.get("location")).toBeNull();
      }
    });

    it("clears a dead session on the way through", async () => {
      const { sso } = await import("@/lib/auth/oauth");
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const refreshToken = sso.refreshToken as ReturnType<typeof vi.fn>;
      refreshToken.mockRejectedValueOnce(new Error("invalid_grant"));

      const { proxy } = await import("../src/proxy");
      const response = await proxy(
        makeRequest("/2026", {
          headers: {
            cookie: `${REFRESH_TOKEN_COOKIE_NAME}=stale-token`,
            "sec-fetch-mode": "navigate",
          },
        }),
      );

      expect(response.status).toBe(200);
      const setCookieHeader = response.headers.get("set-cookie");
      expect(setCookieHeader).toContain(`${ACCESS_TOKEN_COOKIE_NAME}=`);
      expect(setCookieHeader).toContain(`${REFRESH_TOKEN_COOKIE_NAME}=`);
      expect(setCookieHeader).toContain("Max-Age=0");
    });

    it("opens nothing else that only looks like one", async () => {
      const { proxy } = await import("../src/proxy");
      for (const path of ["/2026/profile", "/20261", "/202", "/profile/2026"]) {
        const response = await proxy(makeRequest(path));

        expect(response.status).toBe(307);
        expect(response.headers.get("location")).toContain("/?redirect=");
      }
      expect((await proxy(makeRequest("/api/2026"))).status).toBe(401);
    });
  });
});
