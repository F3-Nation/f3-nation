import { vitestBaseConfig } from "@acme/vitest-config";
import { defineConfig, mergeConfig } from "vitest/config";

export default mergeConfig(
  vitestBaseConfig,
  defineConfig({
    resolve: { tsconfigPaths: true },
    test: {
      include: ["src/**/*.test.ts"],
      setupFiles: ["./src/__tests__/setup.ts"],
      globalSetup: ["./vitest.global-setup.ts"],
      fileParallelism: false,
      coverage: {
        thresholds: {
          autoUpdate: true,
          statements: 94.26,
          branches: 87.18,
          functions: 96.93,
          lines: 94.48,
        },
      },
    },
  }),
);
