import type { Instrumentation } from "next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { onRequestError, register } from "~/instrumentation";

const {
  logError,
  registerObservability,
  registerLoggerErrorReporter,
  flushObservability,
  mockEnv,
} = vi.hoisted(() => {
  const mockEnv: { F3_CHANNEL?: string; NODE_ENV: string } = {
    F3_CHANNEL: "prod",
    NODE_ENV: "production",
  };
  return {
    logError: vi.fn(),
    registerObservability: vi.fn(),
    registerLoggerErrorReporter: vi.fn(),
    flushObservability: vi.fn(() => Promise.resolve()),
    mockEnv,
  };
});

vi.mock("~/lib/logging", () => ({ logError }));
vi.mock("@acme/observability", () => ({
  registerObservability,
  registerLoggerErrorReporter,
  flushObservability,
}));
vi.mock("~/env", () => ({
  env: mockEnv,
}));

const ORIGINAL_RUNTIME = process.env.NEXT_RUNTIME;
const ORIGINAL_POSTHOG_KEY = process.env.NEXT_PUBLIC_POSTHOG_KEY;

function callHook(err: unknown) {
  return onRequestError(
    err,
    {
      method: "GET",
      path: "/users/42?token=secret",
    } as Parameters<Instrumentation.onRequestError>[1],
    {
      routerKind: "App Router",
      routePath: "/users/[id]",
      routeType: "render",
    } as Parameters<Instrumentation.onRequestError>[2],
  );
}

describe("auth instrumentation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEnv.F3_CHANNEL = "prod";
    mockEnv.NODE_ENV = "production";
  });

  afterEach(() => {
    if (ORIGINAL_RUNTIME === undefined) delete process.env.NEXT_RUNTIME;
    else process.env.NEXT_RUNTIME = ORIGINAL_RUNTIME;
    if (ORIGINAL_POSTHOG_KEY === undefined)
      delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
    else process.env.NEXT_PUBLIC_POSTHOG_KEY = ORIGINAL_POSTHOG_KEY;
  });

  describe("register", () => {
    it("registers observability and the logger bridge on the Node runtime", async () => {
      process.env.NEXT_RUNTIME = "nodejs";
      process.env.NEXT_PUBLIC_POSTHOG_KEY = "phc_test";
      mockEnv.F3_CHANNEL = "staging";

      await register();

      expect(registerObservability).toHaveBeenCalledWith({
        serviceName: "auth",
        environment: "staging",
        posthog: { apiKey: "phc_test" },
      });
      expect(registerLoggerErrorReporter).toHaveBeenCalledTimes(1);
    });

    it.each([undefined, "", "production", "unknown-channel"])(
      "falls back to NODE_ENV when F3_CHANNEL is %j",
      async (channel) => {
        process.env.NEXT_RUNTIME = "nodejs";
        process.env.NEXT_PUBLIC_POSTHOG_KEY = "phc_test";
        mockEnv.F3_CHANNEL = channel;
        mockEnv.NODE_ENV = "production";

        await register();

        expect(registerObservability).toHaveBeenCalledWith({
          serviceName: "auth",
          environment: "production",
          posthog: { apiKey: "phc_test" },
        });
        expect(registerLoggerErrorReporter).toHaveBeenCalledTimes(1);
      },
    );

    it("registers nothing off the Node runtime", async () => {
      process.env.NEXT_RUNTIME = "edge";
      process.env.NEXT_PUBLIC_POSTHOG_KEY = "phc_test";

      await register();

      expect(registerObservability).not.toHaveBeenCalled();
      expect(registerLoggerErrorReporter).not.toHaveBeenCalled();
    });
  });

  describe("onRequestError", () => {
    it("logs the digest and the route template, never the resolved path, and flushes observability", async () => {
      process.env.NEXT_RUNTIME = "nodejs";
      const err = Object.assign(new Error("boom"), { digest: "d1" });
      await callHook(err);
      expect(logError).toHaveBeenCalledWith(
        "auth.request.unhandled_error",
        {
          digest: "d1",
          route: "/users/[id]",
          routerKind: "App Router",
          method: "GET",
        },
        err,
      );
      expect(flushObservability).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(logError.mock.calls)).not.toContain("secret");
    });

    it("logs errors without a digest", async () => {
      process.env.NEXT_RUNTIME = "nodejs";
      await callHook("not an error");
      expect(logError).toHaveBeenCalledWith(
        "auth.request.unhandled_error",
        expect.objectContaining({ digest: undefined }),
        "not an error",
      );
      expect(flushObservability).toHaveBeenCalledTimes(1);
    });

    it("waits for the observability flush before settling", async () => {
      process.env.NEXT_RUNTIME = "nodejs";
      let finishFlush!: () => void;
      flushObservability.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishFlush = resolve;
          }),
      );
      let settled = false;
      const hook = Promise.resolve(callHook(new Error("boom"))).then(() => {
        settled = true;
      });

      await vi.waitFor(() =>
        expect(flushObservability).toHaveBeenCalledTimes(1),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(settled).toBe(false);

      finishFlush();
      await hook;
      expect(settled).toBe(true);
    });

    it("does nothing outside the Node runtime", async () => {
      process.env.NEXT_RUNTIME = "edge";
      await callHook(new Error("boom"));
      expect(logError).not.toHaveBeenCalled();
      expect(flushObservability).not.toHaveBeenCalled();
    });
  });
});
