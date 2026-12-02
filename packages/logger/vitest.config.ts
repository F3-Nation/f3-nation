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
          statements: 94.02,
          branches: 86.86,
          functions: 77.77,
          lines: 94.11,
        },
      },
    },
  }),
);
