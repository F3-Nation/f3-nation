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
          statements: 92.96,
          branches: 84.87,
          functions: 95.49,
          lines: 93.2,
        },
      },
    },
  }),
);
