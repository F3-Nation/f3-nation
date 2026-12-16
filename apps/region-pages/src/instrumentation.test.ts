import type { Instrumentation } from "next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  logError,
  logFatal,
  registerObservability,
  registerLoggerErrorReporter,
  flushObservability,
} = vi.hoisted(() => ({
  logError: vi.fn(),
  logFatal: vi.fn(),
  registerObservability: vi.fn(),
  registerLoggerErrorReporter: vi.fn(),
  flushObservability: vi.fn(() => Promise.resolve()),
}));

vi.mock("./lib/logging", () => ({ logError, logFatal }));
vi.mock("@acme/observability", () => ({
  registerObservability,
  registerLoggerErrorReporter,
  flushObservability,
}));

function mockValidEnv() {
  vi.doMock("./env", () => ({
    env: { F3_CHANNEL: "staging", NEXT_PUBLIC_POSTHOG_KEY: "phc_test" },
  }));
}

async function callHook(err: unknown) {
  const { onRequestError } = await import("./instrumentation");
  return onRequestError(
    err,
    {
      path: "/some-region?token=secret",
      method: "GET",
      headers: {},
    },
    {
      routerKind: "App Router",
      routePath: "/[regionSlug]",
      routeType: "render",
    } as Parameters<Instrumentation.onRequestError>[2],
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.doUnmock("./env");
});

describe("register", () => {
  it("registers error reporting with the validated env on the Node.js runtime", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    mockValidEnv();

    const { register } = await import("./instrumentation");
    await register();

    expect(registerObservability).toHaveBeenCalledWith({
      serviceName: "region-pages",
      environment: "staging",
      posthog: { apiKey: "phc_test" },
    });
    expect(registerLoggerErrorReporter).toHaveBeenCalledTimes(1);
  });

  it("exits the process when the env schema rejects the config", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.doMock("./env", () => {
      throw new Error("Invalid environment variables");
    });
    const exit = vi
      .spyOn(process, "exit")
      .mockImplementation((() => undefined) as never);

    const { register } = await import("./instrumentation");
    await register();

    expect(logFatal).toHaveBeenCalledWith(
      "region_pages.startup.invalid_env",
      {},
      expect.any(Error),
    );
    expect(exit).toHaveBeenCalledWith(1);
    // Startup failures stay in Cloud Logging; nothing is configured from an
    // env that failed validation.
    expect(registerObservability).not.toHaveBeenCalled();
    expect(registerLoggerErrorReporter).not.toHaveBeenCalled();
  });

  it("does nothing outside the Node.js runtime", async () => {
    vi.stubEnv("NEXT_RUNTIME", "edge");
    mockValidEnv();
    const exit = vi.spyOn(process, "exit");

    const { register } = await import("./instrumentation");
    await register();

    expect(exit).not.toHaveBeenCalled();
    expect(registerObservability).not.toHaveBeenCalled();
    expect(registerLoggerErrorReporter).not.toHaveBeenCalled();
  });
});

describe("onRequestError", () => {
  it("logs the digest and the route template, never the resolved path, then flushes", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    const err = Object.assign(new Error("boom"), { digest: "d1" });

    await callHook(err);

    expect(logError).toHaveBeenCalledWith(
      "region_pages.request.unhandled_error",
      {
        digest: "d1",
        route: "/[regionSlug]",
        routerKind: "App Router",
        method: "GET",
      },
      err,
    );
    expect(flushObservability).toHaveBeenCalledTimes(1);
    expect(logError.mock.invocationCallOrder[0] ?? Infinity).toBeLessThan(
      flushObservability.mock.invocationCallOrder[0] ?? 0,
    );
    expect(JSON.stringify(logError.mock.calls)).not.toContain("secret");
  });

  it("logs errors without a digest", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");

    await callHook("not an error");

    expect(logError).toHaveBeenCalledWith(
      "region_pages.request.unhandled_error",
      expect.objectContaining({ digest: undefined }),
      "not an error",
    );
    expect(flushObservability).toHaveBeenCalledTimes(1);
  });

  it("waits for the flush before settling", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    let finishFlush!: () => void;
    flushObservability.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishFlush = resolve;
        }),
    );
    let settled = false;
    const hook = callHook(new Error("boom")).then(() => {
      settled = true;
    });

    await vi.waitFor(() => expect(flushObservability).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(settled).toBe(false);

    finishFlush();
    await hook;
    expect(settled).toBe(true);
  });

  it("does nothing outside the Node.js runtime", async () => {
    vi.stubEnv("NEXT_RUNTIME", "edge");

    await callHook(new Error("boom"));

    expect(logError).not.toHaveBeenCalled();
    expect(flushObservability).not.toHaveBeenCalled();
  });
});
