import { vitestBaseConfig } from "@acme/vitest-config";
import { defineConfig, mergeConfig } from "vitest/config";

export default mergeConfig(
  vitestBaseConfig,
  defineConfig({
    test: {
      include: ["src/**/*.test.ts"],
      coverage: {
        // next-config.js is plain JS because next.config.js loads it in Node.
        include: ["src/**/*.js"],
        thresholds: {
          autoUpdate: true,
          statements: 99.04,
          branches: 99.4,
          functions: 97.87,
          lines: 98.9,
        },
      },
    },
  }),
);
