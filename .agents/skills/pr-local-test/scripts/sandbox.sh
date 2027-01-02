#!/usr/bin/env bash
# Tests a pull request on a throwaway GitHub machine and brings back the results. The pull
# request's code never reaches this computer. How to write a check script: ../sandbox.md.
#
#   sandbox.sh start <pr> <sha> <check-script> [--browsers chromium|"chromium webkit"] [--maps] [--at-base] [--python]
#   sandbox.sh wait <run-id>                      until the run ends, at most an hour
#   sandbox.sh results <run-id> <pr> <sha> <new folder>
#   sandbox.sh allow <run-id> <pr> <sha>          for the workflow: fails past the limit of runs
#
# Only a codeowner can start a run.
# Set GH_REPO=<owner>/<name> to use a repository other than F3-Nation/f3-nation.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="${GH_REPO:-F3-Nation/f3-nation}"
WORKFLOW="pr-sandbox-test.yml"
MAX_RUNS=3          # per commit, counting reruns that reach the test
MAX_INPUT=65000     # GitHub refuses 65,535 characters or more across all inputs
MAX_FAILED_READS=5  # in a row, while waiting for a run
MAX_ZIP=20971520    # bytes; an honest run is a few megabytes

die() { echo "ERROR: $*" >&2; exit 1; }

require_pr_and_sha() {
  [[ "$1" =~ ^[1-9][0-9]{0,6}$ ]] || die "'$1' isn't a pull request number"
  [[ "$2" =~ ^[0-9a-f]{40}$ ]] || die "'$2' isn't a full 40-character commit SHA"
}
require_run_id() { [[ "$1" =~ ^[0-9]+$ ]] || die "'$1' isn't a run id"; }

# Everyone named in CODEOWNERS on main, in lower case, as a JSON array. Fails when there is nobody,
# or no answer from GitHub. A team isn't expanded, so its members can't start a run.
codeowners() {
  gh api "repos/$REPO/contents/.github/CODEOWNERS?ref=main" -H "Accept: application/vnd.github.raw" \
    | jq -Rnce '[inputs | sub("#.*"; "") | [scan("\\S+")][1:][] # the first word is a file pattern
        | select(test("^@[^/]+$")) | .[1:] | ascii_downcase]
      | unique | select(length > 0)'
}

# The runs that count toward this commit's limit, for any pull request, as a JSON array. The list
# isn't filtered by GitHub, which would then give only the newest 1,000. Only runs started by hand
# on main count: a pull request can change its own copy of the workflow to run by itself, under any
# title. `untested` lists the attempts that never reached the test, such as a refused one.
runs_for() {
  local runs id untested
  runs=$(gh api --method GET --paginate "repos/$REPO/actions/workflows/$WORKFLOW/runs" -f per_page=100 \
    | jq -s --arg title "^PR [1-9][0-9]* at $1\$" '[.[].workflow_runs[]
      | select(.event == "workflow_dispatch" and .head_branch == "main")
      | select((.display_title | test($title)) and .conclusion != "skipped")]') || return 1
  for id in $(jq '.[].id' <<<"$runs"); do
    untested=$(gh api --method GET --paginate "repos/$REPO/actions/runs/$id/jobs" -f filter=all -f per_page=100 \
      | jq -s '[.[].jobs[] | select(.name == "test" and .conclusion == "skipped") | .run_attempt]') || return 1
    runs=$(jq --argjson id "$id" --argjson untested "$untested" \
      'map(if .id == $id then .untested = $untested else . end)' <<<"$runs") || return 1
  done
  printf '%s\n' "$runs"
}
# jq: how many of a run's first $n attempts count.
# shellcheck disable=SC2016 # jq's variable
COUNTED='def counted($n): $n - ([.untested[] | select(. <= $n)] | length);'

cmd_start() {
  [ $# -ge 3 ] || die "usage: start <pr> <sha> <check-script> [--browsers <names>] [--maps] [--at-base] [--python]"
  local pr="$1" sha="$2" script="$3" browsers=none maps=false at_base=false python=false
  shift 3
  require_pr_and_sha "$pr" "$sha"
  while [ $# -gt 0 ]; do
    case "$1" in
      --browsers) [ $# -ge 2 ] || die "--browsers needs a value"; browsers="$2"; shift 2 ;;
      --maps) maps=true; shift ;;
      --at-base) at_base=true; shift ;;
      --python) python=true; shift ;;
      *) die "unknown flag $1" ;;
    esac
  done
  case "$browsers" in none | chromium | "chromium webkit") ;; *) die "--browsers takes chromium or 'chromium webkit'" ;; esac
  { [ -f "$script" ] && [ -s "$script" ]; } || die "no check script at $script"
  [ "$(wc -c <"$script")" -le "$MAX_INPUT" ] || die "the check script is over $MAX_INPUT bytes; split it into two runs"

  local owners me head used id body
  # An early answer. The workflow checks this again, for a run started without this script.
  owners=$(codeowners) || die "can't read who the codeowners are"
  me=$(gh api user --jq .login) || die "can't read which GitHub account is signed in"
  jq -e --arg me "$me" 'index($me | ascii_downcase)' <<<"$owners" >/dev/null \
    || die "only a codeowner can start a test on GitHub, and @$me isn't one"
  head=$(gh api "repos/$REPO/pulls/$pr" --jq .head.sha) || die "can't read PR #$pr"
  [ "$head" = "$sha" ] || die "PR #$pr is now at $head; review the new commits before testing them"
  used=$(runs_for "$sha") || die "can't list earlier runs"
  # An early answer. The workflow's own count is the one that holds when two people start a run.
  used=$(jq "$COUNTED"' map(counted(.run_attempt)) | add // 0' <<<"$used")
  [ "$used" -lt "$MAX_RUNS" ] || die "this commit already had $used runs; report the remaining checks as not tested"

  body=$(jq -n --arg pr "$pr" --arg sha "$sha" --rawfile checks "$script" --arg browsers "$browsers" \
    --arg maps "$maps" --arg at_base "$at_base" --arg python "$python" \
    '{ref: "main", inputs: {pr: $pr, sha: $sha, checks: $checks, browsers: $browsers, maps: $maps, at_base: $at_base, python: $python}}')
  # Before this API version, GitHub starts the run without saying which one it is.
  id=$(gh api --method POST "repos/$REPO/actions/workflows/$WORKFLOW/dispatches" \
    -H "X-GitHub-Api-Version: 2026-03-10" --input - --jq .workflow_run_id <<<"$body") \
    || die "GitHub didn't start the run"
  [[ "$id" =~ ^[0-9]+$ ]] || die "GitHub started a run but didn't say which; find it at https://github.com/$REPO/actions/workflows/$WORKFLOW"
  echo "RUN_ID=$id"
  echo "RUN_URL=https://github.com/$REPO/actions/runs/$id"
  echo "RUNS_LEFT=$((MAX_RUNS - used - 1))"
}

# Run by the workflow before the job that runs PR code. Two runs started together each count only
# what came before them, so the first may go ahead. It fails when GitHub doesn't answer.
cmd_allow() {
  [ $# -eq 3 ] || die "usage: allow <run-id> <pr> <sha>"
  require_run_id "$1"
  require_pr_and_sha "$2" "$3"
  local owners own runs used
  owners=$(codeowners) || die "can't read who the codeowners are"
  own=$(gh api "repos/$REPO/actions/runs/$1") || die "can't read run $1"
  # `actor` started the run and wrote its check script; `triggering_actor` started this attempt.
  jq -e --argjson owners "$owners" '[.actor, .triggering_actor]
    | all((.login // "" | ascii_downcase) as $who | $owners | index($who))' <<<"$own" >/dev/null \
    || die "only a codeowner can start or rerun a test"
  runs=$(runs_for "$3") || die "can't list earlier runs"
  # A run that was started again since has a later time, but its earlier attempts still count.
  used=$(jq -e --argjson own "$own" "$COUNTED"' def started: [.run_started_at, .id];
    ($own + {untested: (map(select(.id == $own.id).untested) | first // [])} | counted(.run_attempt)) as $mine
    | map(select(.id != $own.id) | if started < ($own | started) then counted(.run_attempt) else counted(.run_attempt - 1) end)
    | (add // 0) + $mine' <<<"$runs") || die "can't count earlier runs"
  [ "$used" -le "$MAX_RUNS" ] || die "this is run $used of one commit, and the limit is $MAX_RUNS"
  echo "ALLOWED run $used of $MAX_RUNS"
}

cmd_wait() {
  [ $# -eq 1 ] || die "usage: wait <run-id>"
  require_run_id "$1"
  local waited=0 failed=0 state why
  while [ "$waited" -lt 3600 ]; do
    if state=$(gh api "repos/$REPO/actions/runs/$1" --jq '"\(.status) \(.conclusion)"' 2>/dev/null); then
      failed=0
      case "$state" in "completed "*) echo "CONCLUSION=${state#completed }"; return 0 ;; esac
    else
      failed=$((failed + 1))
      if [ "$failed" -ge "$MAX_FAILED_READS" ]; then
        why=$({ gh api "repos/$REPO/actions/runs/$1" 2>&1 >/dev/null || true; } | grep -oE 'HTTP [0-9]{3}' | head -1 || true)
        die "can't read run $1 (${why:-no answer from GitHub}); check its number and 'gh auth status'"
      fi
    fi
    sleep "${SANDBOX_INTERVAL:-30}"
    waited=$((waited + 30))
  done
  die "run $1 hasn't ended after an hour"
}

# Stops unless the run used this workflow, from main, for this commit. Otherwise its results
# could come from a changed copy of the workflow.
require_trusted_run() {
  local id="$1" pr="$2" sha="$3" run commit where
  run=$(gh api "repos/$REPO/actions/runs/$id") || die "can't read run $id"
  jq -e --arg repo "$REPO" --arg path ".github/workflows/$WORKFLOW" --arg title "PR $pr at $sha" '
      .status == "completed" and .event == "workflow_dispatch" and .path == $path and .head_branch == "main"
      and .display_title == $title
      and (.head_repository.full_name | ascii_downcase) == ($repo | ascii_downcase)' <<<"$run" >/dev/null \
    || die "run $id isn't a finished sandbox test of PR #$pr at $sha, started from main"
  commit=$(jq -r .head_sha <<<"$run")
  where=$(gh api "repos/$REPO/compare/main...$commit" --jq .status) || die "can't check run $id's commit"
  case "$where" in identical | behind) ;; *) die "run $id used a workflow that isn't on main" ;; esac
}

cmd_results() {
  [ $# -eq 4 ] || die "usage: results <run-id> <pr> <sha> <new folder>"
  local id="$1" pr="$2" sha="$3" folder="$4" found artifact size
  require_run_id "$id"
  require_pr_and_sha "$pr" "$sha"
  { [ ! -e "$folder" ] && [ ! -L "$folder" ]; } || die "$folder already exists; name a new folder"
  require_trusted_run "$id" "$pr" "$sha"
  found=$(gh api "repos/$REPO/actions/runs/$id/artifacts" \
    --jq '[.artifacts[] | select(.name == "results" and (.expired | not))] | if length == 1 then "\(.[0].id) \(.[0].size_in_bytes)" else "" end')
  [ -n "$found" ] || die "run $id saved no results, or they expired after 3 days"
  artifact=${found% *} size=${found#* }
  [ "$size" -le "$MAX_ZIP" ] || die "the results are $size bytes, which an honest run never makes; nothing was downloaded"
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/sandbox-results.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  gh api "repos/$REPO/actions/artifacts/$artifact/zip" >"$tmp/results.zip" || die "the download failed"
  python3 -I "$here/sandbox-results.py" "$tmp/results.zip" "$folder" --pr "$pr" --sha "$sha"
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  cmd="${1:-}"; shift || true
  case "$cmd" in
    start) cmd_start "$@" ;; wait) cmd_wait "$@" ;; results) cmd_results "$@" ;; allow) cmd_allow "$@" ;;
    *) sed -n '2,10p' "$0"; exit 2 ;;
  esac
fi
