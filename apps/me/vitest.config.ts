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
      setupFiles: ["./vitest.setup.ts"],
      coverage: {
        thresholds: {
          autoUpdate: true,
          statements: 94.61,
          branches: 87.78,
          functions: 91.53,
          lines: 95.31,
        },
      },
    },
  }),
);
