#!/usr/bin/env bash
# Regression tests for pr-watch.sh, run against a fake `gh` that answers from
# fixtures and logs every call, so the tests can assert the script never writes
# to GitHub, and a no-op `sleep`, so the wait loops run instantly.
# Run directly: bash .agents/skills/deliver-issue/scripts/pr-watch.test.sh
set -uo pipefail

if ! command -v jq >/dev/null 2>&1; then
  if [ -n "${CI:-}" ]; then
    echo "FAIL: pr-watch tests need jq, which CI must provide"
    exit 1
  fi
  echo "SKIP: pr-watch tests need jq, which isn't installed"
  exit 0
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
watch="${script_dir}/pr-watch.sh"
failures=0

assert_eq() {
  local description="$1" expected="$2" actual="$3"
  if [ "$expected" != "$actual" ]; then
    echo "FAIL: ${description}"
    echo "  expected: ${expected}"
    echo "  actual:   ${actual}"
    failures=$((failures + 1))
  else
    echo "PASS: ${description}"
  fi
}

tmp_dir=""
trap 'if [ -n "$tmp_dir" ]; then rm -rf "$tmp_dir"; fi' EXIT
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/pr-watch-test.XXXXXX")" || exit 1
mkdir "$tmp_dir/bin" "$tmp_dir/responses" || exit 1
export RESPONSE_DIR="$tmp_dir/responses"
export CALL_LOG="$tmp_dir/calls.log"
export POLL_COUNT="$tmp_dir/polls"

# Fake gh: poll N answers with $RESPONSE_DIR/N, or with the highest-numbered
# response once the sequence runs out. A response file holding FAIL fails the call.
# Like GitHub, it returns only the newest K comments of each review thread, where
# K comes from the query's thread `comments(last: K)`; a query without it fails.
cat >"$tmp_dir/bin/gh" <<'GH'
#!/usr/bin/env bash
args="$*"
flat="${args//$'\n'/ }"
printf '%s\n' "$flat" >>"$CALL_LOG"
case "$1 $2" in "api graphql") ;; *) exit 1 ;; esac
k="$(printf '%s\n' "$flat" | sed -n 's/.*isResolved comments(last: \([0-9][0-9]*\)).*/\1/p')"
[ -n "$k" ] || exit 1
n=$(($(cat "$POLL_COUNT" 2>/dev/null || echo 0) + 1))
echo "$n" >"$POLL_COUNT"
last="$(ls "$RESPONSE_DIR" | sort -n | tail -1)"
[ "$n" -le "$last" ] || n="$last"
[ "$(cat "$RESPONSE_DIR/$n")" != FAIL ] || exit 1
jq --argjson k "$k" '
  if (.data.repository.pullRequest.reviewThreads.nodes | type) == "array"
  then .data.repository.pullRequest.reviewThreads.nodes[].comments.nodes |= .[-$k:]
  else . end' "$RESPONSE_DIR/$n"
GH
printf '#!/usr/bin/env bash\nexit 0\n' >"$tmp_dir/bin/sleep"
chmod +x "$tmp_dir/bin/gh" "$tmp_dir/bin/sleep"
export PATH="$tmp_dir/bin:$PATH"

ME="dev"
SINCE="2026-11-30T12:00:00Z"
OLD="2026-11-30T11:00:00Z"
NEW="2026-11-30T13:00:00Z"

check() { jq -n --arg n "$1" --arg s "$2" --arg c "$3" --arg t "$4" \
  '{__typename: "CheckRun", name: $n, status: $s, conclusion: (if $c == "" then null else $c end), completedAt: (if $t == "" then null else $t end)}'; }
status() { jq -n --arg n "$1" --arg s "$2" --arg t "$3" '{__typename: "StatusContext", context: $n, state: $s, createdAt: $t}'; }
item() { jq -n --arg a "$1" --arg t "$2" '{author: {login: $a}, updatedAt: $t}'; }
thread() { jq -n --argjson r "$1" --argjson c "$2" '{isResolved: $r, comments: {nodes: [$c]}}'; }
GREEN="$(check build COMPLETED SUCCESS "$OLD")"

# response <state> <mergeable> <checks JSON array or null> [reviews] [comments] [threads]
response() {
  jq -n --arg me "$ME" --arg state "$1" --arg m "$2" --argjson checks "$3" \
    --argjson reviews "${4:-[]}" --argjson comments "${5:-[]}" --argjson threads "${6:-[]}" '
    {data: {viewer: {login: $me}, repository: {pullRequest: {
      state: $state, mergeable: $m,
      commits: {nodes: [{commit: {statusCheckRollup:
        (if $checks == null then null else {contexts: {totalCount: ($checks | length), nodes: $checks}} end)}}]},
      reviews: {nodes: $reviews}, comments: {nodes: $comments}, reviewThreads: {nodes: $threads}}}}}'
}

# set_responses <response>...: the fake gh answers poll 1 with the first, and so on.
set_responses() {
  rm -f "$RESPONSE_DIR"/* "$POLL_COUNT"
  local i=1 r
  for r in "$@"; do
    printf '%s\n' "$r" >"$RESPONSE_DIR/$i"
    i=$((i + 1))
  done
}

# run [args]: the script's output without its as_of line (a live clock time,
# checked on its own below), then its exit status.
run() {
  local out status
  out="$(bash "$watch" --repo Org/repo --pr 7 "$@" 2>/dev/null)"
  status=$?
  [ -z "$out" ] || grep -v '^  as_of: ' <<<"$out"
  echo "exit=${status}"
}
# once <response> [args]: the output of a single read, newlines shown as |.
once() {
  local r="$1"
  shift
  set_responses "$r"
  run "$@" | tr '\n' '|' | sed 's/|$//'
}

quiet_for_as_of="$(response OPEN MERGEABLE "[$GREEN]")"

# States, in priority order.
assert_eq "a merged PR is merged" "merged|exit=0" "$(once "$(response MERGED UNKNOWN null)")"
assert_eq "a closed PR is closed" "closed|exit=0" "$(once "$(response CLOSED UNKNOWN null)")"
assert_eq "a conflict outranks a failed check, and both are listed" "conflict|  conflict: the base branch|  ci_failed: lint|exit=0" \
  "$(once "$(response OPEN CONFLICTING "[$(check lint COMPLETED FAILURE "$NEW")]")")"
assert_eq "an unknown mergeable state is pending, not a conflict" "ci_pending|exit=0" \
  "$(once "$(response OPEN UNKNOWN "[$GREEN]")")"

# Checks.
assert_eq "a failed check names the check" "ci_failed|  ci_failed: lint|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$GREEN, $(check lint COMPLETED FAILURE "$NEW")]")")"
assert_eq "a timed-out check is a failure" "ci_failed|  ci_failed: test|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$(check test COMPLETED TIMED_OUT "$NEW")]")")"
assert_eq "a failed status context is a failure" "ci_failed|  ci_failed: deploy|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$(status deploy ERROR "$NEW")]")")"
assert_eq "a failure from before --since no longer counts" "quiet|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$GREEN, $(check lint COMPLETED FAILURE "$OLD")]")" --since "$SINCE")"
assert_eq "a failure after --since counts" "ci_failed|  ci_failed: lint|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$(check lint COMPLETED FAILURE "$NEW")]")" --since "$SINCE")"
assert_eq "skipped and neutral checks are green" "quiet|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$(check a COMPLETED SKIPPED "$OLD"), $(check b COMPLETED NEUTRAL "$OLD")]")")"
for conclusion in CANCELLED STARTUP_FAILURE ACTION_REQUIRED; do
  assert_eq "a ${conclusion} check is a failure" "ci_failed|  ci_failed: test|exit=0" \
    "$(once "$(response OPEN MERGEABLE "[$(check test COMPLETED "$conclusion" "$NEW")]")")"
done
assert_eq "a FAILURE status context is a failure" "ci_failed|  ci_failed: deploy|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$(status deploy FAILURE "$NEW")]")")"
assert_eq "a status failure from before --since no longer counts" "quiet|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$GREEN, $(status deploy ERROR "$OLD")]")" --since "$SINCE")"
assert_eq "a failure at exactly --since still counts" "ci_failed|  ci_failed: lint|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$GREEN, $(check lint COMPLETED FAILURE "$SINCE")]")" --since "$SINCE")"
assert_eq "an expected status context is pending" "ci_pending|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$GREEN, $(status deploy EXPECTED "$NEW")]")")"
assert_eq "a running check is pending" "ci_pending|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$GREEN, $(check test IN_PROGRESS "" "")]")")"
assert_eq "a pending status context is pending" "ci_pending|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$GREEN, $(status deploy PENDING "$NEW")]")")"
assert_eq "no checks yet is pending" "ci_pending|exit=0" "$(once "$(response OPEN MERGEABLE null)")"
assert_eq "an empty check list is pending" "ci_pending|exit=0" "$(once "$(response OPEN MERGEABLE '[]')")"

# Feedback.
assert_eq "a reviewer's comment after --since is feedback" "feedback|  feedback: comment by bot|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$GREEN]" '[]' "[$(item bot "$NEW")]")" --since "$SINCE")"
assert_eq "a comment from before --since is not feedback" "quiet|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$GREEN]" '[]' "[$(item bot "$OLD")]")" --since "$SINCE")"
assert_eq "the signed-in account's own comment is not feedback" "quiet|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$GREEN]" "[$(item "$ME" "$NEW")]" "[$(item "$ME" "$NEW")]")" --since "$SINCE")"
assert_eq "a github-actions notice is not feedback" "quiet|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$GREEN]" '[]' "[$(item github-actions "$NEW")]")" --since "$SINCE")"
assert_eq "a comment from a deleted account is not feedback" "quiet|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$GREEN]" '[]' '[{"author": null, "updatedAt": "2026-11-30T13:00:00Z"}]')" --since "$SINCE")"
assert_eq "a review is feedback" "feedback|  feedback: review by human|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$GREEN]" "[$(item human "$NEW")]")" --since "$SINCE")"
assert_eq "a reply in an open thread is feedback" "feedback|  feedback: thread reply by human|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$GREEN]" '[]' '[]' "[$(thread false "$(item human "$NEW")")]")" --since "$SINCE")"
own_last="$(jq -n --argjson a "$(item human "$NEW")" --argjson b "$(item "$ME" "$NEW")" \
  '{isResolved: false, comments: {totalCount: 2, nodes: [$a, $b]}}')"
assert_eq "a reviewer's reply still counts when the signed-in account replied after it" \
  "feedback|  feedback: thread reply by human|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$GREEN]" '[]' '[]' "[$own_last]")" --since "$SINCE")"
assert_eq "a reply in a resolved thread is not feedback" "quiet|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$GREEN]" '[]' '[]' "[$(thread true "$(item human "$NEW")")]")" --since "$SINCE")"
assert_eq "without --since every comment counts" "feedback|  feedback: comment by bot|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$GREEN]" '[]' "[$(item bot "$OLD")]")")"
assert_eq "a failed check outranks feedback, and both are listed" "ci_failed|  ci_failed: lint|  feedback: comment by bot|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$(check lint COMPLETED FAILURE "$NEW")]" '[]' "[$(item bot "$NEW")]")")"
assert_eq "feedback outranks a running check" "feedback|  feedback: comment by bot|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$(check test QUEUED "" "")]" '[]' "[$(item bot "$NEW")]")")"

assert_eq "a merged PR lists nothing to do" "merged|exit=0" \
  "$(once "$(response MERGED CONFLICTING "[$(check lint COMPLETED FAILURE "$NEW")]" '[]' "[$(item bot "$NEW")]")")"

# Lists too long to read in full.
long="$(response OPEN MERGEABLE "[$GREEN]" | jq '.data.repository.pullRequest
  | .commits.nodes[0].commit.statusCheckRollup.contexts.totalCount = 150
  | .comments.totalCount = 120' | jq '{data: {viewer: {login: "dev"}, repository: {pullRequest: .}}}')"
assert_eq "a cut-short list adds a warning" \
  "quiet|  warning: only 1 of 150 checks were read|  warning: only 0 of 120 comments were read|exit=0" "$(once "$long")"

long_thread="$(jq -n --argjson a "$(item human "$OLD")" '{isResolved: false, comments: {totalCount: 30, nodes: [$a]}}')"
assert_eq "a thread with more comments than were read adds a warning" \
  "quiet|  warning: only the newest comments of 1 review threads were read|exit=0" \
  "$(once "$(response OPEN MERGEABLE "[$GREEN]" '[]' '[]' "[$long_thread]")" --since "$SINCE")"

set_responses "$quiet_for_as_of"
as_of_lines="$(bash "$watch" --repo Org/repo --pr 7 | grep -cE '^  as_of: [0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$')"
assert_eq "every read ends with the UTC time it began" 1 "$as_of_lines"

# Reads that fail.
assert_eq "an unreadable PR fails" "exit=1" "$(once FAIL)"
assert_eq "a PR GitHub can't find fails" "exit=1" "$(once '{"data": {"viewer": {"login": "dev"}, "repository": {"pullRequest": null}}}')"
with_errors="$(response OPEN MERGEABLE "[$GREEN]" | jq '.errors = [{message: "partial"}]')"
assert_eq "a response carrying GraphQL errors fails" "exit=1" "$(once "$with_errors")"
malformed='{"data": {"viewer": {"login": "dev"}, "repository": {"pullRequest": {"state": "OPEN", "mergeable": "MERGEABLE", "commits": "oops"}}}}'
assert_eq "a response the classifier can't read fails" "exit=1" "$(once "$malformed")"

# Waiting.
pending="$(response OPEN MERGEABLE "[$(check test IN_PROGRESS "" "")]")"
quiet="$(response OPEN MERGEABLE "[$GREEN]")"
failed="$(response OPEN MERGEABLE "[$(check test COMPLETED FAILURE "$NEW")]")"
set_responses "$pending" "$pending" "$failed"
assert_eq "--wait polls until there is something to do" "ci_failed|  ci_failed: test|exit=0 polls=3" \
  "$(run --wait | tr '\n' '|' | sed 's/|$//') polls=$(cat "$POLL_COUNT")"
set_responses "$pending" "$quiet" "$failed"
assert_eq "--wait keeps waiting through quiet" "ci_failed|  ci_failed: test|exit=0 polls=3" \
  "$(run --wait | tr '\n' '|' | sed 's/|$//') polls=$(cat "$POLL_COUNT")"
set_responses "$pending" "$quiet"
assert_eq "--wait-ci stops once checks are green" "quiet|exit=0 polls=2" \
  "$(run --wait-ci | tr '\n' '|' | sed 's/|$//') polls=$(cat "$POLL_COUNT")"
wakes_on=(
  "merged:$(response MERGED UNKNOWN null)"
  "closed:$(response CLOSED UNKNOWN null)"
  "conflict:$(response OPEN CONFLICTING "[$GREEN]")"
  "feedback:$(response OPEN MERGEABLE "[$GREEN]" '[]' "[$(item bot "$NEW")]")"
)
for entry in "${wakes_on[@]}"; do
  state="${entry%%:*}"
  set_responses "$pending" "${entry#*:}"
  # A short --timeout makes a state that no longer wakes the wait fail the test, not hang it.
  wait_out="$(run --wait --timeout 5)"
  assert_eq "--wait stops on ${state}" "${state} exit=0 polls=2" \
    "$(head -1 <<<"$wait_out") $(tail -1 <<<"$wait_out") polls=$(cat "$POLL_COUNT")"
done
set_responses "$quiet"
assert_eq "--wait gives up at --timeout" "timeout|exit=0" "$(run --wait --timeout 0 | tr '\n' '|' | sed 's/|$//')"
set_responses "$quiet"
timeout_as_of="$(bash "$watch" --repo Org/repo --pr 7 --wait --timeout 0 | grep -cE '^  as_of: [0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$')"
assert_eq "--wait keeps the last read's as_of when it gives up" 1 "$timeout_as_of"
set_responses FAIL
assert_eq "--wait fails at --timeout when the latest poll failed" "exit=1" "$(run --wait --timeout 0)"
set_responses "$malformed"
assert_eq "--wait counts a response the classifier can't read as a failed poll" "exit=1" "$(run --wait --timeout 0)"
set_responses "$long"
assert_eq "--wait keeps the last read's warnings when it gives up" \
  "timeout|  warning: only 1 of 150 checks were read|  warning: only 0 of 120 comments were read|exit=0" \
  "$(run --wait --timeout 0 | tr '\n' '|' | sed 's/|$//')"
set_responses FAIL FAIL "$failed"
assert_eq "--wait retries a failed poll" "ci_failed|  ci_failed: test|exit=0" "$(run --wait | tr '\n' '|' | sed 's/|$//')"
set_responses FAIL FAIL FAIL FAIL "$pending" FAIL FAIL FAIL FAIL "$quiet"
assert_eq "a good poll resets the failed-poll count" "quiet|exit=0" "$(run --wait-ci | tr '\n' '|' | sed 's/|$//')"
set_responses FAIL
assert_eq "--wait fails after five failed polls in a row" "exit=1 polls=5" "$(run --wait) polls=$(cat "$POLL_COUNT")"

# Usage errors.
assert_eq "a repo that isn't owner/name is a usage error" "exit=2" "$(bash "$watch" --repo 'Org/repo;x' --pr 7 2>/dev/null; echo "exit=$?")"
assert_eq "a missing PR number is a usage error" "exit=2" "$(bash "$watch" --repo Org/repo 2>/dev/null; echo "exit=$?")"
assert_eq "a malformed --since is a usage error" "exit=2" "$(run --since 2026-11-30)"
assert_eq "a zero --interval is a usage error" "exit=2" "$(run --interval 0)"
assert_eq "an unknown argument is a usage error" "exit=2" "$(run --force)"

writes="$(grep -cv '^api graphql -f query=' "$CALL_LOG")"
assert_eq "every gh call is a GraphQL read" 0 "$writes"
mutations="$(grep -c 'mutation' "$CALL_LOG")"
assert_eq "no gh call is a mutation" 0 "$mutations"

if [ "$failures" -ne 0 ]; then
  echo "${failures} pr-watch test(s) failed"
  exit 1
fi
echo "All pr-watch tests passed"
