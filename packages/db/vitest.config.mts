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
          statements: 67.54,
          branches: 72.77,
          functions: 73.18,
          lines: 66.76,
        },
      },
    },
  }),
);
