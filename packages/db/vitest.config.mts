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
          statements: 64.18,
          branches: 70,
          functions: 70.96,
          lines: 63.44,
        },
      },
    },
  }),
);
