import { KnipConfig } from "knip";

// @acme/eslint-config/tailwind resolves tailwindcss from each workspace at
// lint time; no import exists for knip to trace.
const tailwindLintDeps = ["tailwindcss"];

const config: KnipConfig = {
  treatConfigHintsAsErrors: true,
  ignore: [
    "apps/**/src/lib/logging.ts",
    "apps/auth/src/lib/auth.ts",
    "packages/**/src/logger.ts",
    "packages/db/src/**",
    "packages/shared/src/app/constants.ts",
    ".github/scripts/code-scanning-issue.cjs",
    ".github/scripts/ready-for-human-review-label.cjs",
    ".github/scripts/pr-author-nudge.cjs",
  ],
  ignoreBinaries: [
    "uv",
    // Postgres CLIs the obfuscator's verify harness shells out to.
    "initdb",
    "pg_ctl",
    "pg_isready",
    "createdb",
    // The staging refresh restarts the staging slackbot with gcloud when it
    // runs outside Cloud Run (best effort; never a dependency).
    "gcloud",
  ],
  workspaces: {
    "packages/logger": {
      // index.test.ts and redact.test.ts execute these fixtures in a separate
      // Node process so real pino output can be checked without Vitest's
      // logger mocks.
      entry: [
        "src/__tests__/fixtures/audit-log-output.ts",
        "src/__tests__/fixtures/db-error-log-output.ts",
      ],
    },
    ".": {
      // ci.yml's test-suites job boots the esbuild bundle from a
      // runner-temp directory copied there at CI time (outside the checkout,
      // deliberately — see build.mjs), so `./instrument.js` never exists as a
      // real repo file for knip's GitHub Actions plugin to resolve.
      // plan.mjs is the check script a sandbox run writes beside
      // sandbox-checks.mjs.
      ignoreUnresolved: ["./instrument.js", "./plan.mjs"],
      // knip parses neither scripts/lint.sh, which runs the check-* scripts,
      // nor .claude/settings.json, whose SessionStart hook runs
      // sync-agent-skills.mjs.
      entry: [
        ".claude/scripts/sync-agent-skills.mjs",
        ".agents/skills/pr-local-test/scripts/sandbox-checks.mjs",
        "scripts/check-eslint-suppressions.mjs",
        "scripts/check-review-links.mjs",
        "scripts/check-skill-frontmatter.mjs",
        "scripts/check-repo-rules.mjs",
        "scripts/check-dockerfile-global-installs.mjs",
        "scripts/check-security-headers-coverage.mjs",
      ],
    },
    "apps/api": {
      // The characterization suite runs under its own vitest config,
      // which the vitest plugin does not discover from the default name.
      vitest: ["vitest.config.ts", "vitest.characterization.config.ts"],
      // src/server.ts needs no entry here — knip's package.json plugin
      // already discovers it via the dev/start scripts. scripts/smoke.mjs is
      // run only by the Dockerfile's smoke stage, which knip does not parse.
      entry: ["scripts/smoke.mjs"],
    },
    "apps/auth": {
      ignoreDependencies: tailwindLintDeps,
    },
    "apps/admin": {
      // vi.mock("@f3nation/sso-old") in auth-login tests intercepts handleLoginRoute's
      // internal call; no static import exists for knip to trace.
      ignoreDependencies: ["@f3nation/sso-old", ...tailwindLintDeps],
      // Nothing imports typed-routes.ts; tsc loads it through the tsconfig
      // `include` to pull in the generated typedRoutes declarations.
      entry: ["typed-routes.ts"],
    },
    "apps/homepage": { ignoreDependencies: tailwindLintDeps },
    "apps/map": { ignoreDependencies: tailwindLintDeps },
    "apps/me": {
      // vi.mock("@f3nation/sso-old") in auth-login tests intercepts handleLoginRoute's
      // internal call; no static import exists for knip to trace.
      ignoreDependencies: ["@f3nation/sso-old", ...tailwindLintDeps],
    },
    "packages/ui": {
      // Its Tailwind lint entry point is @acme/tailwind-config/web.css.
      ignoreDependencies: [...tailwindLintDeps, "@acme/tailwind-config"],
    },
    "apps/slackbot": {
      // Graph-only edge mirroring apps/slackbot/pyproject.toml so Turbo can see
      // the Python workspace; no TypeScript imports it.
      ignoreDependencies: ["f3-data-models"],
    },
  },
};

export default config;
