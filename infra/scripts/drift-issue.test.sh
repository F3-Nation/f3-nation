#!/usr/bin/env bash
# Tests for drift-issue.sh: when it opens, comments on or closes the drift
# issue, and that it never touches an issue it didn't open.
# `gh` is replaced by a stub: `gh api --paginate` prints every open-issue
# page in $ISSUES, and without --paginate only the first, $ISSUES_PAGE1. Its
# api arguments go to api.log, and every `gh issue` call is logged to
# calls.log instead of made, with its --body saved to body.txt.
# Run directly: bash infra/scripts/drift-issue.test.sh
set -uo pipefail

if ! command -v jq >/dev/null 2>&1; then
  echo "FAIL: jq is required" >&2
  exit 1
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
failures=0
title="Infrastructure drift: live state differs from infra/"

tmp_dir=""
trap 'if [[ -n "$tmp_dir" ]]; then rm -rf "$tmp_dir"; fi' EXIT
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/drift-issue-test.XXXXXX")" || exit 1

cat >"$tmp_dir/gh" <<'STUB'
#!/usr/bin/env bash
here="$(dirname "$0")"
case "$1" in
  api)
    echo "$*" >>"$here/api.log"
    if [[ " $* " == *" --paginate "* ]]; then
      printf '%s\n' "${ISSUES}"
    else
      printf '%s\n' "${ISSUES_PAGE1:-[]}"
    fi
    ;;
  issue)
    echo "$2 ${3-}" >>"$here/calls.log"
    while [[ $# -gt 0 ]]; do
      if [[ "$1" == --body ]]; then printf '%s' "$2" >"$here/body.txt"; fi
      shift
    done
    ;;
  *) echo "unexpected gh call: $*" >>"$(dirname "$0")/calls.log"; exit 2 ;;
esac
STUB
chmod +x "$tmp_dir/gh"

issue() {
  printf '{"number":%s,"title":"%s","user":{"login":"%s"}}' "$1" "$2" "$3"
}
bot_issue="$(issue 7 "$title" "github-actions[bot]")"
person_issue="$(issue 5 "$title" "a-person")"
other_bot_issue="$(issue 6 "Something else" "github-actions[bot]")"

# Runs drift-issue.sh with RESULTS, JOB_RESULT, every issue page, and
# optionally the first page alone and ROOTS; sets $status and $calls (the
# logged gh issue calls).
run() {
  : >"$tmp_dir/calls.log"
  : >"$tmp_dir/api.log"
  : >"$tmp_dir/body.txt"
  status=0
  PATH="$tmp_dir:$PATH" GH_REPO=o/r RESULTS="$1" JOB_RESULT="$2" ISSUES="$3" ISSUES_PAGE1="${4-[]}" \
    ROOTS="${5-[\"bootstrap\"]}" RUN_URL=https://run \
    bash "$script_dir/drift-issue.sh" >/dev/null 2>&1 || status=$?
  calls="$(tr '\n' ';' <"$tmp_dir/calls.log")"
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

run '{"bootstrap":"clean"}' success "[]"
assert_eq "clean with no issue does nothing" "0 " "$status $calls"

run '{"bootstrap":"clean"}' success "[${other_bot_issue}] [${bot_issue}]" "[${other_bot_issue}]"
assert_eq "clean closes the open drift issue, found on a later page" "0 close 7;" "$status $calls"
api="$(cat "$tmp_dir/api.log")"
if [[ "$api" == *"--paginate"* && "$api" == *"per_page=100"* ]]; then
  echo "PASS: the issue list is read in full pages"
else
  echo "FAIL: the issue list is read in full pages (api call: $api)"
  failures=$((failures + 1))
fi

run '{"bootstrap":"clean"}' success "[${person_issue}]"
assert_eq "clean never closes a person's issue with the same title" "0 " "$status $calls"

run '{"bootstrap":"drift"}' success "[]"
assert_eq "drift with no issue opens one" "0 create --title;" "$status $calls"

run '{"bootstrap":"untracked"}' failure "[${person_issue},${bot_issue}]"
assert_eq "a finding comments on the existing drift issue" "0 comment 7;" "$status $calls"

run '{"bootstrap":"drift"}' failure "[${person_issue}]"
assert_eq "a person's same-titled issue doesn't count as the drift issue" "0 create --title;" "$status $calls"

run '{"bootstrap":"error"}' failure "[${bot_issue}]"
assert_eq "a failed plan leaves the issue open" "0 comment 7;" "$status $calls"

run '{}' failure "[${bot_issue}]"
assert_eq "a job that died before reporting leaves the issue open" "0 comment 7;" "$status $calls"

run '{"bootstrap":"clean"}' cancelled "[${bot_issue}]"
assert_eq "a cancelled job never closes the issue" "0 comment 7;" "$status $calls"

run '{"a":"drift"}' failure "[]" "[]" '["a","b"]'
assert_eq "a stack with no result is reported" "0 create --title;" "$status $calls"
body="$(cat "$tmp_dir/body.txt")"
if [[ "$body" == *'- `a`: drift'* && "$body" == *'- `b`: error'* ]]; then
  echo "PASS: the issue lists the stack that reported nothing as error"
else
  echo "FAIL: the issue lists the stack that reported nothing as error"
  sed 's/^/    /' <<<"$body"
  failures=$((failures + 1))
fi

run '{"a":"clean","b":""}' failure "[${bot_issue}]" "[]" '["a","b"]'
assert_eq "an empty result counts as error, so the issue stays open" "0 comment 7;" "$status $calls"

if [[ "$failures" -ne 0 ]]; then
  echo "${failures} test(s) failed"
  exit 1
fi
