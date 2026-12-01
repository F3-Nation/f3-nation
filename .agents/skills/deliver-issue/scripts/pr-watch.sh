#!/usr/bin/env bash
# Reports what an open pull request needs next, as one word on the first line of
# stdout, with detail lines after it indented by two spaces. It only reads from
# GitHub.
#
#   pr-watch.sh --repo <owner/name> --pr <number> [--since <UTC time>]
#               [--wait | --wait-ci] [--interval <seconds>] [--timeout <seconds>]
#
# States, checked in this order:
#
#   merged      the PR was merged
#   closed      the PR was closed without merging
#   conflict    GitHub reports a merge conflict with the base branch
#   ci_failed   a check on the head commit failed (finished after --since)
#   feedback    a review, review-thread comment or conversation comment was
#               posted or edited (after --since) by someone other than the
#               signed-in gh account or github-actions
#   ci_pending  a check on the head commit is still queued or running, or none
#               has started yet
#   quiet       none of the above: checks are green and nothing new was said
#   timeout     --wait or --wait-ci gave up after --timeout seconds
#
# --since is a UTC time in GitHub's format (2026-11-30T15:04:05Z): the moment the
# caller last acted on the PR. A failure or comment from before it was already
# handled, so it doesn't count again. Without it, every failure and comment counts.
#
# --wait polls every --interval seconds (default 120) until the state is merged,
# closed, conflict, ci_failed or feedback. --wait-ci also stops on quiet, for a
# caller waiting for checks to go green. Both stop with `timeout` after --timeout
# seconds (default 86400). A gh call that fails five polls in a row ends the wait
# with exit 1; a single failed poll is retried.
#
# Exit status: 0 with a state on stdout, 1 when GitHub can't be read, 2 on a
# usage error. Needs gh (signed in) and jq.
set -euo pipefail

usage_error() {
  printf 'pr-watch: %s\n' "$*" >&2
  exit 2
}

repo="" pr="" since="" mode="once" interval=120 timeout=86400
while [ $# -gt 0 ]; do
  case "$1" in
    --repo | --pr | --since | --interval | --timeout)
      [ $# -ge 2 ] || usage_error "$1 needs a value"
      case "$1" in
        --repo) repo="$2" ;;
        --pr) pr="$2" ;;
        --since) since="$2" ;;
        --interval) interval="$2" ;;
        --timeout) timeout="$2" ;;
      esac
      shift 2
      ;;
    --wait) mode="wait"; shift ;;
    --wait-ci) mode="wait-ci"; shift ;;
    *) usage_error "unknown argument: $1" ;;
  esac
done

[[ "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || usage_error "--repo must be owner/name"
[[ "$pr" =~ ^[1-9][0-9]*$ ]] || usage_error "--pr must be a PR number"
[ -z "$since" ] || [[ "$since" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] ||
  usage_error "--since must look like 2026-11-30T15:04:05Z"
[[ "$interval" =~ ^[1-9][0-9]*$ ]] || usage_error "--interval must be a whole number of seconds"
[[ "$timeout" =~ ^[0-9]+$ ]] || usage_error "--timeout must be a whole number of seconds"

owner="${repo%%/*}" name="${repo#*/}"

# The newest 100 of each kind of activity is plenty: only activity after --since
# matters, and a PR never gains 100 comments between two polls.
# shellcheck disable=SC2016 # $owner, $name and $pr are GraphQL variables.
QUERY='query($owner: String!, $name: String!, $pr: Int!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $pr) {
      state mergeable
      commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) {
        totalCount
        nodes {
          __typename
          ... on CheckRun { name status conclusion completedAt }
          ... on StatusContext { context state createdAt }
        }
      } } } } }
      reviews(last: 100) { nodes { author { login } updatedAt } }
      comments(last: 100) { nodes { author { login } updatedAt } }
      reviewThreads(last: 100) { nodes { isResolved comments(last: 1) { nodes { author { login } updatedAt } } } }
    }
  }
}'

# Prints the state and its detail lines for one GraphQL response.
# shellcheck disable=SC2016 # $vars below are jq's, not the shell's.
classify() {
  jq -r --arg since "$since" '
    .data.viewer.login as $me
    | .data.repository.pullRequest as $p
    | ($p.commits.nodes[0].commit.statusCheckRollup.contexts // {totalCount: 0, nodes: []}) as $ctx
    | def after: $since == "" or (. // "") > $since;
      def failed_run: .__typename == "CheckRun" and .status == "COMPLETED"
        and (.conclusion | IN("FAILURE", "TIMED_OUT", "CANCELLED", "STARTUP_FAILURE", "ACTION_REQUIRED"))
        and (.completedAt | after);
      def failed_status: .__typename == "StatusContext" and (.state | IN("FAILURE", "ERROR")) and (.createdAt | after);
      def running: (.__typename == "CheckRun" and .status != "COMPLETED")
        or (.__typename == "StatusContext" and (.state | IN("PENDING", "EXPECTED")));
      def counts: .author.login as $a | $a != null and $a != $me and $a != "github-actions" and (.updatedAt | after);
      ([$ctx.nodes[] | select(failed_run or failed_status) | (.name // .context)] | unique) as $failed
      | ([($p.reviews.nodes[] | select(counts) | "review by \(.author.login)"),
          ($p.comments.nodes[] | select(counts) | "comment by \(.author.login)"),
          ($p.reviewThreads.nodes[] | select(.isResolved | not) | .comments.nodes[] | select(counts)
            | "thread reply by \(.author.login)")] | unique) as $said
      | (if $ctx.totalCount > ($ctx.nodes | length) then ["warning: only the first \($ctx.nodes | length) of \($ctx.totalCount) checks were read"] else [] end) as $warn
      | if $p.state == "MERGED" then "merged"
        elif $p.state == "CLOSED" then "closed"
        elif $p.mergeable == "CONFLICTING" then "conflict"
        elif ($failed | length) > 0 then "ci_failed", ($failed[] | "  \(.)")
        elif ($said | length) > 0 then "feedback", ($said[] | "  \(.)")
        elif ($ctx.nodes | length) == 0 or any($ctx.nodes[]; running) then "ci_pending"
        else "quiet"
        end,
        ($warn[] | "  \(.)")'
}

read_state() {
  local response
  response="$(gh api graphql -f query="$QUERY" -f owner="$owner" -f name="$name" -F pr="$pr")" || return 1
  [ "$(jq -r '.data.repository.pullRequest != null' <<<"$response")" = true ] || return 1
  classify <<<"$response"
}

if [ "$mode" = once ]; then
  read_state || { echo "pr-watch: can't read ${repo}#${pr}" >&2; exit 1; }
  exit 0
fi

deadline=$(($(date +%s) + timeout))
misses=0
while :; do
  if out="$(read_state)"; then
    misses=0
    case "${out%%$'\n'*}" in
      merged | closed | conflict | ci_failed | feedback) printf '%s\n' "$out"; exit 0 ;;
      quiet) if [ "$mode" = wait-ci ]; then printf '%s\n' "$out"; exit 0; fi ;;
    esac
  else
    misses=$((misses + 1))
    if [ "$misses" -ge 5 ]; then
      echo "pr-watch: can't read ${repo}#${pr} (5 polls in a row failed)" >&2
      exit 1
    fi
  fi
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo timeout
    exit 0
  fi
  sleep "$interval"
done
