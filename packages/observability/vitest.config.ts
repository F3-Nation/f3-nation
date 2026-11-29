import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      reportsDirectory: "./coverage",
      include: ["src/**/*.{ts,tsx,js}"],
      thresholds: {
        autoUpdate: true,
        statements: 99.04,
        branches: 99.4,
        functions: 97.87,
        lines: 98.9,
      },
    },
  },
});
