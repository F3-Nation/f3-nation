#!/usr/bin/env bash
# The throwaway machine's side of a pull request test. Only
# .github/workflows/pr-sandbox-test.yml runs it.
#
#   runner.sh node    put the PR's Node version in this checkout's .nvmrc
#   runner.sh init    create the sandbox at commit $SHA of PR $PR
#   runner.sh run     install, start and check; writes $RUNNER_TEMP/sandbox-results
#   runner.sh setup|serve|stop|psql <run-dir> ...   prt.sh's commands, for this script and the check library
#   runner.sh slackbot <run-dir>   send the bot the request on standard input, for the check library
#
# prt.sh refuses other people's PRs to protect the computer it runs on. This machine holds nobody's
# files or logins, so the functions below replace those checks after confirming where they are
# running. Never loosen that confirmation, and never move the replacements into prt.sh.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=.agents/skills/pr-local-test/scripts/prt.sh
. "$here/prt.sh"

MAX_RESULTS_KB=10240

# Variables alone are easy to set on any computer, so this also looks for a folder that comes with
# GitHub's machine images.
require_throwaway_machine() {
  { [ "${GITHUB_ACTIONS:-}" = true ] && [ "${RUNNER_ENVIRONMENT:-}" = github-hosted ] \
    && [ "$(uname -s)" = Linux ] && [ -d /opt/hostedtoolcache ]; } \
    || die "this runs only on a GitHub-hosted machine, never on a person's computer"
}

require_inputs() {
  [[ "${PR:-}" =~ ^[1-9][0-9]{0,6}$ ]] || die "PR must be a number"
  [[ "${SHA:-}" =~ ^[0-9a-f]{40}$ ]] || die "SHA must be a full 40-character commit SHA"
}

# prt.sh passes GitHub's description of the PR here before it fetches anything.
require_own_pr() {
  require_throwaway_machine
  local head
  head=$(jq -r .headRefOid <<<"$1")
  [ "$head" = "$SHA" ] || die "PR #$PR is at $head, not $SHA; read the new commits, then start a new run"
}
require_known_commits() { require_throwaway_machine; }
require_own_run() { require_throwaway_machine; }

cmd_node() {
  require_inputs
  MAIN=$(git rev-parse --show-toplevel)
  git -C "$MAIN" fetch -q --no-tags "https://github.com/$GITHUB_REPOSITORY.git" "+refs/pull/$PR/head:refs/pr-sandbox/head"
  [ "$(git -C "$MAIN" rev-parse refs/pr-sandbox/head)" = "$SHA" ] || die "PR #$PR isn't at $SHA"
  # It reports a failure when that version isn't installed yet, which is why it's being asked.
  resolve_node "$SHA" || true
  [[ "${NODE_V:-}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "can't tell which Node version the PR uses"
  echo "$NODE_V" >"$MAIN/.nvmrc"
}

cmd_sandbox_init() {
  require_inputs
  cmd_init "$PR"
  echo "RUN_DIR=$RUN_DIR" >>"$GITHUB_ENV"
}

# The report for a run whose checks never started. The check library writes the others.
write_failed_report() {
  jq -n --argjson pr "$PR" --arg sha "$SHA" --arg error "$1" \
    '{version: 1, pr: $pr, sha: $sha, complete: false, error: $error, checks: [], usage: {}}' \
    >"$RESULTS/report.json"
}

save_logs() {
  local f name
  for name in $(docker ps -a --format '{{.Names}}'); do
    docker logs --tail 300 "$name" >"$RUN_DIR/logs/container-$name.log" 2>&1 || true
  done
  for f in "$RUN_DIR"/logs/*.log; do
    { [ -f "$f" ] && [ ! -L "$f" ]; } || continue
    name=$(basename "$f" .log | LC_ALL=C tr -c 'A-Za-z0-9\n-' -)
    tail -c 150000 "$f" >"$RESULTS/log-$name.txt" || true
  done
  # Stored results cost money past the plan's free amount. Only screenshots are large, and the
  # newest go first.
  while [ "$(du -sk "$RESULTS" | cut -f1)" -gt "$MAX_RESULTS_KB" ]; do
    name=$(find "$RESULTS" -type f -name '*.png' -printf '%T@ %p\n' | sort -rn | head -1 | cut -d' ' -f2-)
    [ -n "$name" ] || break
    rm -f "$name"
  done
}

cmd_run() {
  require_inputs
  load_run "${RUN_DIR:?init first}"
  RESULTS="$RUNNER_TEMP/sandbox-results"
  export RESULTS
  mkdir -p "$RESULTS" "$RUN_DIR/checks"
  write_failed_report "the run stopped before its checks started"
  trap save_logs EXIT
  # The apps skip checking their settings when CI is set, so they would start here in cases
  # where they fail on a computer.
  unset CI

  # prt.sh's setup copies the Maps key from the main checkout's env files, as it does on a computer.
  local app key="${MAPS_KEY:-}"
  unset MAPS_KEY
  if [ -n "$key" ]; then
    [[ "$key" =~ ^[A-Za-z0-9_-]{20,100}$ ]] || die "MAPS_TEST_KEY doesn't look like a Google key"
    for app in map admin; do
      printf 'F3_GOOGLE_API_KEY=%s\nNEXT_PUBLIC_GOOGLE_API_KEY=%s\n' "$key" "$key" >"$MAIN/apps/$app/.env"
    done
  fi

  printf '%s\n' "${CHECKS:?no check script}" >"$RUN_DIR/checks/plan.mjs"
  unset CHECKS
  cp "$here/sandbox-checks.mjs" "$RUN_DIR/checks/"

  local at_base=()
  [ "${AT_BASE:-false}" != true ] || at_base=(--at-base)
  # A separate process, because `set -e` is off inside a condition.
  bash "$here/runner.sh" setup "$RUN_DIR" ${at_base[@]+"${at_base[@]}"} \
    || { write_failed_report "setup failed; see the logs"; exit 1; }

  export PATH; PATH="$(st .path_prefix):$PATH"
  local browsers=()
  case "${BROWSERS:-none}" in
    none) ;;
    chromium) browsers=(chromium) ;;
    "chromium webkit") browsers=(chromium webkit) ;;
    *) die "BROWSERS must be none, chromium or 'chromium webkit'" ;;
  esac
  if [ ${#browsers[@]} -gt 0 ]; then
    (cd "$WT/apps/map" && pnpm exec playwright install --with-deps "${browsers[@]}") >"$RUN_DIR/logs/browsers.log" 2>&1 \
      || { write_failed_report "the browsers didn't install; see log-browsers.txt"; exit 1; }
  fi

  # Stops well before the job's own limit, which would lose the results. A failed check is a
  # result, so only a script that can't finish fails the run.
  PRT_RUNNER="$here/runner.sh" timeout --kill-after=15 1500 node "$RUN_DIR/checks/sandbox-checks.mjs" 2>&1 \
    | tee "$RUN_DIR/logs/checks.log"
}

cmd_slackbot() {
  load "$1"
  command -v uv >/dev/null 2>&1 || die "the bot needs Python: start the run with --python"
  local log="$RUN_DIR/logs/slackbot.log"
  cd "$WT/apps/slackbot"
  # Requests to anywhere but this machine go to a proxy that isn't there. The API can take longer
  # than the bot's own limit, because in dev mode it compiles a route on its first request.
  HTTP_PROXY=http://127.0.0.1:9 HTTPS_PROXY=http://127.0.0.1:9 NO_PROXY=localhost,127.0.0.1 F3_API_TIMEOUT_SECONDS=60 \
    uv run --no-sync python "$here/sandbox-slackbot.py" 2>>"$log" \
    || { tail -40 "$log" >&2; die "the bot didn't finish; see log-slackbot.txt"; }
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  require_throwaway_machine
  cmd="${1:-}"; shift || true
  case "$cmd" in
    node) cmd_node ;; init) cmd_sandbox_init ;; run) cmd_run ;;
    setup) cmd_setup "$@" ;; serve) cmd_serve "$@" ;; stop) cmd_stop "$@" ;; psql) cmd_psql "$@" ;;
    slackbot) cmd_slackbot "$@" ;;
    *) die "usage: runner.sh node|init|run" ;;
  esac
fi
