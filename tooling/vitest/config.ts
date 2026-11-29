import { defineConfig } from "vitest/config";

/**
 * Settings every workspace's Vitest config shares. A workspace extends it as
 * `mergeConfig(vitestBaseConfig, defineConfig({ ... }))` and writes its own
 * `coverage.thresholds` inside that `defineConfig` call. `autoUpdate` rewrites
 * the config file in place, and Vitest can only find thresholds written
 * literally in a `defineConfig` object (bare, or as a `mergeConfig`
 * argument); thresholds passed through a helper function make every
 * full-suite coverage run fail.
 *
 * `mergeConfig` concatenates arrays, so a workspace's `coverage.include` adds
 * to the shared glob rather than replacing it.
 */
export const vitestBaseConfig = defineConfig({
  test: {
    globals: true,
    // Vitest sets NODE_ENV only when it is unset; pinning it keeps a shell
    // that exports another value from switching code paths under test.
    env: { NODE_ENV: "test" },
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      // Without an include, the v8 provider measures only the files a test
      // imports, so an untested file drops out of the denominator. The
      // whole-`src` glob keeps it counted as uncovered.
      include: ["src/**/*.{ts,tsx}"],
    },
  },
});
