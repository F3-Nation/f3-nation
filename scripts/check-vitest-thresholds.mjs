#!/usr/bin/env node
// Fails when a workspace's vitest.config.ts would not enforce a ratcheting
// coverage floor: no `thresholds` block, a block missing any of the four
// numbers, a block without `autoUpdate: true`, or a sibling package.json whose
// `test` script doesn't pass `--coverage`. See docs/testing.md § Thresholds.
// Pass file paths as args to check only those (used by the lefthook job); a
// workspace package.json checks the vitest config next to it.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import process from "node:process";

const WORKSPACE_ROOTS = ["apps", "packages", "tooling"];
const CONFIG_NAMES = ["vitest.config.ts", "vitest.config.mts"];
const METRICS = ["statements", "branches", "functions", "lines"];
const THRESHOLDS_OPEN = /thresholds\s*:\s*\{/;
const HAS_AUTO_UPDATE = /autoUpdate\s*:\s*true/;
// `--coverage` as its own flag; rejects `--coverage=false` and
// `--coverage.enabled=false`.
const COVERAGE_FLAG = /(^|\s)--coverage(?=\s|$)/;
// String literals are matched first and kept, so `//` inside a URL survives.
const STRINGS_OR_COMMENTS =
  /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;

// Drops comments so settings that are only commented out don't count.
function stripComments(source) {
  return source.replace(STRINGS_OR_COMMENTS, (_, string) => string ?? "");
}

function discoverConfigs() {
  return WORKSPACE_ROOTS.flatMap((root) => {
    if (!existsSync(root)) return [];
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) =>
        CONFIG_NAMES.map((name) => join(root, entry.name, name)),
      )
      .filter((path) => existsSync(path));
  });
}

function configsFromArgs(paths) {
  const configs = paths.flatMap((path) => {
    if (CONFIG_NAMES.includes(basename(path))) return [path];
    if (basename(path) === "package.json") {
      return CONFIG_NAMES.map((name) => join(dirname(path), name));
    }
    return [];
  });
  return [...new Set(configs)].filter((path) => existsSync(path));
}

// Returns the text between the braces of `thresholds: { … }`, or null.
function thresholdsBlock(source) {
  const match = THRESHOLDS_OPEN.exec(source);
  if (!match) return null;
  const start = match.index + match[0].length;
  let depth = 1;
  for (let i = start; i < source.length; i++) {
    if (source[i] === "{") depth++;
    if (source[i] === "}" && --depth === 0) return source.slice(start, i);
  }
  return source.slice(start);
}

function testScript(configPath) {
  const manifest = join(dirname(configPath), "package.json");
  if (!existsSync(manifest)) return undefined;
  return JSON.parse(readFileSync(manifest, "utf8")).scripts?.test;
}

function problems(path) {
  const found = [];
  const block = thresholdsBlock(stripComments(readFileSync(path, "utf8")));
  if (block === null) {
    found.push("has no `test.coverage.thresholds` block");
  } else {
    const missing = METRICS.filter(
      (metric) => !new RegExp(`\\b${metric}\\s*:\\s*\\d`).test(block),
    );
    if (missing.length) {
      // Vitest skips an omitted metric when enforcing thresholds. Auto-update
      // compares a missing number to 100, so it never writes one. An empty
      // block therefore sets no floor at all.
      found.push(
        `thresholds block has no number for ${missing.join(", ")}: restore ` +
          `any number removed from an existing config (see \`git log -p -- ${path}\`); ` +
          "for a new workspace, set each to 0, make sure the block has " +
          "`autoUpdate: true`, run this workspace's " +
          "`pnpm test` once to raise them to the measured coverage, and " +
          "commit the result. A metric that never had a number, on any " +
          "workspace, starts at 0 the same way; do not lower a number that " +
          "is still there",
      );
    }
    if (!HAS_AUTO_UPDATE.test(block)) {
      found.push("thresholds block lacks `autoUpdate: true`");
    }
  }
  const test = testScript(path);
  if (!test || !COVERAGE_FLAG.test(test)) {
    found.push("sibling package.json `test` script doesn't pass `--coverage`");
  }
  return found;
}

const args = process.argv.slice(2);
const configs = args.length ? configsFromArgs(args) : discoverConfigs();

const offenders = configs
  .map((path) => ({ path, found: problems(path) }))
  .filter(({ found }) => found.length);

if (offenders.length) {
  console.error(
    [
      "",
      "Coverage thresholds must be enforced and ratchet automatically.",
      "",
      "These configs break the rule:",
      ...offenders.flatMap(({ path, found }) => [
        `  - ${path}`,
        ...found.map((problem) => `      ${problem}`),
      ]),
      "",
      "Each workspace's vitest config states all four thresholds (statements,",
      "branches, functions, lines) with `autoUpdate: true`, and its `test`",
      'script runs coverage ("test": "vitest --run --coverage"). Vitest',
      "rewriting the numbers after a test run is expected — commit that change,",
      "don't disable the flag. Lowering or freezing thresholds to make a suite",
      "pass is not an acceptable fix. See docs/testing.md § Thresholds.",
      "",
    ].join("\n"),
  );
  process.exit(1);
}
