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
          statements: 95.49,
          branches: 97.15,
          functions: 96.34,
          lines: 95.51,
        },
      },
    },
  }),
);
