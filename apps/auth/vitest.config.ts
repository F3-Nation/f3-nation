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
      coverage: {
        thresholds: {
          autoUpdate: true,
          statements: 91.55,
          branches: 89.94,
          functions: 92.85,
          lines: 91.96,
        },
      },
    },
  }),
);
