import { vitestBaseConfig } from "@acme/vitest-config";
import react from "@vitejs/plugin-react";
import { defineConfig, mergeConfig } from "vitest/config";

export default mergeConfig(
  vitestBaseConfig,
  defineConfig({
    plugins: [react()],
    resolve: { tsconfigPaths: true },
    test: {
      environment: "jsdom",
      env: { SKIP_ENV_VALIDATION: "1" },
      include: ["src/**/*.test.{ts,tsx}", "__tests__/**/*.test.{ts,tsx}"],
      // Sequential execution is more reliable for coverage accuracy.
      fileParallelism: false,
      setupFiles: ["./vitest.setup.ts"],
      coverage: {
        thresholds: {
          autoUpdate: true,
          statements: 58.27,
          branches: 61.19,
          functions: 52.43,
          lines: 57.91,
        },
      },
    },
  }),
);
