#!/usr/bin/env bash
# Tests for sandbox.sh, runner.sh, sandbox-checks.mjs, sandbox-results.py and the safety settings
# of the workflow that ties them together. Needs no network, Docker or browser.
set -uo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$script_dir/../../../.." && pwd)"
workflow="$repo_root/.github/workflows/pr-sandbox-test.yml"
failures=0
fail() { echo "FAIL: $*" >&2; failures=$((failures + 1)); }

for tool in jq node python3; do
  command -v "$tool" >/dev/null 2>&1 && continue
  [ -z "${CI:-}" ] || { echo "FAIL: $tool is missing" >&2; exit 1; }
  echo "SKIP: sandbox tests need $tool"
  exit 0
done

tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/sandbox-test.XXXXXX")" || exit 1
trap 'rm -rf "$tmp_dir"' EXIT

sha=$(printf 'a%.0s' {1..40})
other=$(printf 'b%.0s' {1..40})

# expect <label> <exit status> <text in the output> <command...>
expect() {
  local label="$1" want="$2" text="$3" out status
  shift 3
  out=$("$@" 2>&1) && status=0 || status=$?
  [ "$status" = "$want" ] || fail "$label: exit $status, not $want: $out"
  grep -qF -- "$text" <<<"$out" || fail "$label: no '$text' in: $out"
}

# --- runner.sh refuses to run anywhere but a GitHub-hosted machine
on_github() { env GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted PR=7 SHA="$sha" "$@"; }
runner="$script_dir/runner.sh"
for cmd in node init run "setup /tmp/x" "serve /tmp/x map" "psql /tmp/x" "stop /tmp/x map"; do
  # shellcheck disable=SC2086 # a command and its arguments
  expect "runner $cmd on a computer" 1 "never on a person's computer" \
    env -u GITHUB_ACTIONS -u RUNNER_ENVIRONMENT bash "$runner" $cmd
done
expect "runner without GITHUB_ACTIONS" 1 "never on a person's computer" on_github env -u GITHUB_ACTIONS bash "$runner" run
expect "runner on a self-hosted machine" 1 "never on a person's computer" on_github env RUNNER_ENVIRONMENT=self-hosted bash "$runner" run
if [ "$(uname -s)" != Linux ] || [ ! -d /opt/hostedtoolcache ]; then
  expect "runner with its variables faked" 1 "never on a person's computer" on_github bash "$runner" run
fi
# Its replacements for prt.sh's ownership checks keep that refusal too.
for fn in require_own_run require_known_commits "require_own_pr {}"; do
  # shellcheck disable=SC2016
  expect "$fn on a computer" 1 "never on a person's computer" \
    env -u GITHUB_ACTIONS bash -c '. "$1"; $2' _ "$runner" "$fn"
done
# shellcheck disable=SC2016
own_pr='. "$1"; require_throwaway_machine() { :; }; require_own_pr "{\"headRefOid\":\"$2\"}"; echo went-on'
expect "the requested commit" 0 went-on on_github bash -c "$own_pr" _ "$runner" "$sha"
expect "a commit pushed after the review" 1 "not $sha" on_github bash -c "$own_pr" _ "$runner" "$other"
# shellcheck disable=SC2016
inputs='. "$1"; require_inputs; echo went-on'
expect "valid inputs" 0 went-on on_github bash -c "$inputs" _ "$runner"
expect "a PR that isn't a number" 1 "PR must be a number" on_github env PR='7;id' bash -c "$inputs" _ "$runner"
expect "a short SHA" 1 "SHA must be" on_github env SHA=abc123 bash -c "$inputs" _ "$runner"

# --- sandbox.sh, with a stand-in for gh that answers from files and records each call
mkdir -p "$tmp_dir/bin" "$tmp_dir/gh"
cat >"$tmp_dir/bin/gh" <<'STUB'
#!/usr/bin/env bash
echo "$*" >>"$GH_DIR/calls"
filter=. path="" version=""
while [ $# -gt 0 ]; do
  case "$1" in
    --jq) filter="$2"; shift ;;
    -H) version="$2"; shift ;;
    --input) cat >"$GH_DIR/sent.json"; shift ;;
    repos/*) path="$1" ;;
  esac
  shift
done
case "$path" in
  # Older API versions start the run without saying which one it is.
  */dispatches) [ "$version" = "X-GitHub-Api-Version: 2026-03-10" ] || exit 0; file=dispatch ;;
  */workflows/*/runs) file=runs ;; */pulls/*) file=pull ;;
  */compare/*) file=compare ;; */zip) cat "$GH_DIR/results.zip"; exit ;;
  */artifacts) file=artifacts ;; */actions/runs/*) file=run ;; *) exit 1 ;;
esac
jq -r "$filter" "$GH_DIR/$file.json"
STUB
chmod +x "$tmp_dir/bin/gh"
export GH_DIR="$tmp_dir/gh" PATH="$tmp_dir/bin:$PATH" GH_REPO=F3-Nation/f3-nation SANDBOX_INTERVAL=0
sandbox() { bash "$script_dir/sandbox.sh" "$@"; }
answer() { printf '%s\n' "$2" >"$GH_DIR/$1.json"; }
run_json() {
  jq -n --arg sha "$sha" --arg main "$other" '{status: "completed", conclusion: "success", event: "workflow_dispatch",
    path: ".github/workflows/pr-sandbox-test.yml", head_branch: "main", head_sha: $main,
    display_title: "PR 7 at \($sha)", head_repository: {full_name: "F3-Nation/f3-nation"}}' | jq "$1" >"$GH_DIR/run.json"
}
runs_json() { jq -n --arg t "PR 7 at $sha" --argjson n "$1" '{workflow_runs: [range($n) | {id: ., display_title: $t, conclusion: "success"}]}' >"$GH_DIR/runs.json"; }

# shellcheck disable=SC2016 # sent as written
echo 'check("a", () => {}); // "quotes" $HOME `id`' >"$tmp_dir/plan.mjs"
answer pull "{\"head\":{\"sha\":\"$sha\"}}"
answer dispatch '{"workflow_run_id":123}'
runs_json 1
expect "start" 0 "RUN_ID=123" sandbox start 7 "$sha" "$tmp_dir/plan.mjs" --browsers "chromium webkit" --maps
jq -e --rawfile plan "$tmp_dir/plan.mjs" --arg sha "$sha" \
  '. == {ref: "main", inputs: {pr: "7", sha: $sha, checks: $plan, browsers: "chromium webkit", maps: "true", at_base: "false"}}' \
  "$GH_DIR/sent.json" >/dev/null || fail "start sent $(cat "$GH_DIR/sent.json")"

: >"$GH_DIR/calls"
runs_json 3
expect "a fourth run of one commit" 1 "already had 3 runs" sandbox start 7 "$sha" "$tmp_dir/plan.mjs"
runs_json 0
answer pull "{\"head\":{\"sha\":\"$other\"}}"
expect "a PR that moved on" 1 "is now at $other" sandbox start 7 "$sha" "$tmp_dir/plan.mjs"
answer pull "{\"head\":{\"sha\":\"$sha\"}}"
head -c 65001 /dev/zero | tr '\0' x >"$tmp_dir/big.mjs"
expect "an oversized script" 1 "split it into two runs" sandbox start 7 "$sha" "$tmp_dir/big.mjs"
expect "an unknown browser" 1 "--browsers takes" sandbox start 7 "$sha" "$tmp_dir/plan.mjs" --browsers firefox
expect "a missing flag value" 1 "--browsers needs a value" sandbox start 7 "$sha" "$tmp_dir/plan.mjs" --browsers
! grep -q dispatches "$GH_DIR/calls" || fail "a refused start still started a run"

run_json .
expect "wait" 0 "CONCLUSION=success" sandbox wait 123

python3 -I - "$GH_DIR/results.zip" "$sha" <<'PY'
import json, sys, zipfile
report = {"version": 1, "pr": 7, "sha": sys.argv[2], "complete": True, "checks": [], "usage": {}}
with zipfile.ZipFile(sys.argv[1], "w") as archive:
    archive.writestr("report.json", json.dumps(report))
PY
answer compare '{"status":"behind"}'
answer artifacts '{"artifacts":[{"id":9,"name":"results","expired":false,"size_in_bytes":500}]}'
mkdir "$tmp_dir/downloads"
TMPDIR="$tmp_dir/downloads" expect "results" 0 "COMPLETE=yes" sandbox results 123 7 "$sha" "$tmp_dir/out"
mv "$GH_DIR/results.zip" "$tmp_dir/good.zip"
echo nonsense >"$GH_DIR/results.zip"
TMPDIR="$tmp_dir/downloads" expect "a refused zip" 4 "REFUSED" sandbox results 123 7 "$sha" "$tmp_dir/no"
mv "$tmp_dir/good.zip" "$GH_DIR/results.zip"
[ -z "$(ls -A "$tmp_dir/downloads")" ] || fail "a downloaded zip was left behind"
[ -f "$tmp_dir/out/report.json" ] || fail "results saved no report"
expect "results into an existing folder" 1 "already exists" sandbox results 123 7 "$sha" "$tmp_dir/out"

: >"$GH_DIR/calls"
for change in '.event = "pull_request"' '.path = ".github/workflows/ci.yml"' '.head_branch = "fix/x"' \
  '.display_title = "PR 8 at x"' '.head_repository.full_name = "someone/f3-nation"' '.status = "in_progress"'; do
  run_json "$change"
  expect "a run with $change" 1 "isn't a finished sandbox test" sandbox results 123 7 "$sha" "$tmp_dir/no"
done
run_json .
answer compare '{"status":"diverged"}'
expect "a workflow that isn't on main" 1 "isn't on main" sandbox results 123 7 "$sha" "$tmp_dir/no"
answer compare '{"status":"identical"}'
answer artifacts '{"artifacts":[{"id":9,"name":"results","expired":false,"size_in_bytes":99999999}]}'
expect "an oversized zip" 1 "nothing was downloaded" sandbox results 123 7 "$sha" "$tmp_dir/no"
! grep -q '/zip' "$GH_DIR/calls" || fail "a refused run was still downloaded"

# --- the check library's report
run_dir="$tmp_dir/run"
mkdir -p "$run_dir/checks" "$run_dir/results"
cp "$script_dir/sandbox-checks.mjs" "$run_dir/checks/"
echo "{\"pr\":7,\"tested_sha\":\"$sha\",\"wt\":\"$run_dir/wt\",\"servers\":[],\"ports\":{}}" >"$run_dir/state.json"
checks() { RESULTS="$run_dir/results" node "$run_dir/checks/sandbox-checks.mjs"; }
cat >"$run_dir/checks/plan.mjs" <<'JS'
import { assert, check, note } from "./sandbox-checks.mjs";
check("first", () => assert(1 === 2, "one is not two"));
check("second", async () => note("still ran"));
JS
expect "a failed check" 0 "FAIL first: one is not two" checks
jq -e '.complete and ([.checks[].status] == ["fail", "pass"]) and .checks[1].notes == ["still ran"] and .usage.diskFreeGb > 0' \
  "$run_dir/results/report.json" >/dev/null || fail "report: $(cat "$run_dir/results/report.json")"
echo 'nonsense(' >"$run_dir/checks/plan.mjs"
expect "a broken script" 1 "" checks
jq -e '(.complete | not) and .checks == [] and (.error | length > 0)' "$run_dir/results/report.json" >/dev/null \
  || fail "a broken script's report: $(cat "$run_dir/results/report.json")"
echo '' >"$run_dir/checks/plan.mjs"
expect "a script without checks" 1 "" checks

# A stand-in for runner.sh that records each call. Its `psql` starts a child and never ends.
export PRT_RUNNER="$tmp_dir/runner.sh" CALLS="$tmp_dir/runner.calls" CHILD="$tmp_dir/child.pid"
cat >"$PRT_RUNNER" <<'STUB'
echo "$1 ${*:3}" >>"$CALLS"
[ "$1" != psql ] || { sleep 60 & echo $! >"$CHILD"; wait; }
STUB
report_is() { jq -e "$1" "$run_dir/results/report.json" >/dev/null || fail "$2: $(cat "$run_dir/results/report.json")"; }

cat >"$run_dir/checks/plan.mjs" <<'JS'
import { assert, check } from "./sandbox-checks.mjs";
check("a bare assert", () => assert(false));
check("an empty error", () => { throw new Error(""); });
check("an empty rejection", () => Promise.reject(""));
JS
expect "errors without a message" 0 "FAIL an empty error" checks
report_is '[.checks[].status] == ["fail", "fail", "fail"]' "an error without a message"

# The time limit: one check is stuck in a command, one keeps going after its time, and one blocks
# the timer but ends well.
cat >"$run_dir/checks/plan.mjs" <<'JS'
import { check, note, serve, sql } from "./sandbox-checks.mjs";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
check("stuck", () => sql("select 1"));
check("slow", async () => {
  await sleep(1300);
  note("late");
  try { serve("map"); } catch (error) { note(error.message); }
});
check("next", () => sleep(700));
check("late", () => { const end = Date.now() + 1100; while (Date.now() < end); });
JS
: >"$CALLS"
SANDBOX_CHECK_SECONDS=1 expect "checks that run out of time" 0 "PASS next" checks
report_is '[.checks[].status] == ["fail", "fail", "pass", "fail"]' "checks that run out of time"
report_is '.checks[0].ms < 5000' "a stuck command held up its check"
report_is '.checks[2].notes == []' "a late note reached the next check"
! kill -0 "$(cat "$CHILD")" 2>/dev/null || fail "a stuck command's child is still running"
report_is '.checks[1].notes == ["late", "\"slow\" has already ended"]' "a check whose time was up could still use a helper"

# An app that is up keeps its mode unless the script asks for another.
jq '.servers = [{app: "api", mode: "start"}] | .ports.api = 9' "$run_dir/state.json" >"$tmp_dir/state" && mv "$tmp_dir/state" "$run_dir/state.json"
cat >"$run_dir/checks/plan.mjs" <<'JS'
import { api, check, serve } from "./sandbox-checks.mjs";
check("modes", async () => {
  await api("/").catch(() => {});
  serve("api", "start");
  serve("map");
  serve("api", "dev");
});
JS
: >"$CALLS"
expect "serve" 0 "PASS modes" checks
[ "$(cat "$CALLS")" = "serve map dev
serve api dev --restart" ] || fail "serve ran: $(cat "$CALLS")"

python3 "$script_dir/sandbox-results.test.py" >"$tmp_dir/py.log" 2>&1 || fail "sandbox-results: $(cat "$tmp_dir/py.log")"

# --- the workflow's safety settings. Its comments, input descriptions and steps may change freely.
# Every other line must be exactly as listed, so a new trigger, job, permission or override fails.
settings() { sed -E '/^ *#/d; /^$/d; s/ +#.*//; /^        (description|required|type|default|options):/d; /^    steps:/,$ { /^    steps:/b
  /^ {5}/d
}' "$1"; }
expected_settings="$(cat <<'YAML'
name: PR sandbox test
run-name: "PR ${{ inputs.pr }} at ${{ inputs.sha }}"
on:
  workflow_dispatch:
    inputs:
      pr:
      sha:
      checks:
      browsers:
      maps:
      at_base:
permissions: {}
cache-mode: none
concurrency:
  group: pr-sandbox-test-${{ inputs.pr }}
  cancel-in-progress: false
jobs:
  test:
    if: >-
      github.repository_owner == 'F3-Nation' &&
      github.ref == 'refs/heads/main' &&
      !github.event.repository.private
    runs-on: ubuntu-latest
    timeout-minutes: 45
    environment: pr-sandbox-test
    permissions:
      contents: read
      pull-requests: read
    env:
      PR: ${{ inputs.pr }}
      SHA: ${{ inputs.sha }}
      RUNNER_SCRIPT: .agents/skills/pr-local-test/scripts/runner.sh
    steps:
YAML
)"
# Prints what makes a copy of the workflow unsafe.
workflow_problems() {
  local text pr_step save_step
  diff <(printf '%s\n' "$expected_settings") <(settings "$1")
  text=$(grep -v '^ *#' "$1")
  pr_step=$(awk '/- name: Install, start and check/ { on = 1 } on' <<<"$text")
  [ "$(grep -oE 'secrets[^ ]*' <<<"$text")" = "secrets.MAPS_TEST_KEY" ] \
    || echo "the Maps test key, used once, is the only secret allowed"
  [ "$(grep -c 'github\.token' <<<"$text")" = 1 ] || echo "only the fetch step may have the token"
  [ -n "$pr_step" ] && ! grep -q token <<<"$pr_step" || echo "PR code must not be given a token"
  grep -q '^          persist-credentials: false$' <<<"$text" || echo "the checkout must not keep a token"
  save_step=$(grep -A1 -- '- name: Save results' <<<"$text")
  # shellcheck disable=SC2016 # as the workflow has it
  grep -qF 'if: ${{ always() }}' <<<"$save_step" \
    || echo "a run that is cancelled or runs out of time must still save its results"
}
problems=$(workflow_problems "$workflow")
[ -z "$problems" ] || fail "pr-sandbox-test.yml changed a safety setting. Read sandbox.md first: $problems"
# Each of these changes to the workflow must be noticed.
while IFS='|' read -r label from to; do
  FROM="$from" TO="$to" python3 -c 'import os, sys
text, old, new = sys.stdin.read(), os.environ["FROM"], os.environ["TO"].replace("\\n", "\n")
assert old in text, old
print(text.replace(old, new, 1), end="")' <"$workflow" >"$tmp_dir/changed.yml" || fail "can't try: $label"
  [ -n "$(workflow_problems "$tmp_dir/changed.yml")" ] || fail "the workflow check misses $label"
done <<'CHANGES'
another trigger|on:|on:\n  push:
a trigger for pull requests|on:|on:\n  pull_request_target:
an alternative to main|github.ref == 'refs/heads/main' &&|github.ref == 'refs/heads/main' ||
a private repository|      !github.event.repository.private|      true
a write permission|contents: read|contents: write
another permission|contents: read|id-token: write\n      contents: read
a permission for every job|permissions: {}|permissions: write-all
a self-hosted machine|runs-on: ubuntu-latest|runs-on: [self-hosted]
the shared cache|cache-mode: none|cache-mode: read-write
a cache setting on the job|    timeout-minutes: 45|    timeout-minutes: 45\n    cache-mode: read-write
another environment|environment: pr-sandbox-test|environment: production
no environment|    environment: pr-sandbox-test|
another job|jobs:|jobs:\n  other:\n    runs-on: ubuntu-latest
another secret|secrets.MAPS_TEST_KEY|secrets.TURBO_TOKEN
a second secret|          CHECKS:|          X: ${{ secrets['TURBO_TOKEN'] }}\n          CHECKS:
every secret|          CHECKS:|          X: ${{ toJSON(secrets) }}\n          CHECKS:
a token for PR code|          CHECKS:|          GH_TOKEN: ${{ github.token }}\n          CHECKS:
results lost on cancel|always()|!cancelled()
a token kept in the checkout|persist-credentials: false|persist-credentials: true
CHANGES

[ "$failures" -eq 0 ] || { echo "$failures sandbox test(s) failed" >&2; exit 1; }
echo "sandbox tests passed"
