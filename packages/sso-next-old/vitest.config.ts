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
          statements: 89.01,
          branches: 89.47,
          functions: 61.53,
          lines: 92.85,
        },
      },
    },
  }),
);
