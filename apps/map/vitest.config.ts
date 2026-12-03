import { vitestBaseConfig } from "@acme/vitest-config";
import react from "@vitejs/plugin-react";
import { configDefaults, defineConfig, mergeConfig } from "vitest/config";

export default mergeConfig(
  vitestBaseConfig,
  defineConfig({
    plugins: [react()],
    resolve: { tsconfigPaths: true },
    test: {
      environment: "jsdom",
      setupFiles: ["__tests__/setup.tsx"],
      coverage: {
        thresholds: {
          autoUpdate: true,
          statements: 48.77,
          branches: 45.12,
          functions: 42.73,
          lines: 48.67,
        },
      },
      // Playwright end-to-end specs; Vitest can't run them.
      exclude: [...configDefaults.exclude, "**/tests/**/*.spec.ts"],
      server: {
        deps: {
          // Transform next-auth's extensionless Next imports for real cookie tests.
          inline: [
            "vitest-canvas-mock",
            "jest-canvas-mock",
            "next-auth",
            "@auth/core",
          ],
        },
      },
      alias: {
        // Mock server-only modules in test environment
        "server-only": new URL(
          "./__tests__/mocks/server-only.ts",
          import.meta.url,
        ).pathname,
        // Mock oRPC server client to avoid database initialization
        "~/orpc/client.server": new URL(
          "./__tests__/mocks/orpc-client-server.ts",
          import.meta.url,
        ).pathname,
      },
    },
  }),
);
