import { vitestBaseConfig } from "@acme/vitest-config";
import react from "@vitejs/plugin-react";
import { defineConfig, mergeConfig } from "vitest/config";

export default mergeConfig(
  vitestBaseConfig,
  defineConfig({
    plugins: [react()],
    // jwt.ts imports ~/env; without this the tsconfig `~/*` path does not resolve.
    resolve: { tsconfigPaths: true },
    test: {
      globalSetup: ["./vitest.global-setup.ts"],
      // The provider tests share one database.
      fileParallelism: false,
      coverage: {
        thresholds: {
          autoUpdate: true,
          statements: 95.45,
          branches: 96.66,
          functions: 96.29,
          lines: 95.48,
        },
      },
    },
  }),
);
