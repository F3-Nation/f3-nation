import { vitestBaseConfig } from "@acme/vitest-config";
import { defineConfig, mergeConfig } from "vitest/config";

export default mergeConfig(
  vitestBaseConfig,
  defineConfig({
    test: {
      include: ["src/**/*.test.ts"],
      coverage: {
        thresholds: {
          autoUpdate: true,
          statements: 98.68,
          branches: 89.55,
          functions: 100,
          lines: 100,
        },
      },
    },
  }),
);
