#!/usr/bin/env bash
# Tests for drift-plan.sh: a released stack is planned at the release its
# state records, with that tag as its release variable, and anything that
# stops the plan is an error.
# `tofu` and `git` are replaced by stubs that log each call to calls.log.
# The tofu stub prints $RELEASE as the `release` output for `output -json`,
# or fails it when $OUTPUT_FAIL is set; exits with $PLAN_CODE for `plan`;
# prints a plan whose checks pass for `show -json`; and fails `init` once
# $INIT_FAIL_AFTER inits have succeeded. The git stub fails `fetch`
# when $FETCH_FAIL is set, and `checkout` recreates the stack directory.
# drift-result.sh runs for real.
# Run directly: bash infra/scripts/drift-plan.test.sh
set -uo pipefail

if ! command -v jq >/dev/null 2>&1; then
  echo "FAIL: jq is required" >&2
  exit 1
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
failures=0

tmp_dir=""
trap 'if [[ -n "$tmp_dir" ]]; then rm -rf "$tmp_dir"; fi' EXIT
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/drift-plan-test.XXXXXX")" || exit 1
mkdir -p "$tmp_dir/bin"

cat >"$tmp_dir/bin/tofu" <<'STUB'
#!/usr/bin/env bash
here="$(dirname "$0")"
shift # -chdir=...
cmd="$1"
shift
echo "tofu ${cmd} $*" >>"${here}/calls.log"
case "${cmd}" in
  init)
    n=$(($(cat "${here}/inits" 2>/dev/null || echo 0) + 1))
    echo "${n}" >"${here}/inits"
    [[ -n "${INIT_FAIL_AFTER:-}" && "${n}" -gt "${INIT_FAIL_AFTER}" ]] && exit 1
    ;;
  output)
    [[ -n "${OUTPUT_FAIL:-}" ]] && exit 1
    if [[ -n "${RELEASE:-}" ]]; then jq -nc --arg r "${RELEASE}" '{release: {value: $r}}'; else echo '{}'; fi
    ;;
  plan) exit "${PLAN_CODE:-0}" ;;
  show) echo '{"checks":[{"address":{"name":"untracked_apis"},"status":"pass"}]}' ;;
esac
exit 0
STUB
cat >"$tmp_dir/bin/git" <<'STUB'
#!/usr/bin/env bash
echo "git $*" >>"$(dirname "$0")/calls.log"
case "$1" in
  fetch) [[ -n "${FETCH_FAIL:-}" ]] && exit 1 ;;
  checkout) mkdir -p apps/me/infra/staging infra/modules ;;
esac
exit 0
STUB
chmod +x "$tmp_dir/bin/tofu" "$tmp_dir/bin/git"

# Runs drift-plan.sh on apps/me/infra/staging from a scratch checkout, with
# $1 as released; sets $status, $result, $summary and $calls.
run() {
  rm -rf "$tmp_dir/repo" "$tmp_dir/bin/inits"
  mkdir -p "$tmp_dir/repo/apps/me/infra/staging" "$tmp_dir/repo/infra/modules"
  touch "$tmp_dir/repo/apps/me/infra/staging/added-after-release.tf"
  touch "$tmp_dir/repo/infra/modules/added-after-release.tf"
  : >"$tmp_dir/bin/calls.log"
  : >"$tmp_dir/summary"
  status=0
  result="$(cd "$tmp_dir/repo" && PATH="$tmp_dir/bin:$PATH" \
    bash "$script_dir/drift-plan.sh" apps/me/infra/staging "$1" "$tmp_dir/summary" 2>/dev/null)" || status=$?
  summary="$(cat "$tmp_dir/summary")"
  calls="$(cat "$tmp_dir/bin/calls.log")"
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

assert_contains() {
  if [[ "$3" != *"$2"* ]]; then
    echo "FAIL: $1 (missing: $2)"
    sed 's/^/    /' <<<"$3"
    failures=$((failures + 1))
  else
    echo "PASS: $1"
  fi
}

RELEASE=me@1.2.3 run true
assert_eq "a released stack with no changes is clean" "0 clean" "$status $result"
assert_contains "it fetches the recorded release tag" "git fetch --quiet --depth=1 origin refs/tags/me@1.2.3:refs/tags/me@1.2.3" "$calls"
assert_contains "it checks out the stack and the modules at that tag" "git checkout --quiet me@1.2.3 -- apps/me/infra/staging infra/modules" "$calls"
assert_contains "it plans with the recorded release" "-var release=me@1.2.3 -out=tfplan" "$calls"
assert_contains "the summary names the release planned" "Planned with the config of me@1.2.3" "$summary"
if [[ -e "$tmp_dir/repo/apps/me/infra/staging/added-after-release.tf" ]]; then
  echo "FAIL: a file added after the release is left in the stack"
  failures=$((failures + 1))
else
  echo "PASS: a file added after the release is removed before the plan"
fi
if [[ -e "$tmp_dir/repo/infra/modules/added-after-release.tf" ]]; then
  echo "FAIL: a module file added after the release is left in place"
  failures=$((failures + 1))
else
  echo "PASS: a module file added after the release is removed before the plan"
fi

RELEASE=me@1.2.3 PLAN_CODE=2 run true
assert_eq "changes at the release are drift" "1 drift" "$status $result"

run false
assert_eq "a stack no release applies is planned as checked out" "0 clean" "$status $result"
if [[ "$calls" == *"git "* || "$calls" == *"-var release"* ]]; then
  echo "FAIL: a stack no release applies is planned at a tag"
  failures=$((failures + 1))
else
  echo "PASS: a stack no release applies is planned as checked out, with no release variable"
fi

RELEASE="" run true
assert_eq "a state with no recorded release is an error" "1 error" "$status $result"
assert_contains "the summary says no release is recorded" "the state records no release" "$summary"

RELEASE='me@1.2.3; rm -rf /' run true
assert_eq "a recorded release that isn't a tag is an error" "1 error" "$status $result"
assert_contains "the summary says the release isn't a tag" "the state records a release that isn't a release tag" "$summary"

RELEASE=me@1.2.3 OUTPUT_FAIL=1 run true
assert_eq "a state that can't be read is an error" "1 error" "$status $result"
assert_contains "the summary says the state couldn't be read, not that no release is recorded" "the state couldn't be read" "$summary"

RELEASE=me@1.2.3 FETCH_FAIL=1 run true
assert_eq "a tag that can't be fetched is an error" "1 error" "$status $result"
assert_contains "the summary says the release couldn't be checked out" "the config of me@1.2.3 couldn't be checked out" "$summary"

RELEASE=me@1.2.3 INIT_FAIL_AFTER=1 run true
assert_eq "a failed init at the release is an error" "1 error" "$status $result"
assert_contains "the summary says init failed at the release" "tofu init failed at me@1.2.3" "$summary"

INIT_FAIL_AFTER=0 run false
assert_eq "a failed init is an error" "1 error" "$status $result"
if [[ "$calls" == *"tofu plan"* ]]; then
  echo "FAIL: a failed init still plans"
  failures=$((failures + 1))
else
  echo "PASS: a failed init doesn't plan"
fi

if [[ "$failures" -ne 0 ]]; then
  echo "${failures} test(s) failed"
  exit 1
fi
