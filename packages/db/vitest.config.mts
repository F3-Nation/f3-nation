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
          statements: 66.89,
          branches: 72.25,
          functions: 73.07,
          lines: 66.22,
        },
      },
    },
  }),
);
