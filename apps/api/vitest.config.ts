import { vitestBaseConfig } from "@acme/vitest-config";
import { configDefaults, defineConfig, mergeConfig } from "vitest/config";

export default mergeConfig(
  vitestBaseConfig,
  defineConfig({
    resolve: { tsconfigPaths: true },
    test: {
      // Runs under vitest.characterization.config.ts.
      exclude: [...configDefaults.exclude, "characterization/**"],
      coverage: {
        // Process bootstrap is checked by the image smoke stage and focused
        // shutdown tests separately from application coverage.
        exclude: ["src/server.ts", "src/instrument.ts"],
        thresholds: {
          autoUpdate: true,
          statements: 100,
          branches: 100,
          functions: 100,
          lines: 100,
        },
      },
    },
  }),
);
