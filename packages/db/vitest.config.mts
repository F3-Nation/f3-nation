import { defineConfig, mergeConfig } from "vitest/config";

import { vitestBaseConfig } from "@acme/vitest-config";

export default mergeConfig(
  vitestBaseConfig,
  defineConfig({
    test: {
      include: ["src/**/*.test.ts"],
      coverage: {
        thresholds: {
          autoUpdate: true,
          statements: 70.67,
          branches: 75.52,
          functions: 74.52,
          lines: 70.01,
        },
      },
    },
  }),
);
