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
for cmd in node init run "setup /tmp/x" "serve /tmp/x map" "psql /tmp/x" "stop /tmp/x map" "slackbot /tmp/x"; do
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
filter=. path="" version="" filtered=false paginate=false attempts=latest
while [ $# -gt 0 ]; do
  case "$1" in
    --jq) filter="$2"; shift ;;
    -H) version="$2"; shift ;;
    --input) cat >"$GH_DIR/sent.json"; shift ;;
    --paginate) paginate=true ;;
    filter=all) attempts=all ;;
    event=* | status=* | created=* | branch=* | head_sha=*) filtered=true ;;
    repos/* | user) path="$1" ;;
  esac
  shift
done
# Each letter of this file is one read of the run: F fails, and P finds it still going.
if [[ "$path" == */actions/runs/123 ]] && [ -s "$GH_DIR/reads" ]; then
  reads=$(cat "$GH_DIR/reads")
  printf %s "${reads:1}" >"$GH_DIR/reads"
  case "$reads" in F*) echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;; *) echo "in_progress null"; exit ;; esac
fi
case "$path" in
  user) file=user ;;
  # Without this header GitHub answers with JSON, not the file's text.
  */contents/.github/CODEOWNERS\?ref=main)
    [ "$version" = "Accept: application/vnd.github.raw" ] || exit 1
    cat "$GH_DIR/CODEOWNERS"; exit ;;
  # Older API versions start the run without saying which one it is.
  */dispatches) [ "$version" = "X-GitHub-Api-Version: 2026-03-10" ] || exit 0; file=dispatch ;;
  # GitHub gives only the newest 1,000 runs when the list is filtered.
  */workflows/*/runs) ! $filtered || exit 1; file=runs ;; */pulls/*) file=pull ;;
  */compare/*) file=compare ;; */zip) cat "$GH_DIR/results.zip"; exit ;;
  */actions/runs/*/jobs)
    id=${path%/jobs}
    jobs="$GH_DIR/jobs-${id##*/}.json"
    [ -f "$jobs" ] || { echo '{"jobs":[]}'; exit; }
    # GitHub lists only the newest attempt's jobs unless it's asked for all of them.
    jq -c --arg attempts "$attempts" '(.jobs | map(.run_attempt) | max) as $last
      | .jobs |= map(select($attempts == "all" or .run_attempt == $last))' "$jobs"
    exit ;;
  */artifacts) file=artifacts ;; */actions/runs/*) file=run ;; *) exit 1 ;;
esac
# The runs come one to a page, and only the first page without --paginate.
if [ "$file" = runs ]; then
  jq -c --argjson all "$paginate" 'if (.workflow_runs | length) < 2 then . else
    (.workflow_runs | if $all then .[] else .[0] end) as $run | {workflow_runs: [$run]} end' "$GH_DIR/runs.json"
  exit
fi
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
runs_json() { jq -n --arg t "PR 7 at $sha" --argjson n "$1" '{workflow_runs: [range($n) | {id: ., display_title: $t, conclusion: "success", run_attempt: 1, event: "workflow_dispatch", head_branch: "main"}]}' >"$GH_DIR/runs.json"; }

printf '%s\n' '# @commented' '* @amy @Bob # @trailing' '@pattern @amy' '  @indented @amy' '/docs/ @Cat @org/team docs@example.com' >"$GH_DIR/CODEOWNERS"
answer user '{"login":"Amy"}'
# jobs_json <run id> <the test job's result in each attempt...>
jobs_json() {
  local id="$1"
  shift
  printf '%s\n' "$@" | jq -Rn '{jobs: [foreach inputs as $result (0; . + 1; {name: "allow", conclusion: "success", run_attempt: .},
    {name: "test", conclusion: $result, run_attempt: .})]}' >"$GH_DIR/jobs-$id.json"
}
# shellcheck disable=SC2016 # sent as written
echo 'check("a", () => {}); // "quotes" $HOME `id`' >"$tmp_dir/plan.mjs"
answer pull "{\"head\":{\"sha\":\"$sha\"}}"
answer dispatch '{"workflow_run_id":123}'
runs_json 1
expect "start" 0 "RUN_ID=123" sandbox start 7 "$sha" "$tmp_dir/plan.mjs" --browsers "chromium webkit" --maps --python
jq -e --rawfile plan "$tmp_dir/plan.mjs" --arg sha "$sha" \
  '. == {ref: "main", inputs: {pr: "7", sha: $sha, checks: $plan, browsers: "chromium webkit", maps: "true", at_base: "false", python: "true"}}' \
  "$GH_DIR/sent.json" >/dev/null || fail "start sent $(cat "$GH_DIR/sent.json")"

: >"$GH_DIR/calls"
runs_json 3
expect "a fourth run of one commit" 1 "already had 3 runs" sandbox start 7 "$sha" "$tmp_dir/plan.mjs"
jobs_json 1 skipped
expect "a start after a refused run" 0 "RUNS_LEFT=0" sandbox start 7 "$sha" "$tmp_dir/plan.mjs"
: >"$GH_DIR/calls"
runs_json 1
jq '.workflow_runs[0].run_attempt = 3' "$GH_DIR/runs.json" >"$tmp_dir/runs" && mv "$tmp_dir/runs" "$GH_DIR/runs.json"
jobs_json 0 failure skipped skipped
expect "a start after two refused reruns" 0 "RUNS_LEFT=1" sandbox start 7 "$sha" "$tmp_dir/plan.mjs"
rm "$GH_DIR"/jobs-*.json
expect "a start after two reruns" 1 "already had 3 runs" sandbox start 7 "$sha" "$tmp_dir/plan.mjs"
expect "a start on another PR at the same commit" 1 "already had 3 runs" sandbox start 8 "$sha" "$tmp_dir/plan.mjs"
answer pull "{\"head\":{\"sha\":\"$other\"}}"
expect "a start at another commit" 0 "RUNS_LEFT=2" sandbox start 7 "$other" "$tmp_dir/plan.mjs"
answer pull "{\"head\":{\"sha\":\"$sha\"}}"
: >"$GH_DIR/calls"
runs_json 0
answer pull "{\"head\":{\"sha\":\"$other\"}}"
expect "a PR that moved on" 1 "is now at $other" sandbox start 7 "$sha" "$tmp_dir/plan.mjs"
answer pull "{\"head\":{\"sha\":\"$sha\"}}"
head -c 65001 /dev/zero | tr '\0' x >"$tmp_dir/big.mjs"
expect "an oversized script" 1 "split it into two runs" sandbox start 7 "$sha" "$tmp_dir/big.mjs"
expect "an unknown browser" 1 "--browsers takes" sandbox start 7 "$sha" "$tmp_dir/plan.mjs" --browsers firefox
expect "a missing flag value" 1 "--browsers needs a value" sandbox start 7 "$sha" "$tmp_dir/plan.mjs" --browsers
for who in dan commented trailing pattern indented org team org/team example.com am amyx; do
  answer user "{\"login\":\"$who\"}"
  expect "a start by $who" 1 "only a codeowner can start" sandbox start 7 "$sha" "$tmp_dir/plan.mjs"
done
answer user '{"login":"Amy"}'
mv "$GH_DIR/CODEOWNERS" "$tmp_dir/owners"
expect "a start without CODEOWNERS" 1 "can't read who the codeowners are" sandbox start 7 "$sha" "$tmp_dir/plan.mjs"
echo '# nobody' >"$GH_DIR/CODEOWNERS"
expect "a start when CODEOWNERS names nobody" 1 "can't read who the codeowners are" sandbox start 7 "$sha" "$tmp_dir/plan.mjs"
mv "$tmp_dir/owners" "$GH_DIR/CODEOWNERS"
! grep -q dispatches "$GH_DIR/calls" || fail "a refused start still started a run"
for who in BOB cat; do
  answer user "{\"login\":\"$who\"}"
  expect "a start by $who" 0 "RUN_ID=123" sandbox start 7 "$sha" "$tmp_dir/plan.mjs"
done
answer user '{"login":"Amy"}'

run_json .
expect "wait" 0 "CONCLUSION=success" sandbox wait 123
printf FFFFPFFFF >"$GH_DIR/reads"
expect "a wait through a few failed reads" 0 "CONCLUSION=success" sandbox wait 123
printf 'F%.0s' {1..99} >"$GH_DIR/reads"
expect "a wait for a run that can't be read" 1 "can't read run 123 (HTTP 404)" sandbox wait 123
[ "$(wc -c <"$GH_DIR/reads")" -ge 90 ] || fail "wait kept asking for a run it can't read"
rm "$GH_DIR/reads"

# The workflow's own limit. allow <id of the run asking> <its attempt> <its start> <each other run: id attempt start>
allow() {
  local id="$1" others
  jq -n --argjson id "$1" --argjson n "$2" --arg at "$3" --arg by "${BY:-Amy}" --arg again "${AGAIN:-bob}" \
    '{id: $id, run_attempt: $n, run_started_at: $at, actor: {login: $by}, triggering_actor: {login: $again}}' >"$GH_DIR/run.json"
  shift 3
  others=$(printf '%s\n' "$@" | jq -Rn --arg t "PR 7 at $sha" '[inputs | select(. != "") | split(" ")
    | {id: (.[0] | tonumber), run_attempt: (.[1] | tonumber), run_started_at: .[2], display_title: $t, conclusion: "success"}]')
  jq -n --argjson others "$others" --slurpfile own "$GH_DIR/run.json" --arg t "PR 7 at $sha" \
    '{workflow_runs: ($others + [$own[0] + {display_title: $t, conclusion: null},
      {id: 1, run_attempt: 9, run_started_at: "0", display_title: "PR 7 at x", conclusion: "success"},
      {id: 2, run_attempt: 9, run_started_at: "0", display_title: $t, conclusion: "skipped"}]
      | map({event: "workflow_dispatch", head_branch: "main"} + .)
      # A pull request can change its own copy of the workflow to run by itself, under any title.
      | . + [{event: "pull_request", head_branch: "main"}, {event: "workflow_dispatch", head_branch: "other"}
        | . + {id: 3, run_attempt: 9, run_started_at: "0", display_title: $t, conclusion: "success"}])}' >"$GH_DIR/runs.json"
  sandbox allow "$id" "${ALLOW_PR:-7}" "$sha"
}
expect "a first run" 0 "ALLOWED run 1 of 3" allow 10 1 T1
expect "the first of two started together" 0 "ALLOWED run 3 of 3" allow 12 1 T3 "10 1 T1" "11 1 T2" "13 1 T3"
expect "the second of two started together" 1 "this is run 4" allow 13 1 T3 "10 1 T1" "11 1 T2" "12 1 T3"
ALLOW_PR=8 expect "a fourth run, on another PR at the same commit" 1 "this is run 4" allow 13 1 T4 "10 1 T1" "11 1 T2" "12 1 T3"
BY=dan expect "a run someone else started" 1 "only a codeowner can start" allow 10 1 T1
BY=dan AGAIN=bob expect "a codeowner's rerun of someone else's run" 1 "only a codeowner can start" allow 10 2 T2
AGAIN=dan expect "a rerun by someone else" 1 "only a codeowner can start" allow 10 2 T1
mv "$GH_DIR/CODEOWNERS" "$tmp_dir/owners"
expect "a run when CODEOWNERS can't be read" 1 "can't read who the codeowners are" allow 10 1 T1
mv "$tmp_dir/owners" "$GH_DIR/CODEOWNERS"
expect "a third rerun" 1 "this is run 4" allow 10 4 T4
expect "a rerun after two later runs" 1 "this is run 4" allow 10 2 T4 "11 1 T2" "12 1 T3"
expect "a run before an older one's rerun" 0 "ALLOWED run 3 of 3" allow 12 1 T3 "10 2 T4" "11 1 T2"
jobs_json 10 success skipped skipped
jobs_json 11 skipped success
expect "a run after refused ones" 0 "ALLOWED run 3 of 3" allow 12 1 T9 "10 3 T1" "11 2 T2"
expect "a run before another's refused rerun ends" 0 "ALLOWED run 2 of 3" allow 12 1 T3 "10 3 T4"
expect "a rerun after its own refused one" 0 "ALLOWED run 2 of 3" allow 10 4 T4
rm "$GH_DIR"/jobs-*.json
echo '{}' >"$GH_DIR/jobs-11.json"
expect "jobs GitHub won't give" 1 "can't list earlier runs" allow 12 1 T3 "11 1 T1"
rm "$GH_DIR"/jobs-*.json
rm "$GH_DIR/runs.json"
expect "a history GitHub won't give" 1 "can't list earlier runs" sandbox allow 10 7 "$sha"
echo '{"message":"no"}' >"$GH_DIR/runs.json"
expect "a history that isn't one" 1 "can't list earlier runs" sandbox allow 10 7 "$sha"
expect "a commit written another way" 1 "full 40-character" sandbox allow 10 7 "${sha/a/A}"
runs_json 0
run_json .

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
[ "$1" != psql ] || { [ -z "$SIGNALLED" ] || kill -TERM $$; [ -z "$FLOOD" ] || exec yes; sleep 60 & echo $! >"$CHILD"; wait; }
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

# A query that outlives its check may still be running in the database, so the plan ends there.
cat >"$run_dir/checks/plan.mjs" <<'JS'
import { check, sql } from "./sandbox-checks.mjs";
check("stuck", () => sql("select 1"));
check("next", () => {});
JS
SANDBOX_CHECK_SECONDS=1 expect "a stuck query" 1 "FAIL stuck: psql didn't finish in time" checks
report_is '(.complete | not) and (.checks | length) == 1 and (.error | contains("may still be running"))' "a stuck query"
report_is '.checks[0].ms < 5000' "a stuck command held up its check"
! kill -0 "$(cat "$CHILD")" 2>/dev/null || fail "a stuck command's child is still running"
# So may one whose client was stopped for printing too much.
FLOOD=1 expect "a query with too much output" 1 "FAIL stuck: psql was cut off (ENOBUFS)" checks
report_is '(.complete | not) and (.checks | length) == 1 and (.error | contains("may still be running"))' "a query with too much output"
# And one whose client was killed, which gives Node a signal but no error.
SIGNALLED=1 expect "a query whose client was killed" 1 "FAIL stuck: psql was cut off (SIGTERM)" checks
report_is '(.complete | not) and (.checks | length) == 1 and (.error | contains("may still be running"))' "a query whose client was killed"

# The time limit: one check keeps going after its time, and one blocks the timer but ends well.
cat >"$run_dir/checks/plan.mjs" <<'JS'
import { check, note, serve } from "./sandbox-checks.mjs";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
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
report_is '[.checks[].status] == ["fail", "pass", "fail"]' "checks that run out of time"
report_is '.checks[1].notes == []' "a late note reached the next check"
report_is '.checks[0].notes == ["late", "\"slow\" has already ended"]' "a check whose time was up could still use a helper"

# A request that outlives its check. The server answers after $ANSWER_MS.
jq '.servers = [{app: "api", mode: "start"}]' "$run_dir/state.json" >"$tmp_dir/state" && mv "$tmp_dir/state" "$run_dir/state.json"
cat >"$run_dir/checks/plan.mjs" <<'JS'
import fs from "node:fs";
import http from "node:http";
import { api, assert, check } from "./sandbox-checks.mjs";
let wrote = false;
const server = http.createServer((_, reply) => {
  const drop = process.env.ANSWER_MS === "drop";
  setTimeout(() => { wrote = true; reply.end("{}"); }, drop ? 500 : Number(process.env.ANSWER_MS)).unref();
  if (drop) reply.destroy();
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
server.unref();
const file = new URL("../state.json", import.meta.url);
const state = JSON.parse(fs.readFileSync(file, "utf8"));
fs.writeFileSync(file, JSON.stringify({ ...state, ports: { api: server.address().port } }));
check("sends", () => api("/", { method: "POST" }));
check("next", () => { assert(wrote, "a late write reached this check"); server.closeAllConnections(); });
JS
SANDBOX_CHECK_SECONDS=1 ANSWER_MS=1600 expect "a request that outlives its check" 0 "PASS next" checks
report_is '[.checks[].status] == ["fail", "pass"]' "a request that outlives its check"
SANDBOX_CHECK_SECONDS=1 SANDBOX_REQUEST_SECONDS=2 ANSWER_MS=30000 expect "a request that never ends" 1 "FAIL sends" checks
report_is '(.complete | not) and (.checks | length) == 1 and (.error | contains("may still be running"))' "a request that never ends"

ANSWER_MS=drop expect "a request whose connection drops" 1 "FAIL sends" checks
report_is '(.complete | not) and (.checks | length) == 1 and (.error | contains("may still be running"))' "a request whose connection drops"
# Nothing reached an API that refused the connection, so the plan goes on.
closed_port=$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
jq --argjson p "$closed_port" '.ports.api = $p' "$run_dir/state.json" >"$tmp_dir/state" && mv "$tmp_dir/state" "$run_dir/state.json"
cat >"$run_dir/checks/plan.mjs" <<'JS'
import { api, check } from "./sandbox-checks.mjs";
check("refused", () => api("/", { method: "POST" }));
check("fails before it is awaited", async () => {
  const sent = api("/");
  await new Promise((resolve) => setTimeout(resolve, 200));
  await sent;
});
check("doesn't wait", () => { api("/", { method: "POST" }); });
check("next", () => {});
JS
expect "a request to an API that is down" 0 "PASS next" checks
report_is '[.checks[].status] == ["fail", "fail", "pass", "pass"]' "a request to an API that is down"
report_is '[.checks[].notes] == [[], [], ["a request to the API failed: ECONNREFUSED"], []]' "a refused request that a check didn't wait for"
echo 'import { api, check } from "./sandbox-checks.mjs"; api("/"); check("next", () => {});' >"$run_dir/checks/plan.mjs"
expect "a refused request outside a check" 1 "" checks
report_is '(.complete | not) and .checks == [] and (.error | contains("outside a check failed: ECONNREFUSED"))' "a refused request outside a check"

# Requests sent outside a check, one of them only once another is answered. $SETUP picks the case.
cat >"$run_dir/checks/plan.mjs" <<'JS'
import fs from "node:fs";
import http from "node:http";
import { api, assert, check } from "./sandbox-checks.mjs";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const { SETUP } = process.env;
let writes = 0;
const server = http.createServer(async (request, reply) => {
  await sleep(300);
  if (request.method === "POST") writes++;
  if (SETUP === "refused") server.close();
  reply.setHeader("connection", "close").end("{}");
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
server.unref();
const file = new URL("../state.json", import.meta.url);
const state = JSON.parse(fs.readFileSync(file, "utf8"));
fs.writeFileSync(file, JSON.stringify({ ...state, ports: { api: server.address().port } }));
const write = () => void api("/two", { method: "POST" });
if (SETUP === "late") {
  setTimeout(() => {
    try { write(); } catch (error) { console.log(error.message); }
  }, 300);
} else if (SETUP === "crashes") setTimeout(write, 300);
else void api("/one").then((one) => one).then((one) => one).then((one) => one).then(write);
check("next", async () => {
  if (SETUP !== "chained") await sleep(1000);
  assert(writes === (SETUP === "chained" ? 1 : 0), `it saw ${writes} writes`);
});
JS
SETUP=chained expect "a request sent after another's answer" 0 "PASS next" checks
SETUP=refused expect "a refused request sent after another's answer" 1 "" checks
report_is '(.complete | not) and .checks == [] and (.error | contains("outside a check failed: ECONNREFUSED"))' "a refused request sent after another's answer"
SETUP=late expect "a request outside a check, once checks run" 0 "only inside a check" checks
report_is '.complete and .checks[0].status == "pass"' "a request outside a check, once checks run"
rm "$run_dir/results/report.json"
SETUP=crashes expect "a script that ends itself" 1 "" checks
report_is '(.complete | not) and .checks == [] and (.error | contains("stopped before every check ran"))' "a script that ends itself"

# What had finished is kept when a later check ends the process.
cat >"$run_dir/checks/plan.mjs" <<'JS'
import { check } from "./sandbox-checks.mjs";
check("first", () => {});
check("ends it", () => process.exit(3));
JS
expect "a check that ends the script" 3 "PASS first" checks
report_is '(.complete | not) and ([.checks[] | [.name, .status]] == [["first", "pass"]]) and (.error | contains("stopped before every check ran"))' \
  "a check that ends the script"
# A check registered once checks run, or after the last one, can't be left out without a word.
for first_ms in 600 0; do
  cat >"$run_dir/checks/plan.mjs" <<JS
import { check } from "./sandbox-checks.mjs";
check("first", () => new Promise((resolve) => setTimeout(resolve, $first_ms)));
setTimeout(() => check("late", () => {}), 300);
JS
  expect "a check registered late (first takes $first_ms ms)" 1 "register every check before the first one runs" checks
  report_is '(.complete | not) and ([.checks[].name] | index("late") == null) and (.error | length > 0)' "a check registered late (first takes $first_ms ms)"
done

# An app that is up keeps its mode unless the script asks for another.
jq --argjson p "$closed_port" '.servers = [{app: "api", mode: "start"}] | .ports.api = $p' "$run_dir/state.json" >"$tmp_dir/state" && mv "$tmp_dir/state" "$run_dir/state.json"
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
# Every other app needs the API, which starts first and in its own mode.
jq '.servers = []' "$run_dir/state.json" >"$tmp_dir/state" && mv "$tmp_dir/state" "$run_dir/state.json"
echo 'import { check, serve } from "./sandbox-checks.mjs"; check("map", () => serve("map", "start"));' >"$run_dir/checks/plan.mjs"
: >"$CALLS"
expect "an app without the API up" 0 "PASS map" checks
[ "$(cat "$CALLS")" = "serve api dev
serve map start" ] || fail "an app without the API up: $(cat "$CALLS")"

# A stand-in for runner.sh whose first `serve` leaves behind a server that never answers.
cat >"$PRT_RUNNER" <<'STUB'
state="$2/state.json"
edit() { jq "$@" "$state" >"$state.new" && mv "$state.new" "$state"; }
echo "$1 ${*:3}" >>"$CALLS"
case "$1" in
  psql) # Has one grant: editor on org 7 for a@f3nation.test. Finds it only when asked for all three.
    asked=$(cat) found=1
    asked=${asked%;} asked=${asked##*;}
    for part in "select count(*) from roles_x_users_x_org x" "r.name::text = :'role'" "u.email = :'email'" "x.org_id = :'org'::int"; do
      [[ "$asked" == *"$part"* ]] || found=0
    done
    for var in role=editor org=7 email=a@f3nation.test; do [[ " $* " == *" $var "* ]] || found=0; done
    echo "$found" ;;
  serve)
    set -m
    sleep 60 >/dev/null 2>&1 &
    [ "$HOW" != unlisted ] || { echo $! >"$CHILD"; sleep 60; }
    edit --arg a "$3" --arg m "$4" --argjson g $! '.servers += [{app: $a, mode: $m, pgid: $g}]'
    [ "$(grep -c ^serve "$CALLS")" -gt 1 ] || { echo $! >"$CHILD"; [ "$HOW" != hangs ] || sleep 60; echo "never answered" >&2; exit 1; } ;;
  stop)
    [ "$HOW" != stays ] || { echo "it didn't exit" >&2; exit 1; }
    group=$(jq --arg a "$3" '.servers[] | select(.app == $a).pgid' "$state")
    [ -z "$group" ] || kill -- "-$group"
    edit --arg a "$3" '.servers |= map(select(.app != $a))' ;;
esac
STUB
export HOW=
cat >"$run_dir/checks/plan.mjs" <<'JS'
import { check, serve } from "./sandbox-checks.mjs";
check("starts", () => serve("map"));
check("uses it", () => serve("map"));
JS
stop_servers() {
  local g
  for g in $(jq '.servers[].pgid // empty' "$run_dir/state.json"); do kill -- "-$g" 2>/dev/null; done
  # The API stays listed, so these tests start only the app they name.
  jq '.servers = [{app: "api", mode: "dev"}]' "$run_dir/state.json" >"$tmp_dir/state" && mv "$tmp_dir/state" "$run_dir/state.json"
}
stop_servers
for HOW in fails hangs; do
  : >"$CALLS"
  SANDBOX_CHECK_SECONDS=2 expect "an app that $HOW to start" 0 "PASS uses it" checks
  report_is '[.checks[].status] == ["fail", "pass"]' "an app that $HOW to start"
  [ "$(cat "$CALLS")" = "serve map dev
stop map
serve map dev" ] || fail "after an app that $HOW to start: $(cat "$CALLS")"
  ! kill -0 "$(cat "$CHILD")" 2>/dev/null || fail "an app that $HOW to start is still running"
  stop_servers
done
report_is '.checks[0].error | startswith("serve didn")' "a hung start lost its own error"
: >"$CALLS"
HOW=stays expect "an app that can't be stopped" 1 "FAIL starts: serve failed: never answered" checks
report_is '(.complete | not) and (.checks | length) == 1 and (.error | contains("map didn\u0027t start and couldn\u0027t be stopped"))' \
  "an app that can't be stopped"
stop_servers
: >"$CALLS"
HOW=unlisted SANDBOX_CHECK_SECONDS=2 expect "an app that isn't listed yet" 1 "FAIL starts: serve didn't finish in time" checks
report_is '(.complete | not) and (.checks | length) == 1 and (.error | contains("map may still be running"))' "an app that isn't listed yet"
kill -- "-$(cat "$CHILD")" 2>/dev/null || fail "the app that isn't listed yet had already stopped"
# The last check has no later one to protect, but the report still can't call the run complete.
echo 'import { check, serve } from "./sandbox-checks.mjs"; check("starts", () => serve("map"));' >"$run_dir/checks/plan.mjs"
: >"$CALLS"
HOW=stays expect "an app that the last check can't stop" 1 "FAIL starts" checks
report_is '(.complete | not) and (.error | contains("be stopped"))' "an app that the last check can't stop"
stop_servers
cat >"$run_dir/checks/plan.mjs" <<'JS'
import { check, serve } from "./sandbox-checks.mjs";
try { serve("map"); } catch {}
check("next", () => {});
JS
: >"$CALLS"
HOW=stays expect "an app that setup can't stop" 1 "" checks
report_is '(.complete | not) and .checks == [] and (.error | contains("be stopped"))' "an app that setup can't stop"
stop_servers
# An API that didn't start was sent nothing, so the plan goes on.
cat >"$run_dir/checks/plan.mjs" <<'JS'
import { api, check } from "./sandbox-checks.mjs";
check("asks", () => api("/"));
check("next", () => {});
JS
jq '.servers = []' "$run_dir/state.json" >"$tmp_dir/state" && mv "$tmp_dir/state" "$run_dir/state.json"
: >"$CALLS"
HOW=fails expect "an API that fails to start" 0 "FAIL asks: serve failed: never answered" checks
report_is '[.checks[].status] == ["fail", "pass"]' "an API that fails to start"
stop_servers
# An app isn't started without the API it needs.
jq '.servers = []' "$run_dir/state.json" >"$tmp_dir/state" && mv "$tmp_dir/state" "$run_dir/state.json"
echo 'import { check, serve } from "./sandbox-checks.mjs"; check("map", () => serve("map"));' >"$run_dir/checks/plan.mjs"
: >"$CALLS"
HOW=fails expect "an app whose API fails to start" 0 "FAIL map: serve failed: never answered" checks
[ "$(cat "$CALLS")" = "serve api dev
stop api" ] || fail "an app whose API fails to start: $(cat "$CALLS")"
stop_servers

# Each callback gets the size it was registered with. A stand-in for Playwright opens the pages.
mkdir -p "$tmp_dir/wt/apps/map/node_modules/@playwright/test"
cat >"$tmp_dir/wt/apps/map/node_modules/@playwright/test/index.js" <<'JS'
const context = { on() {}, close: async () => {}, newPage: async () => page };
const page = { on() {}, isClosed: () => false, context: () => context, screenshot: async () => {} };
exports.chromium = { launch: async () => ({ newContext: async () => context, close: async () => {} }) };
JS
jq --arg wt "$tmp_dir/wt" '.wt = $wt' "$run_dir/state.json" >"$tmp_dir/state" && mv "$tmp_dir/state" "$run_dir/state.json"
cat >"$run_dir/checks/plan.mjs" <<'JS'
import { checkAtEachSize, note } from "./sandbox-checks.mjs";
const sizes = ["phone", { width: 390, height: 844 }];
checkAtEachSize("size", { sizes }, (page, size) => note(size.width ?? size));
JS
expect "a check at each size" 0 "PASS size (390px)" checks
report_is '[.checks[].notes] == [["phone"], ["390"]]' "a check at each size"

cat >"$run_dir/checks/plan.mjs" <<'JS'
import { addUser, check } from "./sandbox-checks.mjs";
check("a role", () => addUser("a@f3nation.test", { role: "editor", org: 7 }));
check("a misspelled role", () => addUser("a@f3nation.test", { role: "edtior", org: 7 }));
check("no role", () => addUser("b@f3nation.test"));
JS
expect "roles" 0 "FAIL a misspelled role: a@f3nation.test didn't get the 'edtior' role" checks
report_is '[.checks[].status] == ["pass", "fail", "pass"]' "roles"

# A stand-in for runner.sh that keeps the request the bot was sent, and answers with $ANSWER.
cat >"$PRT_RUNNER" <<'STUB'
[ "$1" = slackbot ] || exit 1
cat >"$SENT"
[ "$ANSWER" != hangs ] || sleep 60
echo "$ANSWER"
STUB
export SENT="$tmp_dir/sent.json" ANSWER='{"window":{"id":"V1"},"windows":[{"id":"V1"}],"unanswered":[],"finished":true}'
jq '.servers = [{app: "api", mode: "dev"}]' "$run_dir/state.json" >"$tmp_dir/state" && mv "$tmp_dir/state" "$run_dir/state.json"
# bot <what to pass to slackbot()>
bot() {
  cat >"$run_dir/checks/plan.mjs" <<JS
import { check, note, slackbot } from "./sandbox-checks.mjs";
const button = (value) => ({ type: "button", action_id: "open_" + value, value });
const window = { id: "V1", blocks: [{ type: "section", block_id: "b", accessory: button("7") }, { type: "actions", elements: [button("8"), button("8")] }] };
check("bot", () => note(slackbot({ team: "T1", user: "U1", ...$1 }).window.id));
check("next", () => {});
JS
  checks
}
expect "a slash command" 0 "PASS bot" bot '{ command: "/help" }'
report_is '.checks[0].notes == ["V1"]' "a slash command"
jq -e '.team == "T1" and .fields.command == "/help" and .fields.user_id == "U1" and .fields.team_id == "T1" and .windows == []' "$SENT" >/dev/null || fail "a slash command sent $(cat "$SENT")"
for click in 7 '"open_7"'; do
  expect "a click on $click" 0 "PASS bot" bot "{ window, click: $click }"
  jq -e '(.fields.payload | fromjson) as $p | [.windows[].id] == ["V1"] and $p.type == "block_actions" and $p.view.id == "V1" and $p.user.id == "U1"
    and $p.actions == [{type: "button", action_id: "open_7", value: "7", block_id: "b"}]' "$SENT" >/dev/null || fail "a click on $click sent $(cat "$SENT")"
done
expect "a click that fits two buttons" 0 'FAIL bot: 2 buttons have the value or action id "8"' bot '{ window, click: 8 }'
expect "a click on no button" 0 'FAIL bot: 0 buttons have' bot '{ window, click: 9 }'
expect "a request that asks for nothing" 0 "FAIL bot: slackbot needs a command" bot '{ window }'
expect "a payload of its own" 0 "PASS bot" bot '{ payload: { type: "view_submission", view: { id: "V9" } } }'
jq -e '(.fields.payload | fromjson) as $p | [.windows[].id] == ["V9"] and $p.type == "view_submission" and $p.team.id == "T1"' "$SENT" >/dev/null || fail "a payload sent $(cat "$SENT")"
ANSWER=hangs SANDBOX_CHECK_SECONDS=1 expect "a bot that never ends" 1 "FAIL bot: slackbot didn't finish in time" bot '{ command: "/help" }'
report_is '(.complete | not) and (.checks | length) == 1 and (.error | contains("may still be running"))' "a bot that never ends"
ANSWER="$(jq -c '.unanswered = ["POST /v1/save"]' <<<"$ANSWER")" expect "a bot whose request got no answer" 1 "PASS bot" bot '{ command: "/help" }'
report_is '(.complete | not) and (.checks | length) == 1 and .checks[0].notes == ["V1"] and (.error | contains("may still be running: POST /v1/save"))' "a bot whose request got no answer"
ANSWER="$(jq -c '.finished = false' <<<"$ANSWER")" expect "a bot that ran out of time" 1 "FAIL bot: the bot was still working" bot '{ command: "/help" }'
report_is '(.complete | not) and (.checks | length) == 1 and (.error | contains("may still be running"))' "a bot that ran out of time"

cat >"$run_dir/checks/plan.mjs" <<'JS'
import { check, slackbot } from "./sandbox-checks.mjs";
check("bot", () => {
  const { window: view } = slackbot({ team: "T1", user: "U1", command: "/form" });
  slackbot({ team: "T1", user: "U1", payload: { type: "view_submission", view: { ...view, typed: true } } });
});
JS
ANSWER='{"window":{"id":"V2"},"windows":[{"id":"V1"},{"id":"V2"}],"unanswered":[],"finished":true}' \
  expect "a form above another window" 0 "PASS bot" checks
jq -e '.windows == [{id: "V1"}, {id: "V2", typed: true}]' "$SENT" >/dev/null || fail "a form above another window sent $(cat "$SENT")"

# withoutChange, on a repository with one changed, one added and one deleted file.
repo="$tmp_dir/repo/wt"
mkdir -p "$repo/app/[id]"
cp -R "$run_dir/checks" "$tmp_dir/repo/"
git_in_repo() { git -C "$repo" -c user.name=test -c user.email=test@f3nation.test -c core.hooksPath=/dev/null -c commit.gpgsign=false "$@"; }
git_in_repo init -q
echo old >"$repo/bot.py"; echo old >"$repo/app/[id]/page.tsx"; echo same >"$repo/same.py"; echo gone >"$repo/gone.py"
echo 'word = "old"' >"$repo/word.py"; echo __pycache__ >"$repo/.gitignore"
git_in_repo add -A && git_in_repo commit -qm before
echo new >"$repo/bot.py"; echo new >"$repo/app/[id]/page.tsx"; echo new >"$repo/added.py"; rm "$repo/gone.py"
echo 'word = "new"' >"$repo/word.py"
git_in_repo add -A && git_in_repo commit -qm after
jq -n --arg wt "$repo" --arg before "$(git_in_repo rev-parse HEAD~1)" --arg after "$(git_in_repo rev-parse HEAD)" \
  '{pr: 7, wt: $wt, merge_base: $before, tested_sha: $after, servers: [{app: "map"}], ports: {}}' >"$tmp_dir/repo/state.json"
cat >"$PRT_RUNNER" <<'STUB'
echo "$1 ${*:3}" >>"$CALLS"
[ "$HOW" != stays ]
STUB
cat >"$tmp_dir/repo/checks/plan.mjs" <<'JS'
import fs from "node:fs";
import { assert, check, note, withoutChange } from "./sandbox-checks.mjs";
const wt = new URL("../wt/", import.meta.url);
const read = (name) => fs.existsSync(new URL(name, wt)) ? fs.readFileSync(new URL(name, wt), "utf8").trim() : "none";
const all = () => ["bot.py", "added.py", "gone.py", "app/[id]/page.tsx"].map(read).join();
const python = ["bot.py", "added.py", "gone.py"];
check("python", async () => { note(await withoutChange(python, all)); note(all()); });
check("a page", async () => { await withoutChange("app/[id]/page.tsx", () => note(all())); note(all()); });
check("throws", () => withoutChange("bot.py", () => assert(false, "it fails without the change")));
check("runs out of time", () => withoutChange("bot.py", () => new Promise(() => {})));
check("after those", () => note(all()));
check("unchanged", () => withoutChange("same.py", () => {}));
JS
: >"$CALLS"
undone() { RESULTS="$run_dir/results" node "$tmp_dir/repo/checks/sandbox-checks.mjs"; }
SANDBOX_CHECK_SECONDS=2 expect "withoutChange" 0 "FAIL unchanged: the pull request doesn't change same.py" undone
report_is '[.checks[].notes] == [["old,none,gone,new", "new,new,none,new"], ["new,new,none,old", "new,new,none,new"], [], [], ["new,new,none,new"], []]' "withoutChange"
report_is '[.checks[].status] == ["pass", "pass", "fail", "fail", "pass", "fail"] and .checks[2].error == "it fails without the change"' "withoutChange"
[ "$(cat "$CALLS")" = "stop map
stop map" ] || fail "withoutChange stopped: $(cat "$CALLS")"
cat >"$tmp_dir/repo/checks/plan.mjs" <<'JS'
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { check, note, withoutChange } from "./sandbox-checks.mjs";
const cwd = fileURLToPath(new URL("../wt/", import.meta.url));
const env = { ...process.env, PYTHONDONTWRITEBYTECODE: "" };
const code = "import sys; sys.pycache_prefix = None; import word; print(word.word)";
const word = () => {
  // As if the file always changed within the same second.
  fs.utimesSync(`${cwd}word.py`, 1700000000, 1700000000);
  note(execFileSync("python3", ["-c", code], { cwd, env, encoding: "utf8" }).trim());
};
check("an import", async () => { word(); await withoutChange("word.py", word); word(); });
JS
expect "an import without the change" 0 "PASS an import" undone
report_is '.checks[0].notes == ["new", "old", "new"]' "an import without the change"
[ -z "$(git_in_repo status --porcelain)" ] || fail "withoutChange left: $(git_in_repo status --porcelain)"
cat >"$tmp_dir/repo/checks/plan.mjs" <<'JS'
import { check, withoutChange } from "./sandbox-checks.mjs";
check("a page", () => withoutChange("app/[id]/page.tsx", () => {}));
check("next", () => {});
JS
HOW=stays expect "withoutChange with an app that can't be stopped" 1 "FAIL a page: stop failed" undone
report_is '(.complete | not) and (.checks | length) == 1' "withoutChange with an app that can't be stopped"

for name in results slackbot; do
  python3 "$script_dir/sandbox-$name.test.py" >"$tmp_dir/py.log" 2>&1 || fail "sandbox-$name: $(cat "$tmp_dir/py.log")"
done

# --- the workflow's safety settings. Its comments, input descriptions and steps may change freely.
# Every other line must be exactly as listed, so a new trigger, job, permission or override fails.
settings() {
  awk '/^ *#/ || /^$/ { next } { sub(/ +#.*/, "") }
    /^        (description|required|type|default|options):/ { next }
    /^    steps:$/ { print; in_steps = 1; next }
    in_steps && /^     / { next }
    { in_steps = 0; print }' "$1"
}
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
      python:
permissions: {}
cache-mode: none
concurrency:
  group: pr-sandbox-test-${{ inputs.sha }}
  cancel-in-progress: false
  queue: max
jobs:
  allow:
    if: >-
      github.repository_owner == 'F3-Nation' &&
      github.ref == 'refs/heads/main' &&
      !github.event.repository.private
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      actions: read
      contents: read
    outputs:
      attempt: ${{ steps.allow.outputs.attempt }}
    steps:
  test:
    needs: allow
    if: needs.allow.outputs.attempt == github.run_attempt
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
  [ "$(grep -c 'github\.token' <<<"$text")" = 2 ] || echo "only the limit and fetch steps may have the token"
  # shellcheck disable=SC2016 # as the workflow has it
  grep -qF 'sandbox.sh allow "$GITHUB_RUN_ID" "$PR" "$SHA"' <<<"$(grep -A1 '^        run: |$' <<<"$text")" \
    || echo "the first job must check the limit of runs"
  [ -n "$pr_step" ] && ! grep -q token <<<"$pr_step" || echo "PR code must not be given a token"
  # An action can hold a token that the workflow doesn't show, as setup-uv does by default.
  [ "$(grep 'uses' <<<"$pr_step" | grep -vcE '^ *(- )?uses: actions/upload-artifact@[0-9a-f]{40}( #.*)?$')" = 0 ] \
    || echo "only the step that saves the results may use an action after PR code runs"
  [ "$(grep -c '^          persist-credentials: false$' <<<"$text")" = "$(grep -c 'uses: actions/checkout@' <<<"$text")" ] \
    || echo "a checkout must not keep a token"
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
PR code that reads the run history|pull-requests: read|actions: read
a test that skips the limit|    needs: allow|    needs: []
a rerun that skips the limit|needs.allow.outputs.attempt == github.run_attempt|needs.allow.result == 'success'
no limit|sandbox.sh allow|sandbox.sh wait
a limit that can't stop the run|sandbox.sh allow "$GITHUB_RUN_ID"|sandbox.sh allow 1
another job|jobs:|jobs:\n  other:\n    runs-on: ubuntu-latest
another secret|secrets.MAPS_TEST_KEY|secrets.TURBO_TOKEN
a second secret|          CHECKS:|          X: ${{ secrets['TURBO_TOKEN'] }}\n          CHECKS:
every secret|          CHECKS:|          X: ${{ toJSON(secrets) }}\n          CHECKS:
a token for PR code|          CHECKS:|          GH_TOKEN: ${{ github.token }}\n          CHECKS:
an action after PR code|      - name: Save results|      - uses: astral-sh/setup-uv@x\n      - name: Save results
an action named like the permitted one|uses: actions/upload-artifact@|uses: third-party-actions/upload-artifact@
an action whose comment names the permitted one|      - name: Save results|      - uses: astral-sh/setup-uv@x # actions/upload-artifact@\n      - name: Save results
an action that isn't pinned to a commit|uses: actions/upload-artifact@|uses: actions/upload-artifact@v7 #
results lost on cancel|always()|!cancelled()
a token kept in the checkout|persist-credentials: false|persist-credentials: true
CHANGES

[ "$failures" -eq 0 ] || { echo "$failures sandbox test(s) failed" >&2; exit 1; }
echo "sandbox tests passed"
