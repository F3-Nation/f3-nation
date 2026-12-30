#!/usr/bin/env bash
# Tests a pull request on a throwaway GitHub machine and brings back the results. The pull
# request's code never reaches this computer. How to write a check script: ../sandbox.md.
#
#   sandbox.sh start <pr> <sha> <check-script> [--browsers chromium|"chromium webkit"] [--maps] [--at-base]
#   sandbox.sh wait <run-id>                      until the run ends, at most an hour
#   sandbox.sh results <run-id> <pr> <sha> <new folder>
#
# Set GH_REPO=<owner>/<name> to use a repository other than F3-Nation/f3-nation.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="${GH_REPO:-F3-Nation/f3-nation}"
WORKFLOW="pr-sandbox-test.yml"
MAX_RUNS=3          # per commit
MAX_INPUT=65000     # GitHub refuses 65,535 characters or more across all inputs
MAX_ZIP=20971520    # bytes; an honest run is a few megabytes

die() { echo "ERROR: $*" >&2; exit 1; }

require_pr_and_sha() {
  [[ "$1" =~ ^[1-9][0-9]{0,6}$ ]] || die "'$1' isn't a pull request number"
  [[ "$2" =~ ^[0-9a-f]{40}$ ]] || die "'$2' isn't a full 40-character commit SHA"
}
require_run_id() { [[ "$1" =~ ^[0-9]+$ ]] || die "'$1' isn't a run id"; }

# The run ids already used for this commit, newest first.
runs_for() {
  gh api --method GET --paginate "repos/$REPO/actions/workflows/$WORKFLOW/runs" -f event=workflow_dispatch -f per_page=100 \
    | jq -r --arg title "PR $1 at $2" '.workflow_runs[] | select(.display_title == $title and .conclusion != "skipped") | .id'
}

cmd_start() {
  [ $# -ge 3 ] || die "usage: start <pr> <sha> <check-script> [--browsers <names>] [--maps] [--at-base]"
  local pr="$1" sha="$2" script="$3" browsers=none maps=false at_base=false
  shift 3
  require_pr_and_sha "$pr" "$sha"
  while [ $# -gt 0 ]; do
    case "$1" in
      --browsers) [ $# -ge 2 ] || die "--browsers needs a value"; browsers="$2"; shift 2 ;;
      --maps) maps=true; shift ;;
      --at-base) at_base=true; shift ;;
      *) die "unknown flag $1" ;;
    esac
  done
  case "$browsers" in none | chromium | "chromium webkit") ;; *) die "--browsers takes chromium or 'chromium webkit'" ;; esac
  { [ -f "$script" ] && [ -s "$script" ]; } || die "no check script at $script"
  [ "$(wc -c <"$script")" -le "$MAX_INPUT" ] || die "the check script is over $MAX_INPUT bytes; split it into two runs"

  local head used id body
  head=$(gh api "repos/$REPO/pulls/$pr" --jq .head.sha) || die "can't read PR #$pr"
  [ "$head" = "$sha" ] || die "PR #$pr is now at $head; review the new commits before testing them"
  used=$(runs_for "$pr" "$sha") || die "can't list earlier runs"
  used=$(grep -c . <<<"$used" || true)
  [ "$used" -lt "$MAX_RUNS" ] || die "this commit already had $used runs; report the remaining checks as not tested"

  body=$(jq -n --arg pr "$pr" --arg sha "$sha" --rawfile checks "$script" --arg browsers "$browsers" \
    --arg maps "$maps" --arg at_base "$at_base" \
    '{ref: "main", inputs: {pr: $pr, sha: $sha, checks: $checks, browsers: $browsers, maps: $maps, at_base: $at_base}}')
  # Before this API version, GitHub starts the run without saying which one it is.
  id=$(gh api --method POST "repos/$REPO/actions/workflows/$WORKFLOW/dispatches" \
    -H "X-GitHub-Api-Version: 2026-03-10" --input - --jq .workflow_run_id <<<"$body") \
    || die "GitHub didn't start the run"
  [[ "$id" =~ ^[0-9]+$ ]] || die "GitHub started a run but didn't say which; find it at https://github.com/$REPO/actions/workflows/$WORKFLOW"
  echo "RUN_ID=$id"
  echo "RUN_URL=https://github.com/$REPO/actions/runs/$id"
  echo "RUNS_LEFT=$((MAX_RUNS - used - 1))"
}

cmd_wait() {
  [ $# -eq 1 ] || die "usage: wait <run-id>"
  require_run_id "$1"
  local waited=0 state
  while [ "$waited" -lt 3600 ]; do
    # A failed read is tried again at the next interval.
    state=$(gh api "repos/$REPO/actions/runs/$1" --jq '"\(.status) \(.conclusion)"' 2>/dev/null) || state=""
    case "$state" in "completed "*) echo "CONCLUSION=${state#completed }"; return 0 ;; esac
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
    start) cmd_start "$@" ;; wait) cmd_wait "$@" ;; results) cmd_results "$@" ;;
    *) sed -n '2,9p' "$0"; exit 2 ;;
  esac
fi
