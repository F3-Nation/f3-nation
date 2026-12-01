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
          statements: 63.43,
          branches: 68.61,
          functions: 71.02,
          lines: 62.51,
        },
      },
    },
  }),
);
