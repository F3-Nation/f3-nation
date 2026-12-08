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
        exclude: [
          // Declarative Next.js shells and config with no logic to test; at 0%
          // they only add noise to the percentage.
          "src/app/layout.tsx",
          "src/app/error.tsx",
          "src/app/not-found.tsx",
          "src/app/robots.ts",
          "src/env.ts",
          "src/lib/logging.ts",
          "src/components/svgs/**",
        ],
        thresholds: {
          autoUpdate: true,
          statements: 76.83,
          branches: 67.96,
          functions: 73.54,
          lines: 76.21,
        },
      },
    },
  }),
);
