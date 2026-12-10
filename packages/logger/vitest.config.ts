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
          statements: 96.62,
          branches: 93.43,
          functions: 85.71,
          lines: 96.2,
        },
      },
    },
  }),
);
