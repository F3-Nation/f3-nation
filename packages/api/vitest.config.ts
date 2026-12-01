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
          statements: 91.89,
          branches: 83.67,
          functions: 94.65,
          lines: 92.21,
        },
      },
    },
  }),
);
