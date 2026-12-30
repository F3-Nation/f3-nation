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
filter=. path=""
while [ $# -gt 0 ]; do
  case "$1" in
    --jq) filter="$2"; shift ;;
    --input) cat >"$GH_DIR/sent.json"; shift ;;
    repos/*) path="$1" ;;
  esac
  shift
done
case "$path" in
  */dispatches) file=dispatch ;; */workflows/*/runs) file=runs ;; */pulls/*) file=pull ;;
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
expect "results" 0 "COMPLETE=yes" sandbox results 123 7 "$sha" "$tmp_dir/out"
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

python3 "$script_dir/sandbox-results.test.py" >"$tmp_dir/py.log" 2>&1 || fail "sandbox-results: $(cat "$tmp_dir/py.log")"

# --- the workflow's safety settings, without its comments
grep -v '^ *#' "$workflow" >"$tmp_dir/workflow.yml"
workflow="$tmp_dir/workflow.yml"
has() { grep -qE -- "$1" "$workflow" || fail "pr-sandbox-test.yml: $2"; }
has '^cache-mode: none$' "must not be able to write to main's cache"
has '^permissions: \{\}$' "must start with no permissions"
has "github\.ref == 'refs/heads/main'" "must run from main only"
has '^ +!github\.event\.repository\.private$' "must not run where minutes are billed"
has '^    runs-on: ubuntu-latest$' "must use the free GitHub-hosted machine"
has '^    timeout-minutes: 45$' "must stop after 45 minutes"
has '^          persist-credentials: false$' "must not leave a token in the checkout"
! grep -nE '^ +[a-z-]+: write|id-token|environment:|self-hosted|pull_request:|pull_request_target' "$workflow" >&2 \
  || fail "pr-sandbox-test.yml: has a permission, trigger or machine it must not have"
secrets=$(grep -oE 'secrets[.[][A-Za-z_"'\'']+' "$workflow" | sort -u)
[ "$secrets" = secrets.MAPS_TEST_KEY ] || fail "pr-sandbox-test.yml: the Maps test key is the only secret allowed, found: $secrets"
[ "$(grep -c 'github\.token' "$workflow")" = 1 ] || fail "pr-sandbox-test.yml: only the fetch step may have the token"
! awk '/- name: Install, start and check/ { on = 1 } on' "$workflow" | grep -n 'token' >&2 \
  || fail "pr-sandbox-test.yml: PR code must not be given a token"

[ "$failures" -eq 0 ] || { echo "$failures sandbox test(s) failed" >&2; exit 1; }
echo "sandbox tests passed"
