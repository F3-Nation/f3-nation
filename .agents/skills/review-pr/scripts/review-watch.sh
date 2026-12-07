#!/usr/bin/env bash
# Reports where an open pull request stands for its reviewer, and can wait in the
# shell until it is the reviewer's turn. It only reads from GitHub.
#
#   review-watch.sh --repo <owner/name> --pr <number>
#                   [--wait bots | --wait ready [--head-not <sha>]]
#                   [--interval <seconds>] [--idle <seconds>] [--timeout <seconds>]
#                   [--bot-grace <seconds>]
#   review-watch.sh --repo <owner/name> --pr <number> --checkpoints
#
# The first line of stdout is the state. Each line after it, indented by two
# spaces, is a `<key>: <value>` detail; the last is `as_of: <UTC time>`.
#
# States, checked in this order:
#
#   merged        the PR was merged
#   closed        the PR was closed without merging
#   draft         the PR is a draft, which the review bots skip
#   bots_pending  a review bot hasn't finished its review of the PR since it was
#                 last marked ready, and --bot-grace hasn't passed since then
#   reply_needed  every unresolved review thread ends with a comment from the PR's
#                 author, who is waiting on a reviewer's answer
#   waiting       a review thread is unresolved, someone's latest review requests
#                 changes, or the head is --head-not's: it is the author's turn
#   ready         none of the above: it is the reviewer's turn to test
#   idle          --wait gave up: nothing changed on the PR for --idle seconds
#   timeout       --wait reached --timeout before anything else
#
# Details: `head:` the head commit, `updated_at:` the PR's last update,
# `ready_at:` when the PR was last marked ready (its creation time if it never
# was a draft), one `bot: <login> <status>` per review bot, `open_threads:`, and
# `changes_requested:` (logins, or `none`).
#
# A bot's status is `done` (it reviewed after ready_at), `pending`, `skipped`
# (the PR has a label that turns it off) or `silent` (still nothing after
# --bot-grace seconds, default 1800, so it is treated as not running). Each bot
# says it has finished in its own way:
#
#   coderabbitai      a review, or its CodeRabbit check run completing. Its first
#                     conversation comment is posted while it is still working.
#   greptile-apps     a review, or its summary comment, which it posts when done.
#   qodo-code-review  a review, or its "Code Review by Qodo" comment. Its "PR
#                     Summary" comment comes first.
#
# --wait bots returns on any state but draft and bots_pending. --wait ready
# returns on merged, closed, reply_needed or ready. Both poll every --interval seconds
# (default 120) and return `idle` once the PR's last update (a push, comment,
# review or label) and the start of the wait are both more than --idle seconds
# (default 259200, three days) ago. --timeout (default: none) ends a wait sooner,
# for a caller that can't keep one command running for days and calls again.
# Reading GitHub five polls running fails with exit 1.
#
# --checkpoints reads, instead, the signed-in account's newest review-skill runs
# on the PR, from their hidden markers, and prints
#
#   inline_reviewed: <sha> <time> | none     newest complete pr-review-inline run
#   local_tested: <sha> <verdict> <time> | none
#                                            newest pr-local-test review; verdict
#                                            is pass, fail or hold (✅ ❌ ⏸️)
#
# Exit status: 0 with a state on stdout, 1 when GitHub can't be read, 2 on a
# usage error. Needs gh (signed in) and jq.
set -euo pipefail

usage_error() {
  printf 'review-watch: %s\n' "$*" >&2
  exit 2
}

repo="" pr="" mode="once" head_not="" interval=120 idle=259200 timeout="" grace=1800
while [ $# -gt 0 ]; do
  case "$1" in
    --repo | --pr | --wait | --head-not | --interval | --idle | --timeout | --bot-grace)
      [ $# -ge 2 ] || usage_error "$1 needs a value"
      case "$1" in
        --repo) repo="$2" ;;
        --pr) pr="$2" ;;
        --wait)
          case "$2" in bots | ready) mode="wait-$2" ;; *) usage_error "--wait must be bots or ready" ;; esac
          ;;
        --head-not) head_not="$2" ;;
        --interval) interval="$2" ;;
        --idle) idle="$2" ;;
        --timeout) timeout="$2" ;;
        --bot-grace) grace="$2" ;;
      esac
      shift 2
      ;;
    --checkpoints) mode="checkpoints"; shift ;;
    *) usage_error "unknown argument: $1" ;;
  esac
done

[[ "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || usage_error "--repo must be owner/name"
[[ "$pr" =~ ^[1-9][0-9]*$ ]] || usage_error "--pr must be a PR number"
[ -z "$head_not" ] || [[ "$head_not" =~ ^[0-9a-f]{40}$ ]] || usage_error "--head-not must be a full commit SHA"
[ -z "$head_not" ] || [ "$mode" = wait-ready ] || usage_error "--head-not goes with --wait ready"
for n in "$interval" "$idle" "${timeout:-0}" "$grace"; do
  [[ "$n" =~ ^[0-9]+$ ]] || usage_error "--interval, --idle, --timeout and --bot-grace take whole seconds"
done
[ "$interval" -gt 0 ] || usage_error "--interval must be above 0"

owner="${repo%%/*}" name="${repo#*/}"

if [ "$mode" = checkpoints ]; then
  # REST pages through every item, where the GraphQL lists below stop at 100:
  # each inline comment pr-review-inline posts is a review of its own, so a long
  # PR passes 100 reviews.
  me="$(gh api user --jq .login)" || { echo "review-watch: can't read the signed-in account" >&2; exit 1; }
  inline="$(gh api "repos/${repo}/pulls/${pr}/comments" --paginate | jq -r --arg me "$me" '
    .[] | select(.user.login == $me and .original_commit_id != null and (.body | contains("<!-- pr-review-inline -->")))
    | "\(.created_at) \(.original_commit_id)"')" ||
    { echo "review-watch: can't read ${repo}#${pr} review comments" >&2; exit 1; }
  # A clean run leaves one conversation comment naming the commit it reviewed.
  # Issues can be disabled (a private advisory fork), so a failed read here is
  # not fatal.
  clean="$(gh api "repos/${repo}/issues/${pr}/comments" --paginate 2>/dev/null | jq -r --arg me "$me" '
    .[] | select(.user.login == $me and (.body | contains("<!-- pr-review-inline -->")))
    | "\(.created_at) \((.body | capture("at commit `(?<s>[0-9a-f]{40})`") | .s) // "")"')" || clean=""
  local_runs="$(gh api "repos/${repo}/pulls/${pr}/reviews" --paginate | jq -r --arg me "$me" '
    .[] | select(.user.login == $me and ((.body // "") | contains("<!-- pr-local-test -->")))
    | "\(.submitted_at) \(.commit_id) \(.body | if startswith("✅") then "pass"
        elif startswith("❌") then "fail" else "hold" end)"')" ||
    { echo "review-watch: can't read ${repo}#${pr} reviews" >&2; exit 1; }
  newest_inline="$(printf '%s\n%s\n' "$inline" "$clean" | awk 'NF == 2' | sort | tail -1)"
  newest_local="$(printf '%s\n' "$local_runs" | awk 'NF == 3' | sort | tail -1)"
  if [ -n "$newest_inline" ]; then
    read -r at sha <<<"$newest_inline"
    printf 'inline_reviewed: %s %s\n' "$sha" "$at"
  else
    echo "inline_reviewed: none"
  fi
  if [ -n "$newest_local" ]; then
    read -r at sha verdict <<<"$newest_local"
    printf 'local_tested: %s %s %s\n' "$sha" "$verdict" "$at"
  else
    echo "local_tested: none"
  fi
  exit 0
fi

# shellcheck disable=SC2016 # $owner, $name and $pr are GraphQL variables.
QUERY='query($owner: String!, $name: String!, $pr: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $pr) {
      state isDraft createdAt updatedAt headRefOid author { login }
      labels(first: 50) { nodes { name } }
      timelineItems(itemTypes: [READY_FOR_REVIEW_EVENT], last: 1) { nodes { ... on ReadyForReviewEvent { createdAt } } }
      latestOpinionatedReviews(first: 100) { nodes { author { login } state } }
      reviews(last: 100) { nodes { author { login } submittedAt } }
      comments(last: 50) { nodes { author { login } createdAt body } }
      commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) {
        nodes { ... on CheckRun { name status completedAt } }
      } } } } }
    }
  }
}'

# Every review thread and who commented in it last, across as many pages as the
# PR has.
# shellcheck disable=SC2016
THREADS='query($owner: String!, $name: String!, $pr: Int!, $endCursor: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $pr) {
    reviewThreads(first: 100, after: $endCursor) {
      nodes { isResolved comments(last: 1) { nodes { author { login } } } }
      pageInfo { hasNextPage endCursor }
    }
  } }
}'

# Prints the state and its details from the PR JSON on stdin. $2 is a JSON array
# holding, for each unresolved thread, the login of its last commenter.
# shellcheck disable=SC2016 # $vars below are jq's, not the shell's.
classify() {
  jq -r --arg now "$1" --argjson grace "$grace" --argjson last "$2" --arg head_not "$head_not" '
    .data.repository.pullRequest as $p
    | ($last | length) as $open
    | def epoch: sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601;
      ($p.timelineItems.nodes[0].createdAt // $p.createdAt) as $ready
      | def after: (. // "") >= $ready;
      ([$p.labels.nodes[].name]) as $labels
      | ($p.commits.nodes[0].commit.statusCheckRollup.contexts.nodes // []) as $checks
      | def reviewed($bot): any($p.reviews.nodes[]; .author.login == $bot and (.submittedAt | after));
        def commented($bot; $text): any($p.comments.nodes[];
          .author.login == $bot and (.createdAt | after) and ((.body // "") | contains($text)));
        def status($bot; $done; $skip):
          if $skip then "skipped" elif $done then "done"
          elif ($now | epoch) - ($ready | epoch) >= $grace then "silent" else "pending" end;
      [ {login: "coderabbitai", status: status("coderabbitai";
          reviewed("coderabbitai") or any($checks[]; .name == "CodeRabbit" and .status == "COMPLETED" and (.completedAt | after));
          $labels | index("skip-ai-review"))},
        {login: "greptile-apps", status: status("greptile-apps";
          reviewed("greptile-apps") or commented("greptile-apps"; "");
          $labels | index("skip-ai-review"))},
        {login: "qodo-code-review", status: status("qodo-code-review";
          reviewed("qodo-code-review") or commented("qodo-code-review"; "Code Review by Qodo");
          false)} ] as $bots
      | ([$p.latestOpinionatedReviews.nodes[] | select(.state == "CHANGES_REQUESTED") | .author.login // "ghost"]) as $changes
      | if $p.state == "MERGED" then "merged"
        elif $p.state == "CLOSED" then "closed"
        elif $p.isDraft then "draft"
        elif any($bots[]; .status == "pending") then "bots_pending"
        elif $open > 0 and all($last[]; . == $p.author.login) then "reply_needed"
        elif $open > 0 or ($changes | length) > 0 or $p.headRefOid == $head_not then "waiting"
        else "ready" end,
      "  head: \($p.headRefOid)",
      "  updated_at: \($p.updatedAt)",
      "  ready_at: \($ready)",
      ($bots[] | "  bot: \(.login) \(.status)"),
      "  open_threads: \($open)",
      "  changes_requested: \(if ($changes | length) > 0 then ($changes | join(",")) else "none" end)"'
}

# Callers run this inside `if`, where `set -e` is off, so every step returns on
# its own failure.
read_state() {
  local response threads last as_of
  as_of="$(date -u +%Y-%m-%dT%H:%M:%SZ)" || return 1
  response="$(gh api graphql -f query="$QUERY" -f owner="$owner" -f name="$name" -F pr="$pr")" || return 1
  [ "$(jq -r '((.errors // []) | length == 0) and .data.repository.pullRequest != null' <<<"$response")" = true ] || return 1
  threads="$(gh api graphql --paginate -f query="$THREADS" -f owner="$owner" -f name="$name" -F pr="$pr" \
    --jq '.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved | not)
      | .comments.nodes[0].author.login // "ghost"')" || return 1
  last="$(jq -Rsc 'split("\n") | map(select(length > 0))' <<<"$threads")" || return 1
  classify "$as_of" "$last" <<<"$response" || return 1
  printf '  as_of: %s\n' "$as_of"
}

if [ "$mode" = once ]; then
  read_state || { echo "review-watch: can't read ${repo}#${pr}" >&2; exit 1; }
  exit 0
fi

started="$(date +%s)"
misses=0
while :; do
  if out="$(read_state)"; then
    misses=0
    state="${out%%$'\n'*}"
    case "$mode:$state" in
      *:merged | *:closed | *:reply_needed | wait-ready:ready) printf '%s\n' "$out"; exit 0 ;;
      wait-bots:waiting | wait-bots:ready) printf '%s\n' "$out"; exit 0 ;;
    esac
    updated="$(sed -n 's/^  updated_at: //p' <<<"$out")"
    updated_epoch="$(jq -rn --arg t "$updated" '$t | sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601')"
    [ "$updated_epoch" -gt "$started" ] || updated_epoch="$started"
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
