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
          statements: 91.42,
          branches: 89.94,
          functions: 92.78,
          lines: 91.81,
        },
      },
    },
  }),
);
