import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/__tests__/fixtures/**"],
      thresholds: {
        autoUpdate: true,
        statements: 84.09,
        branches: 70.37,
        functions: 53.84,
        lines: 83.72,
      },
    },
  },
});
