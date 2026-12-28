#!/usr/bin/env bash
# Tests for drift-result.sh: the result for each plan outcome, and that the
# run summary never carries the names a failed check reports.
# `tofu` is replaced by a stub whose `show -json` prints the plan JSON in
# $PLAN_JSON, or fails when it is empty.
# Run directly: bash infra/scripts/drift-result.test.sh
set -uo pipefail

if ! command -v jq >/dev/null 2>&1; then
  echo "FAIL: jq is required" >&2
  exit 1
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
failures=0

tmp_dir=""
trap 'if [[ -n "$tmp_dir" ]]; then rm -rf "$tmp_dir"; fi' EXIT
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/drift-result-test.XXXXXX")" || exit 1

cat >"$tmp_dir/tofu" <<'STUB'
#!/usr/bin/env bash
if [[ "$*" == *"show -json"* && -n "${PLAN_JSON:-}" ]]; then
  echo "${PLAN_JSON}"
  exit 0
fi
exit 1
STUB
chmod +x "$tmp_dir/tofu"

check() {
  local status="$1"
  printf '{"address":{"kind":"check","module":"module.project","name":"%s"},"status":"%s","instances":[{"problems":[{"message":"secret-name@example.iam"}]}]}' "$2" "$status"
}
changes='"resource_changes":[{"address":"google_storage_bucket.state","change":{"actions":["update"]}}]'

# Runs drift-result.sh, with $3 as the plan's -json log and $4 as the stack
# directory when given; sets
# $result, $status and $summary.
run() {
  local code="$1"
  : >"$tmp_dir/summary"
  printf '%s\n' "${3-}" >"$tmp_dir/plan.log"
  status=0
  result="$(PATH="$tmp_dir:$PATH" PLAN_JSON="${2-}" bash "$script_dir/drift-result.sh" "${4:-infra/bootstrap}" "$code" tfplan "$tmp_dir/summary" "$tmp_dir/plan.log" 2>/dev/null)" || status=$?
  summary="$(cat "$tmp_dir/summary")"
}

assert_eq() {
  if [[ "$2" != "$3" ]]; then
    echo "FAIL: $1"
    echo "  expected: $2"
    echo "  actual:   $3"
    echo "  summary:"
    sed 's/^/    /' <<<"${summary-}"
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

run 0 "{\"checks\":[$(check pass untracked_apis)]}"
assert_eq "no changes and passing checks are clean" "0 clean" "$status $result"

run 2 "{${changes},\"checks\":[$(check pass untracked_apis)]}"
assert_eq "changes are drift" "1 drift" "$status $result"
assert_contains "drift lists each change" "update google_storage_bucket.state" "$summary"

run 0 "{\"checks\":[$(check fail untracked_service_accounts),$(check fail untracked_apis)]}"
assert_eq "a failed untracked check is untracked" "1 untracked" "$status $result"
assert_contains "untracked kinds are labelled" "Failed checks: untracked APIs, untracked service accounts." "$summary"

run 2 "{${changes},\"checks\":[$(check fail untracked_buckets)]}"
assert_eq "changes and an untracked check are both reported" "1 drift+untracked" "$status $result"

run 0 "{\"checks\":[$(check fail iam_api_enabled)]}"
assert_eq "a disabled IAM API is a failed check, not untracked" "1 check" "$status $result"
assert_contains "the IAM check says accounts weren't checked" "IAM API disabled, so service accounts weren't checked" "$summary"

run 0 "{\"checks\":[$(check fail untracked_secrets),$(check fail untracked_apis),$(check fail untracked_service_accounts)]}"
if [[ "$summary" == *"secret-name@example.iam"* ]]; then
  echo "FAIL: the summary carries a name a failed check reported"
  failures=$((failures + 1))
else
  echo "PASS: the summary never carries the names a failed check reports"
fi

run 1 ""
assert_eq "a failed plan is an error" "1 error" "$status $result"
assert_contains "an error with no log says how to see it" "The plan failed, or its checks couldn't be read" "$summary"

log='{"@level":"info","@message":"Plan started"}
{"@level":"error","diagnostic":{"severity":"error","summary":"Error reading service accounts","detail":"googleapi: Error 403: member-name@example.iam lacks permission","address":"module.project.data.google_service_accounts.live[0]"}}
{"@level":"error","diagnostic":{"severity":"error","summary":"Backend initialization failed","detail":"secret-detail"}}'
run 1 "" "$log"
assert_contains "a failed plan lists each error and its address" "- Error reading service accounts (module.project.data.google_service_accounts.live[0])" "$summary"
assert_contains "an error without an address is listed too" "- Backend initialization failed" "$summary"
if [[ "$summary" == *"member-name@example.iam"* || "$summary" == *"secret-detail"* ]]; then
  echo "FAIL: the summary carries a diagnostic's detail"
  failures=$((failures + 1))
else
  echo "PASS: the summary never carries a diagnostic's detail"
fi

run 0 '{"checks":[]}'
assert_eq "a plan with no checks wasn't checked, so it is an error" "1 error" "$status $result"

run 0 '{}'
assert_eq "a plan with no checks key is an error too" "1 error" "$status $result"

run 0 "{\"checks\":[$(check unknown untracked_apis)]}"
assert_eq "a check that didn't pass counts as failed" "1 untracked" "$status $result"

run 2 ""
assert_eq "changes stay drift when the checks can't be read" "1 drift" "$status $result"
assert_contains "the summary says the checks weren't read" "The checks couldn't be read" "$summary"

run 0 ""
assert_eq "an unreadable plan with no changes is an error" "1 error" "$status $result"

# A stack whose token can't read everything: $tmp_dir/stack lists the hidden
# attributes. Prints a plan with one change to repo.this, whose actions are $1
# and whose before and after are $2 and $3.
mkdir -p "$tmp_dir/stack"
echo '{"repo.this": ["merge", "title"]}' >"$tmp_dir/stack/drift-unreadable.json"
stack_plan() {
  printf '{"resource_changes":[{"address":"repo.this","change":{"actions":%s,"before":%s,"after":%s}}%s],"checks":[%s]}' \
    "$1" "$2" "$3" "${4-}" "$(check "${5:-pass}" untracked_apis)"
}

run 2 "$(stack_plan '["update"]' '{"merge":null,"title":"","wiki":true}' '{"merge":true,"title":"PR","wiki":true}')" "" "$tmp_dir/stack"
assert_eq "an update of hidden attributes alone is clean" "0 clean" "$status $result"
assert_contains "the summary says what wasn't compared" "drift-unreadable.json" "$summary"

run 2 "$(stack_plan '["update"]' '{"merge":null,"title":"","wiki":true}' '{"merge":true,"title":"PR","wiki":false}')" "" "$tmp_dir/stack"
assert_eq "an update that also changes a readable attribute is drift" "1 drift" "$status $result"
assert_contains "and it is listed" "update repo.this" "$summary"

run 2 "$(stack_plan '["update"]' '{"merge":null}' '{"merge":true}' ',{"address":"repo.other","change":{"actions":["update"],"before":{"merge":null},"after":{"merge":true}}}')" "" "$tmp_dir/stack"
assert_eq "the same attribute on a resource that isn't listed is drift" "1 drift" "$status $result"
assert_contains "the unlisted resource is listed" "update repo.other" "$summary"
if [[ "$summary" == *"update repo.this"* ]]; then
  echo "FAIL: a hidden update is listed beside a real change"
  failures=$((failures + 1))
else
  echo "PASS: a hidden update isn't listed beside a real change"
fi

run 2 "$(stack_plan '["delete","create"]' '{"merge":null}' '{"merge":true}')" "" "$tmp_dir/stack"
assert_eq "replacing a listed resource is drift" "1 drift" "$status $result"

run 2 "$(stack_plan '["update"]' '{"merge":null}' '{"merge":true}' '' fail)" "" "$tmp_dir/stack"
assert_eq "a failed check still counts beside a hidden update" "1 untracked" "$status $result"

run 2 '{"resource_changes":[{"address":"repo.this","change":{"actions":["update"],"before":{"merge":null},"after":{"merge":true}}}],"checks":[]}' "" "$tmp_dir/stack"
assert_eq "a hidden update whose checks can't be read is an error" "1 error" "$status $result"

run 2 "$(stack_plan '["update"]' '{"merge":false}' '{"merge":true}')" "" "$tmp_dir/stack"
assert_eq "a hidden attribute read as false is clean" "0 clean" "$status $result"

echo '{"repo.this": ["merge", "title", "actors"]}' >"$tmp_dir/stack/drift-unreadable.json"
run 2 "$(stack_plan '["update"]' '{"actors":[]}' '{"actors":[{"type":"OrganizationAdmin"}]}')" "" "$tmp_dir/stack"
assert_eq "a hidden block read as an empty list is clean" "0 clean" "$status $result"

run 2 "$(stack_plan '["update"]' '{"title":"other"}' '{"title":"PR"}')" "" "$tmp_dir/stack"
assert_eq "a listed attribute with a readable live value is drift" "1 drift" "$status $result"

run 2 '{"resource_changes":[{"address":"repo.this","change":{"actions":["update"],"before":{"merge":null,"id":null},"after":{"merge":true},"after_unknown":{"id":true}}}],"checks":[{"address":{"name":"untracked_apis"},"status":"pass"}]}' "" "$tmp_dir/stack"
assert_eq "an unlisted attribute not known until apply is drift" "1 drift" "$status $result"

printf '#!/usr/bin/env bash\nexit 2\n' >"$tmp_dir/grep"
chmod +x "$tmp_dir/grep"
run 2 "$(stack_plan '["update"]' '{"merge":null}' '{"merge":true}' ',{"address":"repo.other","change":{"actions":["update"],"before":{"merge":null},"after":{"merge":true}}}')" "" "$tmp_dir/stack"
rm "$tmp_dir/grep"
assert_eq "a failed filter hides nothing" "1 drift" "$status $result"
assert_contains "and the real change is listed" "update repo.other" "$summary"

run 2 "{\"checks\":[$(check pass untracked_apis)]}" "" "$tmp_dir/stack"
assert_eq "changes that can't be listed are drift" "1 drift" "$status $result"

echo 'not json' >"$tmp_dir/stack/drift-unreadable.json"
run 2 "$(stack_plan '["update"]' '{"merge":null}' '{"merge":true}')" "" "$tmp_dir/stack"
assert_eq "an unreadable list hides nothing" "1 drift" "$status $result"

if [[ "$failures" -ne 0 ]]; then
  echo "${failures} test(s) failed"
  exit 1
fi
