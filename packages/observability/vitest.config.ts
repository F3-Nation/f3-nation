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
          statements: 98.98,
          branches: 99.32,
          functions: 97.82,
          lines: 98.82,
        },
      },
    },
  }),
);
