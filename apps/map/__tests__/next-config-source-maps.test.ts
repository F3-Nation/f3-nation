// @vitest-environment node
// Loads this app's real Next config and checks it exports the result of the
// shared PostHog source map wrapper under this app's release name. The
// wrapper's own env handling is covered in @acme/observability.
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const { mockWithPostHogSourceMaps, wrappedConfig } = vi.hoisted(() => ({
  mockWithPostHogSourceMaps: vi.fn(),
  wrappedConfig: { wrapped: true },
}));

vi.mock("@acme/observability/next-config", () => ({
  withPostHogSourceMaps: mockWithPostHogSourceMaps,
}));

beforeAll(() => {
  // The config validates env at import time.
  vi.stubEnv("SKIP_ENV_VALIDATION", "1");
  mockWithPostHogSourceMaps.mockReturnValue(wrappedConfig);
});
afterAll(() => {
  vi.unstubAllEnvs();
});

it("exports the config wrapped for source map upload as the f3-map release", async () => {
  const path = fileURLToPath(new URL("../next.config.js", import.meta.url));
  const config = ((await import(path)) as { default: unknown }).default;

  expect(config).toBe(wrappedConfig);
  expect(mockWithPostHogSourceMaps).toHaveBeenCalledTimes(1);
  expect(mockWithPostHogSourceMaps).toHaveBeenCalledWith(
    expect.objectContaining({ output: "standalone" }),
    { releaseName: "f3-map" },
  );
});
