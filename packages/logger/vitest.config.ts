import { vitestBaseConfig } from "@acme/vitest-config";
import { defineConfig, mergeConfig } from "vitest/config";

export default mergeConfig(
  vitestBaseConfig,
  defineConfig({
    test: {
      include: ["src/**/*.test.ts"],
      coverage: {
        exclude: ["src/__tests__/fixtures/**"],
        thresholds: {
          autoUpdate: true,
          statements: 91.66,
          branches: 82.6,
          functions: 71.42,
          lines: 91.95,
        },
      },
    },
  }),
);
