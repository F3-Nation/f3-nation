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
          statements: 82.92,
          branches: 70.37,
          functions: 50,
          lines: 82.5,
        },
      },
    },
  }),
);
