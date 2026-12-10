#!/usr/bin/env bash
# Tests for plan-summary.sh: which changes it lists and how it labels them,
# and that a failed `tofu show` fails it instead of printing an empty list.
# `tofu` is replaced by a stub whose `show -json` prints $PLAN_JSON, or fails
# when it is empty.
# Run directly: bash infra/scripts/plan-summary.test.sh
set -uo pipefail

if ! command -v jq >/dev/null 2>&1; then
  echo "FAIL: jq is required" >&2
  exit 1
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
failures=0

tmp_dir=""
trap 'if [[ -n "$tmp_dir" ]]; then rm -rf "$tmp_dir"; fi' EXIT
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/plan-summary-test.XXXXXX")" || exit 1

cat >"$tmp_dir/tofu" <<'STUB'
#!/usr/bin/env bash
if [[ "$*" == *"show -json"* && -n "${PLAN_JSON:-}" ]]; then
  echo "${PLAN_JSON}"
  exit 0
fi
exit 1
STUB
chmod +x "$tmp_dir/tofu"

# Runs plan-summary.sh; sets $status and $out.
run() {
  status=0
  out="$(PATH="$tmp_dir:$PATH" PLAN_JSON="$1" bash "$script_dir/plan-summary.sh" infra/bootstrap tfplan 2>/dev/null)" || status=$?
}

assert_eq() {
  if [[ "$2" != "$3" ]]; then
    echo "FAIL: $1"
    echo "  expected: $2"
    echo "  actual:   $3"
    failures=$((failures + 1))
  else
    echo "PASS: $1"
  fi
}

run '{
  "resource_changes": [
    {"address": "a.unchanged", "change": {"actions": ["no-op"]}},
    {"address": "a.imported", "change": {"actions": ["no-op"], "importing": {"id": "x"}}},
    {"address": "a.imported_and_updated", "change": {"actions": ["update"], "importing": {"id": "x"}}},
    {"address": "a.replaced", "change": {"actions": ["delete", "create"]}}
  ],
  "output_changes": {"a": {"actions": ["update"]}, "b": {"actions": ["no-op"]}}
}'
assert_eq "lists each change with its actions, and nothing unchanged" "0 import a.imported
import,update a.imported_and_updated
delete,create a.replaced
update output.a" "$status $out"

run '{}'
assert_eq "a plan with no changes prints nothing" "0 " "$status $out"

run ""
assert_eq "a failed tofu show fails" "1 " "$status $out"

if [[ "$failures" -ne 0 ]]; then
  echo "${failures} test(s) failed"
  exit 1
fi
