// @vitest-environment node

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/auth/server", () => ({
  getAccessToken: vi.fn(() => Promise.resolve("admin-access-token")),
}));

const logWarn = vi.fn();
vi.mock("~/lib/logging", () => ({ logWarn }));

const fetchSpy = vi
  .fn<(url: URL, init: RequestInit) => Promise<Response>>()
  .mockResolvedValue(new Response("ok"));
vi.stubGlobal("fetch", fetchSpy);

const forwardedHeaders = () => fetchSpy.mock.calls[0]![1].headers as Headers;

describe("admin oRPC proxy route", () => {
  beforeEach(() => {
    vi.resetModules();
    fetchSpy.mockClear();
    logWarn.mockClear();
    vi.stubEnv("F3_API_BASE_URL", "http://localhost:3001");
    // CI exports a mock secret; each test sets the one it needs.
    vi.stubEnv("PROXY_CLIENT_IP_SECRET", undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([undefined, "orpc", "scalar-api", "f3-map"])(
    "identifies Admin when the caller's client header is %s",
    async (client) => {
      const { GET } = await import("~/app/api/orpc/[[...rest]]/route");
      await GET(
        new NextRequest("http://localhost:3000/api/orpc/v1/ping", {
          headers: client === undefined ? {} : { client },
        }),
      );
      expect(
        (fetchSpy.mock.calls[0]![1].headers as Headers).get("client"),
      ).toBe("f3-admin");
    },
  );

  it("reports the browser's trusted hop to the API with the proxy secret", async () => {
    vi.stubEnv("PROXY_CLIENT_IP_SECRET", "s".repeat(32));
    const { GET } = await import("~/app/api/orpc/[[...rest]]/route");

    await GET(
      new NextRequest("http://localhost:3002/api/orpc/v1/ping", {
        headers: {
          "x-forwarded-for": "9.9.9.9, 198.51.100.7",
          "x-f3-client-ip": "6.6.6.6",
          "x-f3-proxy-secret": "guess",
        },
      }),
    );

    expect(forwardedHeaders().get("x-f3-client-ip")).toBe("198.51.100.7");
    expect(forwardedHeaders().get("x-f3-proxy-secret")).toBe("s".repeat(32));
    expect(forwardedHeaders().get("authorization")).toBe(
      "Bearer admin-access-token",
    );
  });

  it("strips caller-sent proxy client-IP headers when no secret is configured", async () => {
    const { GET } = await import("~/app/api/orpc/[[...rest]]/route");

    await GET(
      new NextRequest("http://localhost:3002/api/orpc/v1/ping", {
        headers: {
          "x-forwarded-for": "198.51.100.7",
          "x-f3-client-ip": "6.6.6.6",
          "x-f3-proxy-secret": "guess",
        },
      }),
    );

    expect(forwardedHeaders().has("x-f3-client-ip")).toBe(false);
    expect(forwardedHeaders().has("x-f3-proxy-secret")).toBe(false);
  });

  const write = async (headers: Record<string, string>, method = "POST") => {
    vi.stubEnv("F3_ADMIN_BASE_URL", "https://admin.example.test/");
    const route = await import("~/app/api/orpc/[[...rest]]/route");
    return route.POST(
      new NextRequest("http://localhost:3002/api/orpc/v1/feedback/submit", {
        method,
        headers,
        body: "{}",
      }),
    );
  };

  it.each<[string, Record<string, string>]>([
    ["a sibling site", { "sec-fetch-site": "same-site" }],
    ["another site", { "sec-fetch-site": "cross-site" }],
    ["outside any page", { "sec-fetch-site": "none" }],
    [
      "a sibling site claiming Admin's origin",
      {
        "sec-fetch-site": "same-site",
        origin: "https://admin.example.test",
      },
    ],
    ["another origin", { origin: "https://map.example.test" }],
    ["an opaque origin", { origin: "null" }],
    ["no stated origin", {}],
  ])("refuses a write from %s", async (_, headers) => {
    const response = await write(headers);

    expect(response.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(logWarn).toHaveBeenCalledExactlyOnceWith(
      "admin.orpc_proxy.cross_site_refused",
      {
        method: "POST",
        secFetchSite: headers["sec-fetch-site"] ?? null,
        hasOrigin: "origin" in headers,
      },
    );
  });

  it.each<[string, Record<string, string>]>([
    ["Sec-Fetch-Site", { "sec-fetch-site": "same-origin" }],
    ["Origin", { origin: "https://admin.example.test" }],
  ])("forwards Admin's own write, told by %s", async (_, headers) => {
    const response = await write(headers);

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it.each(["PUT", "PATCH", "DELETE"])(
    "refuses a cross-site %s too",
    async (method) => {
      const response = await write({ "sec-fetch-site": "same-site" }, method);

      expect(response.status).toBe(403);
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );
});
