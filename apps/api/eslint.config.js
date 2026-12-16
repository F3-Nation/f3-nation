import baseConfig from "@acme/eslint-config/base";
import drizzleConfig from "@acme/eslint-config/drizzle";
import vitestConfig from "@acme/vitest-config/eslint";

const dynamicDbImportMessage =
  'Keep this a dynamic `await import("@acme/db/testing")` inside resetTestDatabase(): a static import resolves before NODE_ENV is set. See the load-bearing ordering comment in characterization/global-setup.ts.';

export default [
  ...baseConfig,
  ...drizzleConfig,
  ...vitestConfig,
  {
    // See the load-bearing ordering comment in
    // characterization/global-setup.ts: a static import here is hoisted above
    // the NODE_ENV assignment and resolves getDbUrl() against DATABASE_URL
    // instead of TEST_DATABASE_URL.
    files: ["characterization/global-setup.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "@acme/db", message: dynamicDbImportMessage },
            { name: "@acme/db/testing", message: dynamicDbImportMessage },
          ],
        },
      ],
    },
  },
];
