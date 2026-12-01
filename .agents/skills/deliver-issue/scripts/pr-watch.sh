#!/usr/bin/env bash
# Reports what an open pull request needs next. It only reads from GitHub.
#
# The first line of stdout is the most urgent state. Each line after it, indented
# by two spaces, is `<state>: <what>` for every conflict, failed check and piece of
# feedback found, the first line's included, so a caller that acts on one wake
# sees everything that wake should handle. A `warning:` line means a list was
# too long to read in full. The last line, `as_of: <UTC time>`, is when the read
# began: a caller passes it as the next --since, so anything posted after the
# read wakes the next wait even if this wake didn't report it.
#
#   pr-watch.sh --repo <owner/name> --pr <number> [--since <UTC time>]
#               [--wait | --wait-ci] [--interval <seconds>] [--timeout <seconds>]
#
# States, checked in this order:
#
#   merged      the PR was merged
#   closed      the PR was closed without merging
#   conflict    GitHub reports a merge conflict with the base branch
#   ci_failed   a check on the head commit failed (finished at or after --since)
#   feedback    a review, review-thread comment or conversation comment was
#               posted or edited (at or after --since) by someone other than the
#               signed-in gh account or github-actions
#   ci_pending  a check on the head commit is still queued or running, none has
#               started yet, or GitHub hasn't yet worked out whether the PR
#               conflicts with its base branch
#   quiet       none of the above: checks are green and nothing new was said
#   timeout     --wait or --wait-ci gave up after --timeout seconds
#
# --since is a UTC time in GitHub's format (2026-11-30T15:04:05Z): the moment the
# caller last read the PR. A failure or comment from before it was already
# handled, so it doesn't count again; one stamped in that same second still
# counts, since GitHub's timestamps can't order it against the read. Without it,
# every failure and comment counts.
#
# --wait polls every --interval seconds (default 120) until the state is merged,
# closed, conflict, ci_failed or feedback. --wait-ci also stops on quiet, for a
# caller waiting for checks to go green. Both stop with `timeout` after --timeout
# seconds (default 86400), keeping the last read's warning lines so a caller
# still learns that it couldn't see everything. A read that fails five polls in a
# row ends the wait with exit 1, and so does reaching --timeout while the latest
# poll failed; a single failed poll is otherwise retried.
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

# Each activity list holds the 100 most recently created items, and each thread
# its 20 newest comments. An edit to an older comment, or a reply in an older
# thread, is missed, so a longer list adds a warning line rather than passing
# silently.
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
      reviews(last: 100) { totalCount nodes { author { login } updatedAt } }
      comments(last: 100) { totalCount nodes { author { login } updatedAt } }
      reviewThreads(last: 100) { totalCount nodes { isResolved comments(last: 20) { totalCount nodes { author { login } updatedAt } } } }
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
    | def after: $since == "" or (. // "") >= $since;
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
      | def cut($what; $list): if ($list.totalCount // 0) > ($list.nodes | length)
          then "warning: only \($list.nodes | length) of \($list.totalCount) \($what) were read" else empty end;
      ([cut("checks"; $ctx), cut("reviews"; $p.reviews), cut("comments"; $p.comments),
        cut("review threads"; $p.reviewThreads),
        ([$p.reviewThreads.nodes[] | select((.comments.totalCount // 0) > (.comments.nodes | length))] | length
          | if . > 0 then "warning: only the newest comments of \(.) review threads were read" else empty end)]) as $warn
      | ($p.state | IN("MERGED", "CLOSED") | not) as $open
      | ([if $open and $p.mergeable == "CONFLICTING" then "conflict: the base branch" else empty end]
         + [if $open then ($failed[] | "ci_failed: \(.)") else empty end]
         + [if $open then ($said[] | "feedback: \(.)") else empty end]) as $todo
      | if $p.state == "MERGED" then "merged"
        elif $p.state == "CLOSED" then "closed"
        elif ($todo | length) > 0 then ($todo[0] | split(":")[0])
        elif ($ctx.nodes | length) == 0 or any($ctx.nodes[]; running) or $p.mergeable == "UNKNOWN" then "ci_pending"
        else "quiet"
        end,
        (($todo + $warn)[] | "  \(.)")'
}

# Callers run this inside `if` and `||`, where `set -e` is off, so every step
# returns on its own failure.
read_state() {
  local response as_of classified
  as_of="$(date -u +%Y-%m-%dT%H:%M:%SZ)" || return 1
  response="$(gh api graphql -f query="$QUERY" -f owner="$owner" -f name="$name" -F pr="$pr")" || return 1
  [ "$(jq -r '((.errors // []) | length == 0) and .data.repository.pullRequest != null' <<<"$response")" = true ] || return 1
  classified="$(classify <<<"$response")" || return 1
  printf '%s\n  as_of: %s\n' "$classified" "$as_of"
}

if [ "$mode" = once ]; then
  read_state || { echo "pr-watch: can't read ${repo}#${pr}" >&2; exit 1; }
  exit 0
fi

deadline=$(($(date +%s) + timeout))
misses=0 last_notes=
while :; do
  if out="$(read_state)"; then
    misses=0
    last_notes="$(grep -E '^  (warning|as_of):' <<<"$out" || true)"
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
    if [ "$misses" -gt 0 ]; then
      echo "pr-watch: can't read ${repo}#${pr} (${misses} poll(s) failed before timeout)" >&2
      exit 1
    fi
    echo timeout
    [ -z "$last_notes" ] || printf '%s\n' "$last_notes"
    exit 0
  fi
  sleep "$interval"
done
