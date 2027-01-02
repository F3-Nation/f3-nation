/** @type {import('@commitlint/types').UserConfig} */
export default {
  extends: ["@commitlint/config-conventional"],
  rules: {
    "scope-enum": [
      2,
      "always",
      [
        // apps
        "admin",
        "homepage",
        "identity",
        "map",
        "me",
        "region-pages",
        "slackbot",
        "analytics",

        // apps & packages (exist in both apps/ and packages/)
        "api",

        // packages
        "auth",
        "db",
        "db-python",
        "env",
        "health",
        "logger",
        "mail",
        "observability",
        "security-headers",
        "shared",
        "sso",
        "storage",
        "ui",
        "validators",

        // tooling
        "eslint",
        "playwright",
        "prettier",
        "tsconfig",
        "scripts",
        "github",
        "infra",
        "tailwind",
        "vitest",

        // cross-cutting
        "deps",
        "ci",
        "repo",
        "release",

        // release-please uses the target branch as the scope (e.g. "chore(main): release me 1.2.0")
        "main",
      ],
    ],
    "scope-empty": [2, "never"],
  },
  prompt: {
    settings: {
      enableMultipleScopes: true,
      scopeEnumSeparator: ",",
    },
  },
};
