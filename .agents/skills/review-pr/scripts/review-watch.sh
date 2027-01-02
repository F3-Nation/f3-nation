#!/usr/bin/env bash
# Reports where an open pull request stands for its reviewer, and can wait in the
# shell until it is the reviewer's turn. It only reads from GitHub.
#
#   review-watch.sh --repo <owner/name> --pr <number>
#                   [--wait bots | --wait threads | --wait ready [--head-not <sha>] [--stop-on-open-threads]]
#                   [--no-bots] [--interval <seconds>] [--idle <seconds>] [--idle-since <time>]
#                   [--timeout <seconds>] [--bot-grace <seconds>]
#   review-watch.sh --repo <owner/name> --pr <number> --checkpoints
#
# The first line of stdout is the state. Each line after it, indented by two
# spaces, is a `<key>: <value>` detail; the last is `as_of: <UTC time>`.
#
# States, checked in this order:
#
#   merged        the PR was merged
#   closed        the PR was closed without merging
#   threads_open  only with --stop-on-open-threads: a review thread is unresolved
#   draft         the PR is a draft, which the review bots skip
#   bots_pending  a bot has not finished within its grace period, or CodeRabbit's
#                 current-head check is still running
#   reply_needed  every unresolved review thread ends with a comment from the PR's
#                 author, and at least one of those comments doesn't close the
#                 thread (below), so the author is waiting on a reviewer's answer
#   waiting       the PR has merge conflicts, which only the author can fix, or
#                 GitHub hasn't worked out yet whether it has any
#   resolve_needed every unresolved review thread ends with the author's closing
#                 comment: the author has answered all of them, and only
#                 resolving them is left, which is the author's turn
#   waiting       it is the author's turn: a review thread is unresolved, someone
#                 requested changes on the head commit (a push since then answers
#                 it), or the head is --head-not's and nothing has released it
#                 (below)
#   ready         none of the above: it is the reviewer's turn to test
#   idle          --wait gave up: nothing changed on the PR for --idle seconds
#   timeout       --wait reached --timeout before anything else
#
# A comment closes its thread when it asks nothing (has no `?`, and @-mentions
# nobody, which is how address-pr-comments hands a fix it isn't sure of back to
# a reviewer) and either opens with `Accepted`, `Suggested change not used`,
# `Not changed`, `Not changing` or `Fixed in`, or ends with `Fixed in <sha>` (a
# closing `_written by …_` signature aside), the shapes address-pr-comments'
# replies take.
#
# Details: `head:` the head commit, `updated_at:` the PR's last update,
# `ready_at:` when the PR was last marked ready (its creation time if it never
# was a draft), one `bot: <login> <status>` per review bot, `open_threads:`,
# `changes_requested:` (logins, or `none`), `answered_threads:` (open threads
# whose last comment is the author's closing reply, still theirs to resolve)
# and `mergeable:` (GitHub's MERGEABLE, CONFLICTING or UNKNOWN; CONFLICTING
# and UNKNOWN hold the PR). With --head-not there is also `released_by:`, what
# lets that commit through, read afresh on every poll: `pass` (latest_test, below,
# passed at it), `waiver` (test_waived names someone), `edit <time>` (latest_test
# is a failure at it from <time> that asks only for a description fix, and an edit
# GitHub credits to a named user came since) or `none`. A PR with more change-requesting
# reviewers than one read returns is treated as unreadable (exit 1), so a
# request beyond them can't pass unseen.
#
# A bot's status is `done` (it reviewed after ready_at), `pending`, `skipped`
# (the PR has a label that turns it off, the bot never reviews the PR's author,
# or the caller passed --no-bots) or `silent` (still nothing after
# --bot-grace seconds, default 1800, so it is treated as not running). Each bot
# says it has finished in its own way:
#
#   coderabbitai      a review, or its CodeRabbit check run completing. Its first
#                     conversation comment is posted while it is still working.
#                     While its check run on the head commit is still running,
#                     it is pending, whatever it reviewed before and however
#                     long ago the PR was marked ready.
#   greptile-apps     a review, or its summary comment (marked greptile_summary),
#                     which it posts when done. Its other comments don't count.
#                     .greptile/config.json excludes Renovate, so it is skipped
#                     on a PR by `renovate`.
#   qodo-code-review  a review, or its "Code Review by Qodo" comment. Its "PR
#                     Summary" comment comes first.
#
# --no-bots marks every bot skipped, for a PR whose bot reviews the caller
# doesn't wait for. --wait bots returns on any state but draft and bots_pending. --wait ready
# returns on merged, closed, reply_needed or ready, and waits through
# resolve_needed like waiting. --wait threads returns like --wait ready, and
# also on waiting when open_threads is 0, so a merge conflict or a change
# request doesn't hold it; it still waits through draft and bots_pending. With
# --stop-on-open-threads, for a PR whose author never resolves threads (a
# bot's), --wait ready also returns on threads_open, even while bots are
# pending. Every --wait polls every --interval seconds
# (default 120) and return `idle` once the PR's last update (a push, comment,
# review or label) and the start of the wait are both more than --idle seconds
# (default 259200, three days) ago. --timeout (default: none) ends a wait sooner,
# for a caller that can't keep one command running for days and calls again;
# such a caller passes the first call's start as --idle-since (a UTC time), so
# the idle clock runs across its calls. Reading GitHub five polls running fails
# with exit 1.
#
# --checkpoints reads, instead, the signed-in account's newest review-skill runs
# on the PR, from their hidden markers, and prints
#
#   inline_reviewed: <sha> <time> <result> | none
#                                            newest complete pr-review-inline run;
#                                            result is `findings` when it left
#                                            comments, its clean-review comment
#                                            is marked open-threads (threads it
#                                            found unresolved, which still need
#                                            checking), or anyone has posted an
#                                            inline comment since, even one in a
#                                            thread already resolved; else `clean`
#   local_tested: <sha> <verdict> <time> <needs> | none
#                                            newest pr-local-test review; verdict
#                                            is pass, fail or hold (✅ ❌ ⏸️), and
#                                            needs is `description` when the
#                                            review carries pr-local-test's
#                                            description-only marker (its only
#                                            blocker is the description), else
#                                            `code`
#   latest_test: <sha> <verdict> <time> <needs> <login> | none
#                                            the same, for the newest one by this
#                                            account or any codeowner but the
#                                            PR's author
#   test_waived: <login> <time> | none       who waived the test: the PR has the
#                                            `local test: not needed` label, and
#                                            its newest add is by a codeowner
#                                            other than the author and later than
#                                            latest_test
#
# Codeowners are the @handles in .github/CODEOWNERS, as pr-triage.sh reads them,
# taken from origin/main as the current folder's repository last fetched it: the
# files checked out there may be a pull request's, whose author must not choose
# who can waive its test. $REVIEW_WATCH_CODEOWNERS names a file to read instead.
#
# Exit status: 0 with a state on stdout, 1 when GitHub or the codeowners can't be
# read, 2 on a usage error. Needs gh (signed in) and jq.
set -euo pipefail

usage_error() {
  printf 'review-watch: %s\n' "$*" >&2
  exit 2
}

repo="" pr="" mode="once" head_not="" interval=120 idle=259200 idle_since="" timeout="" grace=1800 no_bots=false stop_on_open=false
while [ $# -gt 0 ]; do
  case "$1" in
    --repo | --pr | --wait | --head-not | --interval | --idle | --idle-since | --timeout | --bot-grace)
      [ $# -ge 2 ] || usage_error "$1 needs a value"
      case "$1" in
        --repo) repo="$2" ;;
        --pr) pr="$2" ;;
        --wait)
          case "$2" in bots | ready | threads) mode="wait-$2" ;; *) usage_error "--wait must be bots, threads or ready" ;; esac
          ;;
        --head-not) head_not="$2" ;;
        --interval) interval="$2" ;;
        --idle) idle="$2" ;;
        --idle-since) idle_since="$2" ;;
        --timeout) timeout="$2" ;;
        --bot-grace) grace="$2" ;;
      esac
      shift 2
      ;;
    --checkpoints) mode="checkpoints"; shift ;;
    --no-bots) no_bots=true; shift ;;
    --stop-on-open-threads) stop_on_open=true; shift ;;
    *) usage_error "unknown argument: $1" ;;
  esac
done

[[ "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || usage_error "--repo must be owner/name"
[[ "$pr" =~ ^[1-9][0-9]*$ ]] || usage_error "--pr must be a PR number"
[ -z "$head_not" ] || [[ "$head_not" =~ ^[0-9a-f]{40}$ ]] || usage_error "--head-not must be a full commit SHA"
[ -z "$head_not" ] || [ "$mode" = wait-ready ] || usage_error "--head-not goes with --wait ready"
[ "$stop_on_open" = false ] || [ "$mode" = wait-ready ] || usage_error "--stop-on-open-threads goes with --wait ready"
[ "$no_bots" = false ] || [ "$mode" != checkpoints ] || usage_error "--no-bots doesn't go with --checkpoints"
[ -z "$idle_since" ] || [[ "$idle_since" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] ||
  usage_error "--idle-since must look like 2026-11-30T15:04:05Z"
for n in "$interval" "$idle" "${timeout:-0}" "$grace"; do
  [[ "$n" =~ ^[0-9]+$ ]] || usage_error "--interval, --idle, --timeout and --bot-grace take whole seconds"
done
[ "$interval" -gt 0 ] || usage_error "--interval must be above 0"

owner="${repo%%/*}" name="${repo#*/}"

if [ "$mode" = checkpoints ] || [ -n "$head_not" ]; then
  me="$(gh api user --jq .login)" || { echo "review-watch: can't read the signed-in account" >&2; exit 1; }
  owners_from="${REVIEW_WATCH_CODEOWNERS:-origin/main:.github/CODEOWNERS}"
  owners="$({ if [ -n "${REVIEW_WATCH_CODEOWNERS:-}" ]; then cat "$owners_from"; else git show "refs/remotes/$owners_from"; fi; } |
    awk '{ for (i = 1; i <= NF; i++) { if ($i ~ /^#/) break; if ($i ~ /^@/) print tolower(substr($i, 2)) } }' | jq -Rsc 'split("\n") | map(select(. != "")) | unique
      | if length == 0 or any(.[]; contains("/")) then error("no handles, or a team") else . end')" ||
    { echo "review-watch: can't read each codeowner's @handle from $owners_from" >&2; exit 1; }
fi

# Prints local_tested, latest_test and test_waived, as --checkpoints describes. REST pages through
# every item, where the GraphQL lists below stop at 100. Every step returns on its own failure, for
# callers inside `if`.
read_tests() {
  local pull author tests mine latest at="" sha verdict needs login waived=""
  pull="$(gh api "repos/${repo}/pulls/${pr}")" || return 1
  author="$(jq -r '.user.login // "ghost"' <<<"$pull")" || return 1
  tests="$(gh api "repos/${repo}/pulls/${pr}/reviews" --paginate | jq -r '
    .[] | select((.body // "") | contains("<!-- pr-local-test -->"))
    | (.body | if startswith("✅") then "pass" elif startswith("❌") then "fail" else "hold" end) as $verdict
    | (.body | if contains("<!-- pr-local-test:description-only -->") then "description" else "code" end) as $needs
    | "\(.submitted_at) \(.commit_id) \($verdict) \($needs) \(.user.login // "ghost")"')" || return 1
  # Only by time: GitHub lists reviews oldest first, which settles two in the same second.
  tests="$(awk 'NF == 5' <<<"$tests" | sort -s -k1,1)" || return 1
  mine="$(awk -v me="$me" '$5 == me { last = $0 } END { print last }' <<<"$tests")" || return 1
  latest="$(jq -Rrn --arg me "$me" --arg author "$author" --argjson owners "$owners" '
    [inputs | select(. != "") | . as $line | split(" ")[4] | ascii_downcase
      | select(. != ($author | ascii_downcase) and (. == ($me | ascii_downcase) or IN($owners[]))) | $line]
    | last // ""' <<<"$tests")" || return 1
  if [ -n "$mine" ]; then
    read -r at sha verdict needs login <<<"$mine"
    printf 'local_tested: %s %s %s %s\n' "$sha" "$verdict" "$at" "$needs"
  else
    echo "local_tested: none"
  fi
  at=""
  if [ -n "$latest" ]; then
    read -r at sha verdict needs login <<<"$latest"
    printf 'latest_test: %s %s %s %s %s\n' "$sha" "$verdict" "$at" "$needs" "$login"
  else
    echo "latest_test: none"
  fi
  if [ "$(jq 'any(.labels[]?; .name == "local test: not needed")' <<<"$pull")" = true ]; then
    waived="$(gh api "repos/${repo}/issues/${pr}/events" --paginate | jq -c '.[]
      | select(.event == "labeled" and .label.name == "local test: not needed")' |
      jq -rs --arg after "$at" --arg author "$author" --argjson owners "$owners" '
        sort_by(.created_at) | last // empty | (.actor.login // "" | ascii_downcase) as $by
        | select($by != ($author | ascii_downcase) and ($by | IN($owners[])) and .created_at > $after)
        | "\(.actor.login) \(.created_at)"')" || return 1
  fi
  echo "test_waived: ${waived:-none}"
}

if [ "$mode" = checkpoints ]; then
  no_comments() { echo "review-watch: can't read ${repo}#${pr} review comments" >&2; exit 1; }
  line_comments="$(gh api "repos/${repo}/pulls/${pr}/comments" --paginate)" || no_comments
  inline="$(jq -r --arg me "$me" '
    .[] | select(.user.login == $me and .original_commit_id != null and (.body | contains("<!-- pr-review-inline -->")))
    | "\(.created_at) \(.original_commit_id) findings"' <<<"$line_comments")" || no_comments
  last_comment="$(jq -rs 'map(.[].created_at) | max // ""' <<<"$line_comments")" || no_comments
  # A clean run leaves one conversation comment naming the commit it reviewed.
  # A repository with Issues disabled (a private advisory fork) answers 404,
  # which means no such comments; any other failed read is an error.
  err_file="$(mktemp "${TMPDIR:-/tmp}/review-watch.XXXXXX")" || exit 1
  trap 'rm -f "$err_file"' EXIT
  if raw="$(gh api "repos/${repo}/issues/${pr}/comments" --paginate 2>"$err_file")"; then
    clean="$(jq -r --arg me "$me" '
      .[] | select(.user.login == $me and (.body | contains("<!-- pr-review-inline -->")))
      | "\(.created_at) \((.body | capture("at commit `(?<s>[0-9a-f]{40})`") | .s) // "") \(
          if .body | contains("<!-- pr-review-inline:open-threads -->") then "findings" else "clean" end)"' <<<"$raw")" ||
      { echo "review-watch: can't read ${repo}#${pr} conversation comments" >&2; exit 1; }
  elif grep -q 'HTTP 404' "$err_file"; then
    clean=""
  else
    echo "review-watch: can't read ${repo}#${pr} conversation comments" >&2
    exit 1
  fi
  tests="$(read_tests)" || { echo "review-watch: can't read ${repo}#${pr} tests" >&2; exit 1; }
  newest_inline="$(printf '%s\n%s\n' "$inline" "$clean" | awk 'NF == 3' | sort | tail -1)"
  if [ -n "$newest_inline" ]; then
    read -r at sha result <<<"$newest_inline"
    # The same second counts too: GitHub's times are no finer, so the run may not have seen that
    # comment. At worst this costs one recheck, whose own later time clears the tie.
    [[ -n "$last_comment" && ! "$last_comment" < "$at" ]] && result=findings
    printf 'inline_reviewed: %s %s %s\n' "$sha" "$at" "$result"
  else
    echo "inline_reviewed: none"
  fi
  printf '%s\n' "$tests"
  exit 0
fi

# shellcheck disable=SC2016 # $owner, $name and $pr are GraphQL variables.
QUERY='query($owner: String!, $name: String!, $pr: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $pr) {
      state isDraft mergeable createdAt updatedAt headRefOid author { login }
      labels(first: 50) { nodes { name } }
      timelineItems(itemTypes: [READY_FOR_REVIEW_EVENT], last: 1) { nodes { ... on ReadyForReviewEvent { createdAt } } }
      latestOpinionatedReviews(first: 100) { totalCount nodes { author { login } state commit { oid } } }
      userContentEdits(first: 20) { nodes { editedAt editor { __typename login } } }
      reviews(last: 100) { nodes { author { login } submittedAt } }
      comments(last: 50) { nodes { author { login } createdAt body } }
      commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) {
        nodes { ... on CheckRun { name status completedAt } }
      } } } } }
    }
  }
}'

# Every review thread, who commented in it last and that comment's body, across
# as many pages as the PR has.
# shellcheck disable=SC2016
THREADS='query($owner: String!, $name: String!, $pr: Int!, $endCursor: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $pr) {
    reviewThreads(first: 100, after: $endCursor) {
      nodes { isResolved comments(last: 1) { nodes { author { login } body } } }
      pageInfo { hasNextPage endCursor }
    }
  } }
}'

# Prints the state and its details from the PR JSON on stdin. $2 is a JSON array
# holding, for each unresolved thread, the login of its last commenter and
# whether that comment closes the thread (`{login, closing}`). $3 is `pass`,
# `waiver` or `none`, as released_by describes, and $4 the time after which a
# person's description edit releases --head-not's commit, empty when none can.
# shellcheck disable=SC2016 # $vars below are jq's, not the shell's.
classify() {
  jq -r --arg now "$1" --argjson grace "$grace" --argjson last "$2" --arg head_not "$head_not" \
    --argjson no_bots "$no_bots" --argjson stop_on_open "$stop_on_open" --arg released "$3" --arg edited_after "$4" '
    .data.repository.pullRequest as $p
    | ($last | length) as $open
    | ([$last[] | select(.login == $p.author.login)]) as $by_author
    | ([$by_author[] | select(.closing)] | length) as $answered
    | def epoch: sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601;
      ($p.timelineItems.nodes[0].createdAt // $p.createdAt) as $ready
      | def after: (. // "") >= $ready;
      ([$p.labels.nodes[].name]) as $labels
      | ($p.commits.nodes[0].commit.statusCheckRollup.contexts.nodes // []) as $checks
      | def reviewed($bot): any($p.reviews.nodes[]; .author.login == $bot and (.submittedAt | after));
        def commented($bot; $text): any($p.comments.nodes[];
          .author.login == $bot and (.createdAt | after) and ((.body // "") | contains($text)));
        def status($done; $running; $skip):
          if $skip or $no_bots then "skipped" elif $running then "pending" elif $done then "done"
          elif ($now | epoch) - ($ready | epoch) >= $grace then "silent" else "pending" end;
      [ {login: "coderabbitai", status: status(
          reviewed("coderabbitai") or any($checks[]; .name == "CodeRabbit" and .status == "COMPLETED" and (.completedAt | after));
          any($checks[]; .name == "CodeRabbit" and .status != "COMPLETED");
          $labels | index("skip-ai-review"))},
        {login: "greptile-apps", status: status(
          reviewed("greptile-apps") or commented("greptile-apps"; "<!-- greptile_summary -->");
          false;
          ($labels | index("skip-ai-review")) or $p.author.login == "renovate")},
        {login: "qodo-code-review", status: status(
          reviewed("qodo-code-review") or commented("qodo-code-review"; "Code Review by Qodo");
          false;
          false)} ] as $bots
      | ([$p.latestOpinionatedReviews.nodes[]
          | select(.state == "CHANGES_REQUESTED" and .commit.oid == $p.headRefOid) | .author.login // "ghost"]) as $changes
      | ($edited_after != "" and any($p.userContentEdits.nodes[];
          .editor.__typename == "User" and ((.editor.login // "") != "") and .editedAt > $edited_after)) as $edited
      | (if $released != "none" then $released elif $edited then "edit \($edited_after)" else "none" end) as $released_by
      | ($p.headRefOid == $head_not and $released_by == "none") as $held
      | if $p.state == "MERGED" then "merged"
        elif $p.state == "CLOSED" then "closed"
        elif $stop_on_open and $open > 0 then "threads_open"
        elif $p.isDraft then "draft"
        elif any($bots[]; .status == "pending") then "bots_pending"
        elif $open > 0 and ($by_author | length) == $open and $answered < $open then "reply_needed"
        elif $p.mergeable == "CONFLICTING" or $p.mergeable == "UNKNOWN" then "waiting"
        elif $open > 0 and $answered == $open then "resolve_needed"
        elif $open > 0 or ($changes | length) > 0 or $held then "waiting"
        else "ready" end,
      "  head: \($p.headRefOid)",
      "  updated_at: \($p.updatedAt)",
      "  ready_at: \($ready)",
      ($bots[] | "  bot: \(.login) \(.status)"),
      "  open_threads: \($open)",
      "  changes_requested: \(if ($changes | length) > 0 then ($changes | join(",")) else "none" end)",
      "  answered_threads: \($answered)",
      "  mergeable: \($p.mergeable)",
      (if $head_not == "" then empty else "  released_by: \($released_by)" end)'
}

# Callers run this inside `if`, where `set -e` is off, so every step returns on
# its own failure.
read_state() {
  local response pages last as_of tests released=none edited_after="" sha verdict at needs
  as_of="$(date -u +%Y-%m-%dT%H:%M:%SZ)" || return 1
  response="$(gh api graphql -f query="$QUERY" -f owner="$owner" -f name="$name" -F pr="$pr")" || return 1
  [ "$(jq -r '((.errors // []) | length == 0) and .data.repository.pullRequest != null' <<<"$response")" = true ] || return 1
  [ "$(jq -r '.data.repository.pullRequest.latestOpinionatedReviews
    | .totalCount <= (.nodes | length)' <<<"$response")" = true ] || {
    echo "review-watch: ${repo}#${pr} has more reviewers than one read returns" >&2
    return 1
  }
  # The raw pages go through the same jq the tests run: gh's built-in --jq uses
  # Go's regexp, whose syntax differs from jq's.
  pages="$(gh api graphql --paginate -f query="$THREADS" -f owner="$owner" -f name="$name" -F pr="$pr")" || return 1
  # shellcheck disable=SC2016 # $b is jq's, not the shell's.
  last="$(jq -sc '
    if all(.[]; .data.repository.pullRequest.reviewThreads.nodes | type == "array") then . else error("thread page unreadable") end
    | [.[].data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved | not)
      | .comments.nodes[0] | (.body // "") as $b | {login: (.author.login // "ghost"),
        closing: (($b | test("\\?") | not)
          and ($b | test("(^|[\\s(])@[A-Za-z0-9][A-Za-z0-9-]*($|[^A-Za-z0-9/-])") | not)
          and (($b | test("^\\s*(\\*\\*)?(fixed in|accepted|suggested change not used|not changed|not changing)\\b"; "i"))
            or ($b | test("\\bfixed in `?[0-9a-f]{7,40}`?\\.?\\s*(_written by [^\\n]*_\\s*)?$"; "i"))))}]' <<<"$pages")" || return 1
  if [ -n "$head_not" ] && [ "$(jq -r .data.repository.pullRequest.headRefOid <<<"$response")" = "$head_not" ]; then
    tests="$(read_tests)" || return 1
    read -r sha verdict at needs _ <<<"$(sed -n 's/^latest_test: //p' <<<"$tests")"
    if ! grep -qx 'test_waived: none' <<<"$tests"; then released=waiver
    elif [ "$sha $verdict" = "$head_not pass" ]; then released=pass
    elif [ "$sha $verdict $needs" = "$head_not fail description" ]; then edited_after="$at"; fi
  fi
  classify "$as_of" "$last" "$released" "$edited_after" <<<"$response" || return 1
  printf '  as_of: %s\n' "$as_of"
}

if [ "$mode" = once ]; then
  read_state || { echo "review-watch: can't read ${repo}#${pr}" >&2; exit 1; }
  exit 0
fi

started="$(date +%s)"
idle_from="$started"
if [ -n "$idle_since" ]; then
  idle_from="$(jq -rn --arg t "$idle_since" '$t | fromdateiso8601')"
fi
misses=0
while :; do
  if out="$(read_state)"; then
    misses=0
    state="${out%%$'\n'*}"
    case "$mode:$state" in
      *:merged | *:closed | *:reply_needed | *:threads_open | wait-ready:ready | wait-threads:ready) printf '%s\n' "$out"; exit 0 ;;
      wait-threads:waiting)
        ! grep -qx '  open_threads: 0' <<<"$out" || { printf '%s\n' "$out"; exit 0; }
        ;;
      wait-bots:waiting | wait-bots:resolve_needed | wait-bots:ready) printf '%s\n' "$out"; exit 0 ;;
    esac
    updated="$(sed -n 's/^  updated_at: //p' <<<"$out")"
    updated_epoch="$(jq -rn --arg t "$updated" '$t | sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601')"
    [ "$updated_epoch" -gt "$idle_from" ] || updated_epoch="$idle_from"
    if [ $(($(date +%s) - updated_epoch)) -ge "$idle" ]; then
      printf 'idle\n%s\n' "$(tail -n +2 <<<"$out")"
      exit 0
    fi
  else
    misses=$((misses + 1))
    if [ "$misses" -ge 5 ]; then
      echo "review-watch: can't read ${repo}#${pr} (5 polls in a row failed)" >&2
      exit 1
    fi
  fi
  if [ -n "$timeout" ] && [ $(($(date +%s) - started)) -ge "$timeout" ]; then
    [ "$misses" -eq 0 ] || { echo "review-watch: can't read ${repo}#${pr} at timeout" >&2; exit 1; }
    printf 'timeout\n%s\n' "$(tail -n +2 <<<"$out")"
    exit 0
  fi
  sleep "$interval"
done
