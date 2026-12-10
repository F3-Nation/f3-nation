#!/usr/bin/env bash
# Regression tests for scripts/check-vitest-thresholds.mjs: each case builds a
# throwaway workspace tree and asserts the checker's exit status and message,
# both when it discovers configs itself and when lefthook passes file paths.
# Run directly: bash scripts/check-vitest-thresholds.test.sh
set -uo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
checker="${script_dir}/check-vitest-thresholds.mjs"
failures=0

tmp_dir=""
trap 'if [[ -n "$tmp_dir" ]]; then rm -rf "$tmp_dir"; fi' EXIT
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/check-vitest-thresholds-test.XXXXXX")" || exit 1

config_path="packages/demo/vitest.config.ts"
mts_path="packages/demo/vitest.config.mts"
remedy="restore any number removed from an existing config (see \`git log -p -- ${config_path}\`); for a new workspace, set each to 0, make sure the block has \`autoUpdate: true\`, run this workspace's \`pnpm test\` once to raise them to the measured coverage, and commit the result. A metric that never had a number, on any workspace, starts at 0 the same way; do not lower a number that is still there"
coverage_test='{ "scripts": { "test": "vitest --run --coverage" } }'

# Wraps a thresholds body in the config shape every workspace uses.
config() {
  printf 'export default mergeConfig(vitestBaseConfig, defineConfig({\n  test: {\n    coverage: {\n      thresholds: {\n%s\n      },\n    },\n  },\n}));\n' "$1"
}

full=$'        autoUpdate: true,\n        statements: 12.5,\n        branches: 0,\n        functions: 40,\n        lines: 12.5,'

# Writes packages/demo with the given vitest config and package.json.
make_fixture() {
  local dir="$1" vitest_config="$2" manifest="$3"
  mkdir -p "$dir/packages/demo" || exit 1
  # Set config_file to write the config under another name (e.g. .mts).
  printf '%s\n' "$vitest_config" >"$dir/${config_file:-$config_path}" || exit 1
  printf '%s\n' "$manifest" >"$dir/packages/demo/package.json" || exit 1
}

# mode is "discover" (no args) or a path relative to the fixture to pass as the
# only argument. Optional 6th argument: text the output must contain; 7th:
# text it must not.
expect() {
  local description="$1" expected_status="$2" mode="$3" vitest_config="$4" manifest="$5"
  local pattern="${6:-}" absent="${7:-}"
  local dir output status
  dir="$(mktemp -d "$tmp_dir/case.XXXXXX")" || exit 1
  make_fixture "$dir" "$vitest_config" "$manifest"
  if [[ "$mode" == "discover" ]]; then
    output="$(cd "$dir" && node "$checker" 2>&1)"
  else
    output="$(cd "$dir" && node "$checker" "$mode" 2>&1)"
  fi
  status=$?
  if [[ "$status" -ne "$expected_status" ]]; then
    echo "FAIL: $description (exit $status, expected $expected_status)"
    echo "$output"
    failures=$((failures + 1))
  elif [[ -n "$pattern" && "$output" != *"$pattern"* ]]; then
    echo "FAIL: $description (output lacks \"$pattern\")"
    echo "$output"
    failures=$((failures + 1))
  elif [[ -n "$absent" && "$output" == *"$absent"* ]]; then
    echo "FAIL: $description (output contains \"$absent\")"
    echo "$output"
    failures=$((failures + 1))
  else
    echo "ok: $description"
  fi
}

all_four="no number for statements, branches, functions, lines"
empty="$(config '        autoUpdate: true,')"

expect "all four numbers with autoUpdate pass" 0 discover "$(config "$full")" "$coverage_test"
expect "all four numbers pass when the config is staged" 0 "$config_path" "$(config "$full")" "$coverage_test"
expect "autoUpdate-only block fails" 1 discover "$empty" "$coverage_test" "$all_four"
expect "autoUpdate-only block names the file" 1 discover "$empty" "$coverage_test" "$config_path"
expect "autoUpdate-only block prints the fix" 1 discover "$empty" "$coverage_test" "$remedy"
expect "autoUpdate-only block fails when the config is staged" 1 "$config_path" "$empty" "$coverage_test" "$all_four"
expect "autoUpdate-only block fails when package.json is staged" 1 packages/demo/package.json "$empty" "$coverage_test" "$all_four"
expect "an unrelated staged path checks nothing" 0 README.md "$empty" "$coverage_test" "" "$config_path"
config_file="$mts_path"
expect "a valid .mts config passes" 0 discover "$(config "$full")" "$coverage_test"
expect "an autoUpdate-only .mts config fails" 1 discover "$empty" "$coverage_test" "$mts_path"
expect "an autoUpdate-only .mts config fails when staged" 1 "$mts_path" "$empty" "$coverage_test" "$all_four"
expect "an autoUpdate-only .mts config fails when package.json is staged" 1 packages/demo/package.json "$empty" "$coverage_test" "$all_four"
unset config_file
expect "one missing number is named alone" 1 discover \
  "$(config $'        autoUpdate: true,\n        statements: 1,\n        functions: 1,\n        lines: 1,')" \
  "$coverage_test" "no number for branches:"
expect "two missing numbers are both named" 1 "$config_path" \
  "$(config $'        autoUpdate: true,\n        statements: 1,\n        lines: 1,')" \
  "$coverage_test" "no number for branches, functions:"
expect "a commented-out number still counts as missing" 1 discover \
  "$(config $'        autoUpdate: true,\n        statements: 1,\n        branches: 1,\n        functions: 1,\n        // lines: 1,')" \
  "$coverage_test" "no number for lines:"
expect "a non-numeric value counts as missing" 1 discover \
  "$(config $'        autoUpdate: true,\n        statements: 1,\n        branches: 1,\n        functions: 1,\n        lines: undefined,')" \
  "$coverage_test" "no number for lines:"
expect "a block with no numbers and no autoUpdate names both problems" 1 discover \
  "$(config '        lines: undefined,')" "$coverage_test" "lacks \`autoUpdate: true\`"
expect "a block with no numbers and no autoUpdate names the missing numbers" 1 discover \
  "$(config '        lines: undefined,')" "$coverage_test" "$all_four"
expect "missing autoUpdate fails without the numbers fix" 1 discover \
  "$(config $'        statements: 1,\n        branches: 1,\n        functions: 1,\n        lines: 1,')" \
  "$coverage_test" "lacks \`autoUpdate: true\`" "$remedy"
expect "no thresholds block fails" 1 discover \
  $'export default defineConfig({ test: { coverage: {} } });' \
  "$coverage_test" "has no \`test.coverage.thresholds\` block"
expect "a test script without --coverage fails" 1 discover "$(config "$full")" \
  '{ "scripts": { "test": "vitest --run" } }' "doesn't pass \`--coverage\`" "$remedy"
expect "a test script with --coverage=false fails" 1 discover "$(config "$full")" \
  '{ "scripts": { "test": "vitest --run --coverage=false" } }' "doesn't pass \`--coverage\`"
expect "a test script with --coverage.enabled=false fails" 1 discover "$(config "$full")" \
  '{ "scripts": { "test": "vitest --run --coverage.enabled=false" } }' "doesn't pass \`--coverage\`"

if [[ "$failures" -ne 0 ]]; then
  echo "$failures check-vitest-thresholds test(s) failed"
  exit 1
fi
echo "check-vitest-thresholds tests passed"
