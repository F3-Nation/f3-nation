import { vitestBaseConfig } from "@acme/vitest-config";
import react from "@vitejs/plugin-react";
import { defineConfig, mergeConfig } from "vitest/config";

export default mergeConfig(
  vitestBaseConfig,
  defineConfig({
    plugins: [react()],
    resolve: { tsconfigPaths: true },
    test: {
      include: ["src/**/*.test.{ts,tsx}"],
      coverage: {
        exclude: [
          // Browser-only Leaflet map components — require full DOM + Leaflet
          // APIs that aren't available in the Node test environment, so they're
          // excluded from coverage rather than unit-tested.
          "**/org-map.tsx",
          "**/org-map-loader.tsx",
          // Pure TypeScript type declarations — no executable runtime code.
          "**/org/_lib/types.ts",
        ],
        thresholds: {
          autoUpdate: true,
          statements: 98.19,
          branches: 95.71,
          functions: 98.42,
          lines: 98.94,
        },
      },
    },
  }),
);
