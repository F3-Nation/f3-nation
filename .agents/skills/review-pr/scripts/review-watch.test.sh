#!/usr/bin/env bash
# Regression tests for review-watch.sh, run against a fake `gh` that answers from
# fixtures and logs every call, so the tests can assert the script never writes
# to GitHub, and a no-op `sleep`, so the wait loops run instantly.
# Run directly: bash .agents/skills/review-pr/scripts/review-watch.test.sh
set -uo pipefail

if ! command -v jq >/dev/null 2>&1; then
  if [ -n "${CI:-}" ]; then
    echo "FAIL: review-watch tests need jq, which CI must provide"
    exit 1
  fi
  echo "SKIP: review-watch tests need jq, which isn't installed"
  exit 0
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
watch="${script_dir}/review-watch.sh"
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
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/review-watch-test.XXXXXX")" || exit 1
mkdir "$tmp_dir/bin" "$tmp_dir/fx" || exit 1
export FX="$tmp_dir/fx"
export CALL_LOG="$tmp_dir/calls.log"
export POLL_COUNT="$tmp_dir/polls"

# Fake gh. The PR query answers poll N with $FX/pr.N, or the highest-numbered
# one once the sequence runs out; a file holding FAIL fails the call. The thread
# query answers with $FX/threads, or $FX/threads.N from poll N on, a REST read of repos/<o>/<r>/pulls/<n>/reviews
# with $FX/pulls-reviews (and likewise for the other lists), one of
# repos/<o>/<r>/pulls/<n> with $FX/pull, and `api user` with $FX/user. A REST
# fixture named with a poll's number after it, like pulls-reviews.2, answers from
# that poll on, and one ending in .page2 follows it as a second page, only with
# --paginate. --jq is applied the way gh applies it.
cat >"$tmp_dir/bin/gh" <<'GH'
#!/usr/bin/env bash
printf '%s\n' "$*" | tr '\n' ' ' >>"$CALL_LOG"
echo >>"$CALL_LOG"
[ "$1" = api ] || exit 1
filter="" query="" path="$2" paginate=false
while [ $# -gt 0 ]; do
  case "$1" in
    --jq) filter="$2"; shift 2 ;;
    -f | -F) case "$2" in query=*) query="${2#query=}" ;; esac; shift 2 ;;
    -X | --method | --input) exit 1 ;;
    --paginate) paginate=true; shift ;;
    *) shift ;;
  esac
done
pick() {
  local n
  for ((n = $(cat "$POLL_COUNT" 2>/dev/null || echo 0); n > 0; n--)); do
    if [ -e "$FX/$1.$n" ]; then echo "$1.$n"; return; fi
  done
  echo "$1"
}
answer() { if [ -n "$filter" ]; then jq -r "$filter" "$1"; else cat "$1"; fi; }
case "$path" in
  user) answer "$FX/user" ;;
  graphql)
    case "$query" in
      *reviewThreads*) answer "$FX/$(pick threads)" ;;
      *)
        n=$(($(cat "$POLL_COUNT" 2>/dev/null || echo 0) + 1))
        echo "$n" >"$POLL_COUNT"
        # A wait that should have ended fails its test instead of hanging it.
        [ "$n" -le 20 ] || exit 1
        last="$(ls "$FX" | sed -n 's/^pr\.//p' | sort -n | tail -1)"
        [ "$n" -le "$last" ] || n="$last"
        [ "$(cat "$FX/pr.$n")" != FAIL ] || exit 1
        answer "$FX/pr.$n"
        ;;
    esac
    ;;
  repos/*/*/*/*/*)
    f="$(pick "$(awk -F/ '{print $(NF-2) "-" $NF}' <<<"$path")")"
    [ "$(cat "$FX/$f")" != FAIL ] || exit 1
    if [ "$(cat "$FX/$f")" = 404 ]; then echo "gh: Not Found (HTTP 404)" >&2; exit 1; fi
    answer "$FX/$f" || exit 1
    if [ "$paginate" = true ] && [ -e "$FX/$f.page2" ]; then answer "$FX/$f.page2"; fi
    ;;
  repos/*/*/pulls/*) answer "$FX/$(pick pull)" ;;
  *) exit 1 ;;
esac
GH
printf '#!/usr/bin/env bash\nexit 0\n' >"$tmp_dir/bin/sleep"
chmod +x "$tmp_dir/bin/gh" "$tmp_dir/bin/sleep"
export PATH="$tmp_dir/bin:$PATH"

ago() { jq -rn --argjson s "$1" 'now - $s | floor | todate'; }
READY="$(ago 600)"   # marked ready ten minutes ago: inside the bot grace period
LATER="$(ago 300)"
BEFORE="$(ago 900)"
HEAD="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
OTHER="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

review() { jq -n --arg a "$1" --arg t "$2" '{author: {login: $a}, submittedAt: $t}'; }
comment() { jq -n --arg a "$1" --arg t "$2" --arg b "$3" '{author: {login: $a}, createdAt: $t, body: $b}'; }
checkrun() { jq -n --arg n "$1" --arg s "$2" --arg t "$3" '{name: $n, status: $s, completedAt: $t}'; }
BOTS_DONE_REVIEWS="[$(review coderabbitai "$LATER"),$(review greptile-apps "$LATER"),$(review qodo-code-review "$LATER")]"

# pr [key=json]...: a PR query response. Defaults: open, ready at $READY, every
# bot done by review, updated at $LATER. Keys: state isDraft ready reviews
# comments checks labels changes updated head author mergeable.
pr() {
  local ready="$READY" head="$HEAD" updated="$LATER" author="author"
  local state='"OPEN"' draft=false reviews="$BOTS_DONE_REVIEWS" comments='[]' checks='[]' labels='[]' changes='[]'
  local old_changes='[]' edits='[]' reviewers="" mergeable=MERGEABLE
  local kv
  for kv in "$@"; do
    case "$kv" in
      state=*) state="${kv#*=}" ;;
      isDraft=*) draft="${kv#*=}" ;;
      ready=*) ready="${kv#*=}" ;;
      reviews=*) reviews="${kv#*=}" ;;
      comments=*) comments="${kv#*=}" ;;
      checks=*) checks="${kv#*=}" ;;
      labels=*) labels="${kv#*=}" ;;
      changes=*) changes="${kv#*=}" ;;
      old_changes=*) old_changes="${kv#*=}" ;;
      edits=*) edits="${kv#*=}" ;;
      reviewers=*) reviewers="${kv#*=}" ;;
      updated=*) updated="${kv#*=}" ;;
      head=*) head="${kv#*=}" ;;
      author=*) author="${kv#*=}" ;;
      mergeable=*) mergeable="${kv#*=}" ;;
    esac
  done
  jq -n --arg ready "$ready" --arg head "$head" --arg updated "$updated" --arg author "$author" --arg mergeable "$mergeable" --argjson state "$state" --argjson draft "$draft" --argjson reviews "$reviews" \
    --argjson comments "$comments" --argjson checks "$checks" --argjson labels "$labels" --argjson changes "$changes" \
    --argjson old_changes "$old_changes" --argjson edits "$edits" --arg reviewers "$reviewers" '
    {data: {repository: {pullRequest: {
      state: $state, isDraft: $draft, mergeable: $mergeable, createdAt: "2020-01-01T00:00:00Z", updatedAt: $updated, headRefOid: $head,
      author: {login: $author},
      labels: {nodes: [$labels[] | {name: .}]},
      timelineItems: {nodes: [{createdAt: $ready}]},
      latestOpinionatedReviews: ([($changes[] | {author: {login: .}, state: "CHANGES_REQUESTED", commit: {oid: $head}}),
          ($old_changes[] | {author: {login: .}, state: "CHANGES_REQUESTED", commit: {oid: "0000000000000000000000000000000000000000"}})]
        | {totalCount: (if $reviewers == "" then length else ($reviewers | tonumber) end), nodes: .}),
      userContentEdits: {nodes: $edits},
      reviews: {nodes: $reviews}, comments: {nodes: $comments},
      commits: {nodes: [{commit: {statusCheckRollup: {contexts: {nodes: $checks}}}}]}}}}}'
}
# threads '[[<resolved>, "<last commenter>", "<its body>"], ...]': a thread query
# response. The body defaults to a question.
threads() { jq -n --argjson r "$1" '{data: {repository: {pullRequest: {reviewThreads: {
  nodes: [$r[] | {isResolved: .[0], comments: {nodes: [{author: {login: .[1]}, body: (.[2] // "Could you look again?")}]}}],
  pageInfo: {hasNextPage: false, endCursor: null}}}}}}'; }

# set_prs <response>...: the fake answers poll 1 with the first, and so on.
set_prs() {
  rm -f "$FX"/pr.* "$POLL_COUNT"
  local i=1 r
  for r in "$@"; do
    printf '%s\n' "$r" >"$FX/pr.$i"
    i=$((i + 1))
  done
}
threads '[]' >"$FX/threads"
echo '{"login": "me"}' >"$FX/user"
printf '# @carol only in a comment\n* @Me @alice\n/x/ @alice @author # @dave\n' >"$tmp_dir/CODEOWNERS"
export REVIEW_WATCH_CODEOWNERS="$tmp_dir/CODEOWNERS"
# pull [label]: the REST read of the PR, by `author`.
pull() { jq -n --arg l "${1:-}" '{user: {login: "author"}, labels: [$l | select(. != "") | {name: .}]}' >"$FX/pull"; }
# tests '[["<login>", "<time>", "<body>", "<sha>"], ...]': pr-local-test reviews.
tests() { jq -n --argjson r "$1" '[$r[] | {user: {login: .[0]}, submitted_at: .[1], commit_id: .[3], body: "\(.[2])\n<!-- pr-local-test -->"}]' >"$FX/pulls-reviews"; }
# label_adds '[["<login>", "<time>"], ...]': adds of the waiver label.
label_adds() { jq -n --argjson r "$1" '[{event: "labeled", label: {name: "other"}, actor: {login: "alice"}, created_at: "2030-01-01T00:00:00Z"},
  ($r[] | {event: "labeled", label: {name: "local test: not needed"}, actor: {login: .[0]}, created_at: .[1]})]' >"$FX/issues-events"; }
WAIVER="local test: not needed"
pull
tests '[]'
label_adds '[]'

# run [args]: output without the as_of and updated_at lines (live clock times),
# newlines shown as |, then the exit status.
run() {
  local out status
  out="$(bash "$watch" --repo Org/repo --pr 7 "$@" 2>/dev/null)"
  status=$?
  printf '%s|exit=%s' "$(grep -vE '^  (as_of|updated_at|ready_at|head):' <<<"$out" | tr '\n' '|' | sed 's/|$//')" "$status"
}
state() { run "$@" | cut -d'|' -f1; }
bot() { local b="$1"; shift; run "$@" | tr '|' '\n' | sed -n "s/^  bot: $b //p"; }
ALL_DONE="  bot: coderabbitai done|  bot: greptile-apps done|  bot: qodo-code-review done"

# States, in priority order.
set_prs "$(pr state='"MERGED"' isDraft=true)"
assert_eq "a merged PR is merged" "merged" "$(state)"
set_prs "$(pr state='"CLOSED"')"
assert_eq "a closed PR is closed" "closed" "$(state)"
set_prs "$(pr isDraft=true)"
assert_eq "a draft is draft, whatever the bots did" "draft" "$(state)"
set_prs "$(pr)"
assert_eq "bots done, no threads, nothing requested: ready" \
  "ready|$ALL_DONE|  open_threads: 0|  changes_requested: none|  answered_threads: 0|  mergeable: MERGEABLE|exit=0" "$(run)"

# Each bot's own signal that it finished.
set_prs "$(pr reviews='[]')"
assert_eq "with no bot output inside the grace period, the PR waits on the bots" "bots_pending" "$(state)"
assert_eq "a bot that hasn't posted is pending" "pending" "$(bot coderabbitai)"
set_prs "$(pr reviews="[$(review coderabbitai "$BEFORE")]")"
assert_eq "a review from before the PR was marked ready doesn't count" "pending" "$(bot coderabbitai)"
set_prs "$(pr reviews='[]' comments="[$(comment coderabbitai "$LATER" "summary in progress")]")"
assert_eq "CodeRabbit's first comment doesn't mean it finished" "pending" "$(bot coderabbitai)"
set_prs "$(pr reviews='[]' checks="[$(checkrun CodeRabbit COMPLETED "$LATER")]")"
assert_eq "CodeRabbit's completed check run means it finished" "done" "$(bot coderabbitai)"
set_prs "$(pr reviews='[]' checks="[$(checkrun CodeRabbit IN_PROGRESS "")]")"
assert_eq "CodeRabbit's running check run means it is still working" "pending" "$(bot coderabbitai)"
set_prs "$(pr checks="[$(checkrun CodeRabbit IN_PROGRESS "")]")"
assert_eq "CodeRabbit's running check on the head outweighs its earlier review" "pending" "$(bot coderabbitai)"
set_prs "$(pr reviews='[]' ready="$(ago 3600)" checks="[$(checkrun CodeRabbit IN_PROGRESS "")]")"
assert_eq "a CodeRabbit check still running after the grace period is pending, not silent" "pending" "$(bot coderabbitai)"
set_prs "$(pr reviews='[]' comments="[$(comment greptile-apps "$LATER" "<!-- greptile_summary -->")]")"
assert_eq "Greptile's summary comment means it finished" "done" "$(bot greptile-apps)"
set_prs "$(pr reviews='[]' comments="[$(comment greptile-apps "$LATER" "Answering your question: yes")]")"
assert_eq "Greptile's other comments don't mean it finished" "pending" "$(bot greptile-apps)"
set_prs "$(pr reviews='[]' comments="[$(comment qodo-code-review "$LATER" "<h3>PR Summary by Qodo</h3>")]")"
assert_eq "Qodo's summary comment alone doesn't mean it finished" "pending" "$(bot qodo-code-review)"
set_prs "$(pr reviews='[]' comments="[$(comment qodo-code-review "$LATER" "<h3>Code Review by Qodo</h3>")]")"
assert_eq "Qodo's code review comment means it finished" "done" "$(bot qodo-code-review)"
set_prs "$(pr reviews='[]' labels='["skip-ai-review"]')"
assert_eq "skip-ai-review turns CodeRabbit off" "skipped" "$(bot coderabbitai)"
assert_eq "skip-ai-review turns Greptile off" "skipped" "$(bot greptile-apps)"
assert_eq "skip-ai-review doesn't turn Qodo off" "pending" "$(bot qodo-code-review)"
set_prs "$(pr reviews='[]' author=renovate)"
assert_eq "Greptile, which excludes Renovate, is skipped on a Renovate PR" "skipped" "$(bot greptile-apps)"
assert_eq "a Renovate PR still waits on CodeRabbit" "pending" "$(bot coderabbitai)"
set_prs "$(pr reviews='[]' checks="[$(checkrun CodeRabbit IN_PROGRESS "")]")"
assert_eq "--no-bots skips every bot, even a running CodeRabbit check" \
  "ready|  bot: coderabbitai skipped|  bot: greptile-apps skipped|  bot: qodo-code-review skipped|  open_threads: 0|  changes_requested: none|  answered_threads: 0|  mergeable: MERGEABLE|exit=0" \
  "$(run --no-bots)"
set_prs "$(pr reviews='[]' changes='["alice"]')" "$(pr reviews='[]')"
assert_eq "--no-bots keeps the author's-turn conditions" "ready" "$(state --wait ready --no-bots --timeout 2)"
assert_eq "--no-bots waited through the change request" "2" "$(cat "$POLL_COUNT")"
set_prs "$(pr reviews='[]' ready="$(ago 3600)")"
assert_eq "a bot with nothing after the grace period is silent" "silent" "$(bot greptile-apps)"
assert_eq "silent bots don't hold the PR" "ready" "$(state)"
assert_eq "--bot-grace sets the grace period" "pending" \
  "$(run --bot-grace 7200 | tr '|' '\n' | sed -n 's/^  bot: greptile-apps //p')"

# What keeps the PR on the author's side.
set_prs "$(pr)"
threads '[[true, "author"], [false, "author"], [false, "me"]]' >"$FX/threads"
assert_eq "unresolved threads make the PR wait, and are counted" \
  "waiting|$ALL_DONE|  open_threads: 2|  changes_requested: none|  answered_threads: 0|  mergeable: MERGEABLE|exit=0" "$(run)"
threads '[[true, "me"], [true, "coderabbitai"]]' >"$FX/threads"
assert_eq "resolved threads don't hold the PR" "ready" "$(state)"
threads '[[false, "author"], [false, "author"], [true, "me"]]' >"$FX/threads"
assert_eq "when the author has the last word in every open thread, a reviewer owes a reply" \
  "reply_needed" "$(state)"
set_prs "$(pr changes='["alice"]')"
assert_eq "--wait ready returns when a reviewer owes a reply" "reply_needed" "$(state --wait ready)"
set_prs "$(pr)"
threads '[[false, "author"], [false, "coderabbitai"]]' >"$FX/threads"
assert_eq "a thread the author hasn't answered keeps it the author's turn" "waiting" "$(state)"
threads '[[false, "author", "Fixed in abc1234."], [false, "author", "**Not changed:** out of scope."], [false, "author", "Not changing this one."]]' >"$FX/threads"
assert_eq "when the author closed every open thread with a reply form, only resolving them is left" \
  "resolve_needed|$ALL_DONE|  open_threads: 3|  changes_requested: none|  answered_threads: 3|  mergeable: MERGEABLE|exit=0" "$(run)"
assert_eq "--wait ready keeps waiting while the author resolves answered threads" "timeout" "$(state --wait ready --timeout 0)"
assert_eq "--wait bots returns when only resolving is left" "resolve_needed" "$(state --wait bots)"
threads '[[false, "author", "accepted as is. Fixed in abc1234."], [false, "author", "  Suggested change not used; I moved the check."]]' >"$FX/threads"
assert_eq "reply forms match whatever their case and leading space" "resolve_needed" "$(state)"
# shellcheck disable=SC2016 # the backticks are the reply's Markdown.
threads '[[false, "author", "Added the null check. Fixed in abc1234.\n\n_written by Claude_"], [false, "author", "Moved it. Fixed in `abc1234`."]]' >"$FX/threads"
assert_eq "a reply that ends with Fixed in <sha>, before or without a signature, closes the thread" "resolve_needed" "$(state)"
threads '[[false, "author", "Fixed in abc1234."], [false, "author", "Should this cover AOs too?"]]' >"$FX/threads"
assert_eq "one author reply that doesn't close its thread means a reviewer owes a reply" \
  "reply_needed|$ALL_DONE|  open_threads: 2|  changes_requested: none|  answered_threads: 1|  mergeable: MERGEABLE|exit=0" "$(run)"
threads '[[false, "author", "I fixed in a different way."]]' >"$FX/threads"
assert_eq "a reply form in the middle of a comment doesn't close the thread" "reply_needed" "$(state)"
threads '[[false, "author", "Fixed index handling in the loop."]]' >"$FX/threads"
assert_eq "a word that only starts like a reply form doesn't close the thread" "reply_needed" "$(state)"
threads '[[false, "author", "Accepted, but which name do you prefer?"], [false, "author", "Fixed in abc1234. Should AOs get it too?"]]' >"$FX/threads"
assert_eq "a reply form that goes on to ask something doesn't close the thread" "reply_needed" "$(state)"
threads '[[false, "author", "Accepted in part: kept the old name. @me, this may not cover AOs. Fixed in abc1234."]]' >"$FX/threads"
assert_eq "a closing reply that @-mentions someone hands the thread to them" "reply_needed" "$(state)"
threads '[[false, "author", "Fixed in abc1234: @acme/api and foo@example.com now agree."]]' >"$FX/threads"
assert_eq "package scopes and email addresses aren't mentions" "resolve_needed" "$(state)"
threads '[[false, "me", "Fixed in abc1234."], [false, "author", "Fixed in abc1234."]]' >"$FX/threads"
assert_eq "only the author's closing replies count as answered" \
  "waiting|$ALL_DONE|  open_threads: 2|  changes_requested: none|  answered_threads: 1|  mergeable: MERGEABLE|exit=0" "$(run)"
threads '[[false, "author"]]' >"$FX/threads"
set_prs "$(pr mergeable=CONFLICTING)"
assert_eq "a reviewer's owed reply comes before merge conflicts" \
  "reply_needed|$ALL_DONE|  open_threads: 1|  changes_requested: none|  answered_threads: 0|  mergeable: CONFLICTING|exit=0" "$(run)"
threads '[[false, "author", "Fixed in abc1234."]]' >"$FX/threads"
assert_eq "merge conflicts come before resolving answered threads" "waiting" "$(state)"
threads '[]' >"$FX/threads"
assert_eq "merge conflicts hold a PR that would otherwise be ready" "waiting" "$(state)"
set_prs "$(pr mergeable=UNKNOWN)"
assert_eq "a mergeability GitHub hasn't worked out yet holds the PR" "waiting" "$(state)"
set_prs "$(pr mergeable=CONFLICTING)" "$(pr)"
assert_eq "--wait ready waits through merge conflicts" "ready" "$(state --wait ready)"
assert_eq "--wait ready polled until the conflicts were fixed" "2" "$(cat "$POLL_COUNT")"
set_prs "$(pr mergeable=UNKNOWN)" "$(pr)"
assert_eq "--wait ready waits until GitHub has worked out mergeability" "ready" "$(state --wait ready)"
assert_eq "--wait ready polled until mergeability was known" "2" "$(cat "$POLL_COUNT")"
set_prs "$(pr mergeable=CONFLICTING)"
assert_eq "--wait threads returns on a conflict with no open thread" "waiting" "$(state --wait threads --timeout 0)"
threads '[[false, "me"]]' >"$FX/threads"
assert_eq "--wait threads keeps waiting while a thread is open" "timeout" "$(state --wait threads --timeout 0)"
set_prs "$(pr)"
threads '[]' >"$FX/threads.2"
assert_eq "--wait threads returns ready once the last thread is closed" "ready 2" \
  "$(state --wait threads) $(cat "$POLL_COUNT")"
rm "$FX/threads.2"
threads '[]' >"$FX/threads"
set_prs "$(pr reviews='[]')"
assert_eq "--wait threads waits for the bots though no thread is open" "timeout" "$(state --wait threads --timeout 0)"
set_prs "$(pr isDraft=true)"
assert_eq "--wait threads waits through a draft though no thread is open" "timeout" "$(state --wait threads --timeout 0)"
set_prs "$(pr)"
threads '[]' >"$FX/threads"
set_prs "$(pr changes='["alice"]')"
assert_eq "a review requesting changes makes the PR wait" \
  "waiting|$ALL_DONE|  open_threads: 0|  changes_requested: alice|  answered_threads: 0|  mergeable: MERGEABLE|exit=0" "$(run)"
set_prs "$(pr old_changes='["alice"]')"
assert_eq "a change request on an older commit is answered by the push since" \
  "ready|$ALL_DONE|  open_threads: 0|  changes_requested: none|  answered_threads: 0|  mergeable: MERGEABLE|exit=0" "$(run)"
set_prs "$(pr reviewers=150)"
assert_eq "a reviewer list too long to read in full is a failed read, not ready" "|exit=1" "$(run)"
set_prs "$(pr)"
: >"$CALL_LOG"
threads '[[false, "author", "Fixed in abc1234."]]' >"$FX/threads"
run >/dev/null
# gh's own --jq runs Go's regexp, which rejects syntax jq accepts, so the
# thread filter must run in jq, the engine these tests use.
assert_eq "the thread pages are read raw and filtered by jq, not gh's --jq" "" \
  "$(grep reviewThreads "$CALL_LOG" | grep -e '--jq' || true)"
# The fake answers with every field, asked for or not.
assert_eq "the PR query asks for the login of a description edit's editor" "yes" \
  "$(grep -Eq 'editor[[:space:]]*\{([^}]*[[:space:]])?login[[:space:]}]' "$CALL_LOG" && echo yes)"
echo '{"errors": [{"message": "Something went wrong"}]}' >"$FX/threads"
assert_eq "an unreadable thread page is a failed read, not an empty thread list" "|exit=1" "$(run)"
threads '[]' >"$FX/threads"

# Waiting.
set_prs "$(pr reviews='[]')" "$(pr reviews='[]')" "$(pr)"
assert_eq "--wait bots returns once the bots are done" "ready" "$(state --wait bots)"
assert_eq "--wait bots polled until then" "3" "$(cat "$POLL_COUNT")"
threads '[[false, "me"]]' >"$FX/threads"
set_prs "$(pr reviews='[]')" "$(pr)"
assert_eq "--wait bots returns on waiting too" "waiting" "$(state --wait bots)"
threads '[]' >"$FX/threads"
set_prs "$(pr isDraft=true)" "$(pr changes='["alice"]')" "$(pr)"
assert_eq "--wait ready waits through draft and waiting" "ready" "$(state --wait ready)"
assert_eq "--wait ready polled until ready" "3" "$(cat "$POLL_COUNT")"
threads '[[false, "me"]]' >"$FX/threads.2"
for bots in "" --no-bots; do
  set_prs "$(pr reviews='[]' changes='["alice"]')"
  # shellcheck disable=SC2086 # An empty $bots must add no argument.
  assert_eq "--stop-on-open-threads returns at the poll that finds an open thread ${bots:-(bots pending)}" \
    "threads_open 2" "$(state --wait ready --stop-on-open-threads $bots) $(cat "$POLL_COUNT")"
done
set_prs "$(pr changes='["alice"]')"
assert_eq "without it, --wait ready waits on open threads" "timeout" "$(rm "$FX/threads.2"; threads '[[false, "me"]]' >"$FX/threads"; state --wait ready --timeout 0)"
threads '[]' >"$FX/threads"
set_prs "$(pr changes='["alice"]')" "$(pr)"
assert_eq "--stop-on-open-threads still waits for ready when no thread is open" "ready" "$(state --wait ready --stop-on-open-threads)"
set_prs "$(pr)" "$(pr head="$OTHER")"
assert_eq "--head-not holds a ready PR until the head moves" "ready" "$(state --wait ready --head-not "$HEAD")"
assert_eq "--head-not polled until the head moved" "2" "$(cat "$POLL_COUNT")"
# edit <time> [editor as JSON]: a description edit, by a named person unless told otherwise.
AUTHOR='{"__typename": "User", "login": "author"}'
edit() { jq -n --arg t "$1" --argjson e "${2:-$AUTHOR}" '[{editedAt: $t, editor: $e}]'; }
USER_EDIT="$(edit "$LATER")"
BOT_EDIT="$(edit "$LATER" '{"__typename": "Bot", "login": "coderabbitai"}')"
CODE="❌" DESCRIPTION="❌\\n<!-- pr-local-test:description-only -->"
released() { run --wait ready --head-not "$HEAD" "$@" | tr '|' '\n' | sed -n '1p;s/^  released_by: //p' | tr '\n' ' '; }
tests "[[\"me\", \"$BEFORE\", \"$DESCRIPTION\", \"$HEAD\"]]"
set_prs "$(pr edits="$BOT_EDIT")" "$(pr edits="$USER_EDIT")"
assert_eq "a description-only failure is released by a person's edit, not a bot's" "ready edit $BEFORE " "$(released)"
assert_eq "it was polled until the person's edit" "2" "$(cat "$POLL_COUNT")"
set_prs "$(pr edits="$(edit "$LATER" null)")"
assert_eq "an edit with no editor doesn't release it" "timeout none " "$(released --timeout 0)"
set_prs "$(pr edits="$(edit "$LATER" '{"__typename": "User", "login": ""}')")"
assert_eq "nor does one by a user GitHub doesn't name" "timeout none " "$(released --timeout 0)"
tests "[[\"me\", \"$(ago 60)\", \"$DESCRIPTION\", \"$HEAD\"]]"
set_prs "$(pr edits="$USER_EDIT")"
assert_eq "an edit from before the failure doesn't release it" "timeout none " "$(released --timeout 0)"
tests "[[\"me\", \"$BEFORE\", \"$CODE\", \"$HEAD\"]]"
assert_eq "a failure that needs code isn't released by an edit" "timeout none " "$(released --timeout 0)"

# What a codeowner posts during one wait counts from the next poll.
NEWER="$(ago 400)"
newer() { tests "[[\"me\", \"$BEFORE\", \"$CODE\", \"$HEAD\"], [\"alice\", \"$NEWER\", \"$1\", \"$HEAD\"]]"; mv "$FX/pulls-reviews" "$FX/pulls-reviews.2"; }
newer "$DESCRIPTION"
tests "[[\"me\", \"$BEFORE\", \"$CODE\", \"$HEAD\"]]"
set_prs "$(pr edits="$USER_EDIT")"
assert_eq "an edit releases the wait once a newer failure asks only for one" "ready edit $NEWER " "$(released)"
assert_eq "it did so at the poll that read the newer failure" "2" "$(cat "$POLL_COUNT")"
EARLY_EDIT="$(edit "$(ago 500)")"
set_prs "$(pr edits="$EARLY_EDIT")" "$(pr edits="$EARLY_EDIT")" "$(pr edits="$USER_EDIT")"
assert_eq "an edit from between the two failures doesn't" "ready edit $NEWER 3" "$(released)$(cat "$POLL_COUNT")"
newer "✅"
tests "[[\"me\", \"$BEFORE\", \"$CODE\", \"$HEAD\"]]"
set_prs "$(pr)"
assert_eq "a pass posted during the wait releases it" "ready pass 2" "$(released)$(cat "$POLL_COUNT")"
rm "$FX/pulls-reviews.2"
pull "$WAIVER"
mv "$FX/pull" "$FX/pull.2"
pull
label_adds "[[\"alice\", \"$NEWER\"]]"
set_prs "$(pr)"
assert_eq "a waiver added during the wait releases it" "ready waiver 2" "$(released)$(cat "$POLL_COUNT")"
rm "$FX/pull.2"
label_adds '[]'
T1="2026-11-01T00:00:00Z" T2="2026-11-02T00:00:00Z" T3="2026-11-03T00:00:00Z"
held() { state --wait ready --head-not "$HEAD" --timeout 0; }
set_prs "$(pr)"
tests "[[\"me\", \"$T1\", \"❌\", \"$HEAD\"]]"
assert_eq "--head-not holds while the failed test stands" "timeout" "$(held)"
pull "$WAIVER"
label_adds "[[\"alice\", \"$T2\"]]"
assert_eq "--head-not is released by a codeowner's waiver" "ready" "$(held)"
label_adds "[[\"alice\", \"$T2\"], [\"bob\", \"$T3\"]]"
assert_eq "--head-not isn't released when someone else added the label last" "timeout" "$(held)"
echo FAIL >"$FX/issues-events"
assert_eq "a waiver that can't be read is a failed read" "|exit=1" "$(run --wait ready --head-not "$HEAD")"
label_adds '[]'
pull
tests "[[\"me\", \"$T1\", \"❌\", \"$HEAD\"], [\"alice\", \"$T2\", \"✅\", \"$HEAD\"]]"
assert_eq "--head-not is released by another codeowner's later pass" "ready" "$(held)"
tests "[[\"me\", \"$T1\", \"❌\", \"$HEAD\"], [\"alice\", \"$T2\", \"✅\", \"$OTHER\"]]"
assert_eq "--head-not isn't released by a pass at another commit" "timeout" "$(held)"
tests "[[\"alice\", \"$T1\", \"✅\", \"$HEAD\"], [\"me\", \"$T1\", \"❌\", \"$HEAD\"]]"
assert_eq "of two tests in the same second, the one GitHub lists last counts: a failure" "timeout" "$(held)"
tests "[[\"alice\", \"$T1\", \"❌\", \"$HEAD\"], [\"me\", \"$T1\", \"✅\", \"$HEAD\"]]"
assert_eq "of two tests in the same second, the one GitHub lists last counts: a pass" "ready" "$(held)"
tests "[[\"me\", \"$T2\", \"❌\", \"$HEAD\"]]"
mv "$FX/pulls-reviews" "$FX/pulls-reviews.page2"
tests "[[\"alice\", \"$T1\", \"✅\", \"$HEAD\"]]"
assert_eq "a failure on the second page of reviews outdates a pass on the first" "timeout" "$(held)"
rm "$FX/pulls-reviews.page2"
tests '[]'
set_prs "$(pr changes='["alice"]')" "$(pr state='"MERGED"')"
assert_eq "--wait ready returns on merged" "merged" "$(state --wait ready)"
set_prs "$(pr changes='["alice"]' updated="$(ago 7200)")"
assert_eq "--wait returns idle when nothing changed for --idle seconds" "idle" "$(state --wait ready --idle 0)"
set_prs "$(pr changes='["alice"]')"
assert_eq "--timeout ends a wait that found nothing" "timeout" "$(state --wait ready --timeout 0)"
set_prs "$(pr changes='["alice"]' updated="$(ago 7200)")"
assert_eq "--idle-since keeps the idle clock running across short calls" \
  "idle" "$(state --wait ready --timeout 0 --idle 3600 --idle-since "$(ago 5400)")"
set_prs "$(pr changes='["alice"]' updated="$(ago 1800)")"
assert_eq "--idle-since still restarts on newer activity" \
  "timeout" "$(state --wait ready --timeout 0 --idle 3600 --idle-since "$(ago 5400)")"
set_prs "FAIL" "$(pr)"
assert_eq "one failed read is retried" "ready" "$(state --wait ready)"
set_prs "FAIL"
assert_eq "five failed reads in a row exit 1" "|exit=1" "$(run --wait ready)"
set_prs "FAIL"
assert_eq "a failed single read exits 1" "|exit=1" "$(run)"

# Checkpoints.
jq -n --arg h "$HEAD" --arg o "$OTHER" '[
  {user: {login: "me"}, created_at: "2026-11-01T00:00:00Z", original_commit_id: $o, body: "x\n<!-- pr-review-inline -->\n_w_"},
  {user: {login: "me"}, created_at: "2026-11-03T00:00:00Z", original_commit_id: $h, body: "x\n<!-- pr-review-inline-incomplete -->\n_w_"},
  {user: {login: "bob"}, created_at: "2026-11-04T00:00:00Z", original_commit_id: $h, body: "<!-- pr-review-inline -->"}]' >"$FX/pulls-comments"
echo '[]' >"$FX/issues-comments"
jq -n --arg h "$HEAD" '[
  {id: 2, user: {login: "me"}, submitted_at: "2026-11-02T00:00:00Z", commit_id: $h, body: "❌ **Needs changes**\n<!-- pr-local-test -->"},
  {id: 1, user: {login: "me"}, submitted_at: "2026-11-01T00:00:00Z", commit_id: $h, body: "✅ ok\n<!-- pr-local-test -->"},
  {id: 5, user: {login: "me"}, submitted_at: "2026-11-05T00:00:00Z", commit_id: $h, body: ""},
  {id: 6, user: {login: "bob"}, submitted_at: "2026-11-06T00:00:00Z", commit_id: $h, body: "✅\n<!-- pr-local-test -->"}]' >"$FX/pulls-reviews"
assert_eq "checkpoints: newest complete inline run and newest local test of mine" \
  "inline_reviewed: $OTHER 2026-11-01T00:00:00Z findings|local_tested: $HEAD fail 2026-11-02T00:00:00Z code|latest_test: $HEAD fail 2026-11-02T00:00:00Z code me|test_waived: none|exit=0" \
  "$(bash "$watch" --repo Org/repo --pr 7 --checkpoints 2>/dev/null | tr '\n' '|')exit=$?"
jq -n --arg h "$HEAD" '[{id: 3, user: {login: "me"}, submitted_at: "2026-11-03T00:00:00Z", commit_id: $h,
  body: "❌ **Needs changes before approval:** description\n\n**Description mismatch:** x\n<!-- pr-local-test:description-only -->\n<!-- pr-local-test -->"}]' >"$FX/pulls-reviews"
echo FAIL >"$FX/reviews-comments"
assert_eq "checkpoints: a fail marked description-only needs a description edit, whatever its line comments" \
  "local_tested: $HEAD fail 2026-11-03T00:00:00Z description" \
  "$(bash "$watch" --repo Org/repo --pr 7 --checkpoints 2>/dev/null | sed -n 2p)"
jq -n --arg h "$HEAD" '[{id: 3, user: {login: "me"}, submitted_at: "2026-11-03T00:00:00Z", commit_id: $h,
  body: "❌ **Needs changes before approval:** a failed check\n\n**Description mismatch:** x\n<!-- pr-local-test -->"}]' >"$FX/pulls-reviews"
assert_eq "checkpoints: a fail with a description mismatch but no description-only marker needs code" \
  "local_tested: $HEAD fail 2026-11-03T00:00:00Z code" \
  "$(bash "$watch" --repo Org/repo --pr 7 --checkpoints 2>/dev/null | sed -n 2p)"
echo '[]' >"$FX/pulls-reviews"
echo '[]' >"$FX/pulls-comments"
assert_eq "checkpoints: none when there are no runs" "inline_reviewed: none|local_tested: none|latest_test: none|test_waived: none|exit=0" \
  "$(bash "$watch" --repo Org/repo --pr 7 --checkpoints 2>/dev/null | tr '\n' '|')exit=$?"
jq -n --arg h "$HEAD" '[{user: {login: "me"}, created_at: "2026-11-09T00:00:00Z",
  body: ("**pr-review-inline found no issues** at commit `" + $h + "`.\n\n<!-- pr-review-inline -->")}]' >"$FX/issues-comments"
assert_eq "checkpoints: a clean-review comment counts, with the commit it names" \
  "inline_reviewed: $HEAD 2026-11-09T00:00:00Z clean" \
  "$(bash "$watch" --repo Org/repo --pr 7 --checkpoints 2>/dev/null | head -1)"
jq '.[0].body |= sub("<!-- pr-review-inline -->"; "<!-- pr-review-inline:open-threads -->\n<!-- pr-review-inline -->")' \
  "$FX/issues-comments" >"$FX/issues-comments.open"
cp "$FX/issues-comments" "$FX/issues-comments.clean"
mv "$FX/issues-comments.open" "$FX/issues-comments"
assert_eq "checkpoints: a clean review that left threads unresolved still has something to check" \
  "inline_reviewed: $HEAD 2026-11-09T00:00:00Z findings" \
  "$(bash "$watch" --repo Org/repo --pr 7 --checkpoints 2>/dev/null | head -1)"
mv "$FX/issues-comments.clean" "$FX/issues-comments"
# Both kinds at the same commit: the newer one says whether anything is left to check.
for order in "08 clean" "10 findings"; do
  jq -n --arg h "$HEAD" --arg at "2026-11-${order% *}T00:00:00Z" '[{user: {login: "me"}, created_at: $at,
    original_commit_id: $h, body: "x\n<!-- pr-review-inline -->"}]' >"$FX/pulls-comments"
  assert_eq "checkpoints: a newer run at the same commit decides the result (${order#* })" "${order#* }" \
    "$(bash "$watch" --repo Org/repo --pr 7 --checkpoints 2>/dev/null | sed -n '1s/.* //p')"
done
# Someone else's comment after a clean review was never checked, even once its thread is resolved.
# The clean review that follows the recheck is newer, so the recheck doesn't repeat.
for order in "08 clean" "09 findings" "10 findings"; do
  jq -n --arg h "$HEAD" --arg at "2026-11-${order% *}T00:00:00Z" '[{user: {login: "bob"}, created_at: $at,
    original_commit_id: $h, body: "still broken"}]' >"$FX/pulls-comments"
  assert_eq "checkpoints: a clean review stands only while every inline comment is older (${order})" \
    "inline_reviewed: $HEAD 2026-11-09T00:00:00Z ${order#* }" \
    "$(bash "$watch" --repo Org/repo --pr 7 --checkpoints 2>/dev/null | head -1)"
done
echo '[]' >"$FX/pulls-comments"
echo 404 >"$FX/issues-comments"
assert_eq "checkpoints: a repository without Issues reads as no clean-review comments" \
  "inline_reviewed: none|exit=0" \
  "$(bash "$watch" --repo Org/repo --pr 7 --checkpoints 2>/dev/null | head -1 | tr '\n' '|')exit=$?"
echo FAIL >"$FX/issues-comments"
assert_eq "checkpoints: any other failed conversation-comment read exits 1" "1" \
  "$(bash "$watch" --repo Org/repo --pr 7 --checkpoints >/dev/null 2>&1; echo $?)"
echo '[]' >"$FX/issues-comments"
checkpoint() { bash "$watch" --repo Org/repo --pr 7 --checkpoints 2>/dev/null | sed -n "s/^$1: //p"; }
tests "[[\"me\", \"$T1\", \"✅\", \"$HEAD\"], [\"Alice\", \"$T2\", \"❌\", \"$HEAD\"], [\"bob\", \"$T3\", \"✅\", \"$HEAD\"], [\"author\", \"$T3\", \"✅\", \"$HEAD\"]]"
assert_eq "checkpoints: my own newest test" "$HEAD pass $T1 code" "$(checkpoint local_tested)"
assert_eq "checkpoints: the latest test is another codeowner's, not the author's or anyone else's" \
  "$HEAD fail $T2 code Alice" "$(checkpoint latest_test)"
label_adds "[[\"alice\", \"$T3\"]]"
assert_eq "checkpoints: no waiver once the label is off" "none" "$(checkpoint test_waived)"
pull "$WAIVER"
assert_eq "checkpoints: a codeowner's waiver after the latest test" "alice $T3" "$(checkpoint test_waived)"
label_adds "[[\"alice\", \"$T2\"]]"
assert_eq "checkpoints: a waiver no later than the latest test doesn't count" "none" "$(checkpoint test_waived)"
label_adds "[[\"bob\", \"2026-11-04T00:00:00Z\"]]"
mv "$FX/issues-events" "$FX/issues-events.page2"
label_adds "[[\"alice\", \"$T3\"]]"
assert_eq "checkpoints: someone else's later add, on the second page of events, undoes a waiver" "none" "$(checkpoint test_waived)"
rm "$FX/issues-events.page2"
label_adds "[[\"author\", \"$T3\"]]"
assert_eq "checkpoints: the author can't waive the test, even as a codeowner" "none" "$(checkpoint test_waived)"
label_adds "[[\"carol\", \"$T3\"]]"
assert_eq "checkpoints: a name in a CODEOWNERS comment is no codeowner" "none" "$(checkpoint test_waived)"
echo '* @Org/team' >"$tmp_dir/team"
# In a checkout whose own CODEOWNERS adds @mallory, and which has a tag named origin/main
# holding that list, only the list fetched from main counts.
repo_dir="$tmp_dir/repo"
git init -q "$repo_dir" && mkdir "$repo_dir/.github" && echo '* @alice' >"$repo_dir/.github/CODEOWNERS"
(
  cd "$repo_dir" && git add . && git -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -qm base &&
    git update-ref refs/remotes/origin/main HEAD && echo '* @alice @mallory' >.github/CODEOWNERS &&
    git -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -qam pr && git tag origin/main
) || exit 1
from_repo() { (cd "$repo_dir" && unset REVIEW_WATCH_CODEOWNERS && "$@"); }
tests "[[\"alice\", \"$T1\", \"❌\", \"$HEAD\"], [\"mallory\", \"$T2\", \"✅\", \"$HEAD\"]]"
label_adds "[[\"mallory\", \"$T3\"]]"
set_prs "$(pr)"
assert_eq "a codeowner only the checkout names can't pass or waive the test" "timeout" "$(from_repo held)"
assert_eq "checkpoints: nor does their test count" "$HEAD fail $T1 code alice" "$(from_repo checkpoint latest_test)"
tests "[[\"alice\", \"$T1\", \"❌\", \"$HEAD\"], [\"alice\", \"$T2\", \"✅\", \"$HEAD\"]]"
assert_eq "a codeowner origin/main names can" "ready" "$(from_repo held)"
tests "[[\"alice\", \"$T1\", \"✅\", \"$HEAD\"], [\"me\", \"$T2\", \"❌\", \"$HEAD\"]]"
assert_eq "my own later failure holds my run even when I'm no codeowner" "timeout" "$(from_repo held)"
assert_eq "checkpoints: and is the latest test" "$HEAD fail $T2 code me" "$(from_repo checkpoint latest_test)"
git -C "$repo_dir" update-ref -d refs/remotes/origin/main
assert_eq "without origin/main the codeowners can't be read" "|exit=1" "$(from_repo run --checkpoints)"
assert_eq "checkpoints: a team in CODEOWNERS exits 1" "1" \
  "$(REVIEW_WATCH_CODEOWNERS="$tmp_dir/team" bash "$watch" --repo Org/repo --pr 7 --checkpoints >/dev/null 2>&1; echo $?)"
pull
echo FAIL >"$FX/pulls-reviews"
assert_eq "checkpoints: a failed read exits 1" "1" \
  "$(bash "$watch" --repo Org/repo --pr 7 --checkpoints >/dev/null 2>&1; echo $?)"

# Usage errors.
assert_eq "--wait takes bots, threads or ready" "2" "$(bash "$watch" --repo Org/repo --pr 7 --wait ci >/dev/null 2>&1; echo $?)"
assert_eq "--head-not needs --wait ready" "2" "$(bash "$watch" --repo Org/repo --pr 7 --head-not "$HEAD" >/dev/null 2>&1; echo $?)"
assert_eq "--stop-on-open-threads needs --wait ready" "2" "$(bash "$watch" --repo Org/repo --pr 7 --wait bots --stop-on-open-threads >/dev/null 2>&1; echo $?)"
assert_eq "--no-bots doesn't go with --checkpoints" "2" "$(bash "$watch" --repo Org/repo --pr 7 --checkpoints --no-bots >/dev/null 2>&1; echo $?)"
assert_eq "--idle-since takes a UTC time" "2" "$(bash "$watch" --repo Org/repo --pr 7 --wait ready --idle-since yesterday >/dev/null 2>&1; echo $?)"
assert_eq "--head-not takes a full SHA" "2" "$(bash "$watch" --repo Org/repo --pr 7 --wait ready --head-not abc >/dev/null 2>&1; echo $?)"
assert_eq "--repo must be owner/name" "2" "$(bash "$watch" --repo 'a;b' --pr 7 >/dev/null 2>&1; echo $?)"

# The script only reads.
assert_eq "no call ever writes to GitHub" "" "$(grep -E -- '(-X|--method|--input|POST|PATCH|DELETE)' "$CALL_LOG" || true)"

if [ "$failures" -gt 0 ]; then
  echo "${failures} review-watch test(s) failed"
  exit 1
fi
echo "All review-watch tests passed"
