/**
 * Tests for rate limiting middleware in shared.ts
 *
 * Tests the base middleware that applies rate limiting to all API requests.
 */

import { createRouterClient } from "@orpc/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as ApiLogger from "./logger";

// Mock the MemoryRatelimiter before importing shared.ts
const mockLimit = vi.fn();
const maxRequests = 10;

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: mockLimit };
  }),
}));

// No cookie is ever presented in these tests, so getSessionFromHeaders
// always resolves null regardless of environment -- this isolates dev-mock
// session behavior from NextAuth's own request handling.
vi.mock("@acme/auth", () => ({
  getSessionFromHeaders: vi.fn(() => Promise.resolve(null)),
}));

const { mockLogWarn } = vi.hoisted(() => ({ mockLogWarn: vi.fn() }));

vi.mock("./logger", async (importOriginal) => ({
  ...(await importOriginal<typeof ApiLogger>()),
  logWarn: mockLogWarn,
}));

// Helper to create a test client with custom headers
const createTestClientWithHeaders = async (headers: Headers) => {
  const { publicProcedure } = await import("./shared");

  // Create a simple test router
  const testRouter = {
    test: publicProcedure.handler(() => ({ message: "success" })),
  };

  return createRouterClient(testRouter, {
    context: () => ({
      reqHeaders: headers,
    }),
  });
};

describe("Rate Limiting Middleware", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.resetModules();
  });

  it("should allow request when rate limit is not exceeded", async () => {
    // Setup: limiter returns success
    mockLimit.mockResolvedValue({
      success: true,
      limit: maxRequests,
      remaining: 9,
      reset: Date.now() + 60000,
    });

    const mockHeaders = new Headers({
      "x-forwarded-for": "192.168.1.1",
    });

    const client = await createTestClientWithHeaders(mockHeaders);
    const result = await client.test();

    expect(result).toEqual({ message: "success" });
    expect(mockLimit).toHaveBeenCalledWith("192.168.1.1");
  });

  it("should use x-real-ip when x-forwarded-for is not present", async () => {
    mockLimit.mockResolvedValue({
      success: true,
      limit: maxRequests,
      remaining: 9,
      reset: Date.now() + 60000,
    });

    const mockHeaders = new Headers({
      "x-real-ip": "10.0.0.1",
    });

    const client = await createTestClientWithHeaders(mockHeaders);
    await client.test();

    expect(mockLimit).toHaveBeenCalledWith("10.0.0.1");
  });

  it("should use 'anonymous' when no IP headers are present", async () => {
    mockLimit.mockResolvedValue({
      success: true,
      limit: maxRequests,
      remaining: 9,
      reset: Date.now() + 60000,
    });

    const mockHeaders = new Headers();

    const client = await createTestClientWithHeaders(mockHeaders);
    await client.test();

    expect(mockLimit).toHaveBeenCalledWith("anonymous");
  });

  it("should throw TOO_MANY_REQUESTS error when rate limit is exceeded", async () => {
    const resetTime = Date.now() + 30000; // 30 seconds from now
    mockLimit.mockResolvedValue({
      success: false,
      limit: maxRequests,
      remaining: 0,
      reset: resetTime,
    });

    const mockHeaders = new Headers({
      "x-forwarded-for": "192.168.1.1",
    });

    const client = await createTestClientWithHeaders(mockHeaders);

    const message = await client.test().then(
      () => {
        throw new Error("Expected rate limit error to be thrown");
      },
      (error) => (error as Error).message,
    );
    expect(message).toMatch(/Rate limit exceeded/);
    expect(message).toMatch(/Try again in \d+s/);
  });

  it("should use fallback retry time when reset is not provided", async () => {
    mockLimit.mockResolvedValue({
      success: false,
      limit: maxRequests,
      remaining: 0,
      // No reset time provided
    });

    const mockHeaders = new Headers({
      "x-forwarded-for": "192.168.1.1",
    });

    const client = await createTestClientWithHeaders(mockHeaders);

    const message = await client.test().then(
      () => {
        throw new Error("Expected rate limit error to be thrown");
      },
      (error) => (error as Error).message,
    );
    // Should use fallback of 60 seconds
    expect(message).toMatch(/Try again in 60s/);
  });

  it("should prefer x-forwarded-for over x-real-ip", async () => {
    mockLimit.mockResolvedValue({
      success: true,
      limit: maxRequests,
      remaining: 9,
      reset: Date.now() + 60000,
    });

    const mockHeaders = new Headers({
      "x-forwarded-for": "192.168.1.1",
      "x-real-ip": "10.0.0.1",
    });

    const client = await createTestClientWithHeaders(mockHeaders);
    await client.test();

    expect(mockLimit).toHaveBeenCalledWith("192.168.1.1");
  });

  it("keys on the hop Cloud Run appended, not the caller-set leftmost entry", async () => {
    mockLimit.mockResolvedValue({
      success: true,
      limit: maxRequests,
      remaining: 9,
      reset: Date.now() + 60000,
    });

    // Caller sent "203.0.113.50, 70.41.3.18"; Cloud Run appended the real
    // client IP. Only that last entry can't be forged.
    const mockHeaders = new Headers({
      "x-forwarded-for": "203.0.113.50, 70.41.3.18, 150.172.238.178",
    });

    const client = await createTestClientWithHeaders(mockHeaders);
    await client.test();

    expect(mockLimit).toHaveBeenCalledWith("150.172.238.178");
  });

  it("gives every spoofed x-forwarded-for from one client the same bucket", async () => {
    mockLimit.mockResolvedValue({
      success: true,
      limit: maxRequests,
      remaining: 9,
      reset: Date.now() + 60000,
    });

    const client = await createTestClientWithHeaders(
      new Headers({ "x-forwarded-for": "1.1.1.1, 198.51.100.7" }),
    );
    await client.test();
    const client2 = await createTestClientWithHeaders(
      new Headers({ "x-forwarded-for": "2.2.2.2, 3.3.3.3, 198.51.100.7" }),
    );
    await client2.test();

    expect(mockLimit).toHaveBeenNthCalledWith(1, "198.51.100.7");
    expect(mockLimit).toHaveBeenNthCalledWith(2, "198.51.100.7");
  });

  it("keys a proxied request on the client IP the proxy reports with a matching secret", async () => {
    vi.stubEnv("PROXY_CLIENT_IP_SECRET", "s".repeat(32));
    mockLimit.mockResolvedValue({
      success: true,
      limit: maxRequests,
      remaining: 9,
      reset: Date.now() + 60000,
    });

    // The API's trusted hop is the map proxy's egress IP (35.191.0.1).
    const client = await createTestClientWithHeaders(
      new Headers({
        "x-forwarded-for": "198.51.100.7, 35.191.0.1",
        "x-f3-client-ip": "198.51.100.7",
        "x-f3-proxy-secret": "s".repeat(32),
      }),
    );
    await client.test();

    expect(mockLimit).toHaveBeenCalledWith("198.51.100.7");
    vi.unstubAllEnvs();
  });

  it("ignores a reported client IP whose secret does not match", async () => {
    vi.stubEnv("PROXY_CLIENT_IP_SECRET", "s".repeat(32));
    mockLimit.mockResolvedValue({
      success: true,
      limit: maxRequests,
      remaining: 9,
      reset: Date.now() + 60000,
    });

    const client = await createTestClientWithHeaders(
      new Headers({
        "x-forwarded-for": "198.51.100.7",
        "x-f3-client-ip": "6.6.6.6",
        "x-f3-proxy-secret": "t".repeat(32),
      }),
    );
    await client.test();

    expect(mockLimit).toHaveBeenCalledWith("198.51.100.7");
    vi.unstubAllEnvs();
  });

  it("should handle x-forwarded-for with spaces and empty entries", async () => {
    mockLimit.mockResolvedValue({
      success: true,
      limit: maxRequests,
      remaining: 9,
      reset: Date.now() + 60000,
    });

    const mockHeaders = new Headers({
      "x-forwarded-for": "  192.168.1.100  ,  10.0.0.1  , ",
    });

    const client = await createTestClientWithHeaders(mockHeaders);
    await client.test();

    expect(mockLimit).toHaveBeenCalledWith("10.0.0.1");
  });
});

describe("Development mock session", () => {
  beforeEach(() => {
    mockLimit.mockResolvedValue({
      success: true,
      limit: maxRequests,
      remaining: 9,
      reset: Date.now() + 60000,
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.doUnmock("@acme/db/client");
    vi.resetModules();
    mockLogWarn.mockClear();
  });

  it("publicReadProcedure sees a null session for an unauthenticated dev request", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const { publicReadProcedure } = await import("./shared");

    const testRouter = {
      test: publicReadProcedure.handler(({ context }) => ({
        session: context.session,
      })),
    };
    const client = createRouterClient(testRouter, {
      context: () => ({ reqHeaders: new Headers() }),
    });

    await expect(client.test()).resolves.toEqual({ session: null });
  });

  const callProtected = async (reqHeaders = new Headers()) => {
    const { protectedProcedure } = await import("./shared");

    const testRouter = {
      test: protectedProcedure.handler(({ context }) => ({
        userId: context.session?.user?.id,
      })),
    };
    const client = createRouterClient(testRouter, {
      context: () => ({ reqHeaders }),
    });
    return client.test();
  };

  const stubLocalDev = () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("NEXT_PUBLIC_CHANNEL", "local");
    vi.stubEnv("ALLOW_DEV_MOCK_SESSION", "true");
  };

  const expectRefused = async (call: Promise<unknown>) => {
    await expect(call).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(mockLogWarn).not.toHaveBeenCalledWith(
      "api.auth.dev_mock_session_issued",
    );
  };

  it("protectedProcedure issues the dev mock session for an unauthenticated local request", async () => {
    stubLocalDev();

    await expect(callProtected()).resolves.toEqual({ userId: "0" });
    expect(mockLogWarn).toHaveBeenCalledWith(
      "api.auth.dev_mock_session_issued",
    );
  });

  it("does not mask a rejected bearer token with the dev mock session", async () => {
    stubLocalDev();
    // A `Client` header sends the token past the JWT check to the API-key
    // lookup; finding no row makes getSession return null, so only the
    // bearer-token check stands between this request and the mock.
    vi.doMock("@acme/db/client", () => ({
      db: {
        select: () => ({
          from: () => ({
            innerJoin: () => ({ where: () => Promise.resolve([]) }),
          }),
        }),
      },
    }));

    await expectRefused(
      callProtected(
        new Headers({
          Authorization: "Bearer not-a-real-token",
          Client: "test",
        }),
      ),
    );
  });

  it("personalUserProcedure refuses the dev mock session", async () => {
    stubLocalDev();
    const { personalUserProcedure } = await import("./shared");

    const client = createRouterClient(
      { test: personalUserProcedure.handler(() => ({ ok: true })) },
      { context: () => ({ reqHeaders: new Headers() }) },
    );

    await expect(client.test()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });

  it.each(["", "false"])(
    "refuses the dev mock session when ALLOW_DEV_MOCK_SESSION is %j",
    async (flag) => {
      stubLocalDev();
      vi.stubEnv("ALLOW_DEV_MOCK_SESSION", flag);

      await expectRefused(callProtected());
    },
  );

  it.each(["staging", "prod", "ci", "branch", "dev"])(
    "refuses the dev mock session on channel %j even with NODE_ENV=development and the flag",
    async (channel) => {
      stubLocalDev();
      vi.stubEnv("NEXT_PUBLIC_CHANNEL", channel);

      await expectRefused(callProtected());
    },
  );

  it("refuses the dev mock session outside NODE_ENV=development", async () => {
    stubLocalDev();
    vi.stubEnv("NODE_ENV", "production");

    await expectRefused(callProtected());
  });
});
