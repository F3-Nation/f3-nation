#!/usr/bin/env bash
# Tests for check.sh: which directories it validates and tests, and that it
# fails when there are none or when a tofu call fails.
# `tofu` is replaced by a stub that logs "<directory> <command>" and fails
# for the command in $TOFU_FAIL.
# Run directly: bash infra/scripts/check.test.sh
set -uo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
failures=0

tmp_dir=""
trap 'if [[ -n "$tmp_dir" ]]; then rm -rf "$tmp_dir"; fi' EXIT
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/check-test.XXXXXX")" || exit 1
mkdir -p "$tmp_dir/bin"

cat >"$tmp_dir/bin/tofu" <<'STUB'
#!/usr/bin/env bash
dir="${1#-chdir=}"
echo "${dir##*/infra/} $2" >>"$(dirname "$0")/calls.log"
[[ "$2" == "${TOFU_FAIL:-none}" ]] && exit 1
exit 0
STUB
chmod +x "$tmp_dir/bin/tofu"

# Runs check.sh on $1; sets $status and $calls (the logged tofu calls).
run() {
  : >"$tmp_dir/bin/calls.log"
  status=0
  PATH="$tmp_dir/bin:$PATH" bash "$script_dir/check.sh" "$1" >/dev/null 2>&1 || status=$?
  calls="$(tr '\n' ';' <"$tmp_dir/bin/calls.log")"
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

infra="$tmp_dir/infra"
mkdir -p "$infra/root" "$infra/modules/m/tests" "$infra/root/.terraform/modules/x" "$infra/docs"
touch "$infra/root/main.tf" "$infra/root/versions.tf" "$infra/modules/m/main.tf" \
  "$infra/root/.terraform/modules/x/main.tf" "$infra/docs/README.md"

run "$infra"
assert_eq "validates every directory with a .tf file once, and tests only those with tests/" \
  "0 modules/m init;modules/m validate;modules/m test;root init;root validate;" "$status $calls"

TOFU_FAIL=validate run "$infra"
assert_eq "stops at the first failed tofu call" "1 modules/m init;modules/m validate;" "$status $calls"

mkdir -p "$tmp_dir/empty"
run "$tmp_dir/empty"
assert_eq "fails when there is nothing to check" "1 " "$status $calls"

if [[ "$failures" -ne 0 ]]; then
  echo "${failures} test(s) failed"
  exit 1
fi
