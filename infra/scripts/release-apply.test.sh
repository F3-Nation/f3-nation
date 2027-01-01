#!/usr/bin/env bash
# Tests for release-apply.sh: it applies only the plan it listed, passes the
# release tag, stops at the first failed step, never prints an error's
# detail, and runs nothing when the secret check fails. With --plan-only it
# writes the change list and applies nothing; with --published it applies
# only a plan whose change list matches the published one.
# `tofu` is replaced by a stub that logs each subcommand with its arguments
# to calls.log, prints $PLAN_JSON (or the file $PLAN_FILE names) for
# `show -json`, and for the subcommand in
# $TOFU_FAIL prints an error diagnostic whose detail is secret and fails.
# Run directly: bash infra/scripts/release-apply.test.sh
set -uo pipefail

if ! command -v jq >/dev/null 2>&1; then
  echo "FAIL: jq is required" >&2
  exit 1
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
failures=0

tmp_dir=""
trap 'if [[ -n "$tmp_dir" ]]; then rm -rf "$tmp_dir"; fi' EXIT
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/release-apply-test.XXXXXX")" || exit 1
mkdir -p "$tmp_dir/bin" "$tmp_dir/stack"

cat >"$tmp_dir/bin/tofu" <<'STUB'
#!/usr/bin/env bash
shift # -chdir=...
cmd="$1"
shift
echo "${cmd} $*" >>"$(dirname "$0")/calls.log"
if [[ "${cmd}" == "${TOFU_FAIL:-none}" ]]; then
  if [[ -n "${INIT_PLAIN:-}" ]]; then
    printf '\nError: Backend initialization required: bucket-path/secret-name\n\n' >&2
  else
    printf '╷\n│ Error: Failed to get existing workspaces: member-name@example.iam lacks storage.objects.list\n│\n╵\n' >&2
  fi
  echo '{"@level":"error","diagnostic":{"summary":"Error creating Service","detail":"member-name@example.iam lacks permission","address":"module.app.google_cloud_run_v2_service.this"}}'
  exit 1
fi
if [[ "${cmd}" == show ]]; then
  if [[ -n "${PLAN_FILE:-}" ]]; then cat "${PLAN_FILE}"; else echo "${PLAN_JSON}"; fi
fi
exit 0
STUB
chmod +x "$tmp_dir/bin/tofu"

plan='{"resource_changes":[{"address":"module.app.google_cloud_run_v2_service.this","change":{"actions":["update"]}}]}'

# Options passed before the positional arguments, such as --plan-only <file>.
opts=()

# Runs release-apply.sh; sets $status, $out (stdout), $summary and $calls.
run() {
  : >"$tmp_dir/bin/calls.log"
  : >"$tmp_dir/summary"
  status=0
  out="$(PATH="$tmp_dir/bin:$PATH" PLAN_JSON="${2-$plan}" TOFU_FAIL="${1-none}" \
    bash "$script_dir/release-apply.sh" ${opts[@]+"${opts[@]}"} "$tmp_dir/stack" me@1.2.3 "$tmp_dir/summary" 2>&1)" || status=$?
  summary="$(cat "$tmp_dir/summary")"
  calls="$(cut -d' ' -f1 "$tmp_dir/bin/calls.log" | tr '\n' ';')"
}

assert_eq() {
  if [[ "$2" != "$3" ]]; then
    echo "FAIL: $1"
    echo "  expected: $2"
    echo "  actual:   $3"
    failures=$((failures + 1))
  else
    echo "PASS: $1"
  fi
}

assert_contains() {
  if [[ "$3" != *"$2"* ]]; then
    echo "FAIL: $1 (missing: $2)"
    sed 's/^/    /' <<<"$3"
    failures=$((failures + 1))
  else
    echo "PASS: $1"
  fi
}

run
assert_eq "plans, lists and applies the plan" "0 init;plan;show;apply;" "$status $calls"
assert_contains "the summary lists the changes" "update module.app.google_cloud_run_v2_service.this" "$summary"
logged="$(cat "$tmp_dir/bin/calls.log")"
assert_contains "init refuses to change the lock file" "init -no-color -input=false -lockfile=readonly" "$logged"
assert_contains "the plan gets the release tag" "-var release=me@1.2.3 -out=tfplan" "$logged"
assert_contains "the plan waits for a held lock" "plan -input=false -lock-timeout=5m" "$logged"
assert_contains "apply applies the saved plan, not a new one" "apply -input=false -lock-timeout=5m -json tfplan" "$logged"

run none '{}'
assert_contains "a plan with no changes says so" "No changes." "$summary"

run init
assert_eq "a failed init stops before planning" "1 init;" "$status $calls"
assert_contains "a failed init is reported" "tofu init failed" "$summary"
assert_contains "a failed init names its boxed error" "- Failed to get existing workspaces" "$summary"
if [[ "$out$summary" == *"member-name@example.iam"* ]]; then
  echo "FAIL: a failed init carries its error's detail"
  failures=$((failures + 1))
else
  echo "PASS: a failed init never carries its error's detail"
fi

INIT_PLAIN=1 run init
assert_contains "a failed init names its unboxed error" "- Backend initialization required" "$summary"
if [[ "$out$summary" == *"bucket-path"* ]]; then
  echo "FAIL: an unboxed init error carries its detail"
  failures=$((failures + 1))
else
  echo "PASS: an unboxed init error never carries its detail"
fi

run plan
assert_eq "a failed plan stops before applying" "1 init;plan;" "$status $calls"
assert_contains "a failed plan lists each error and its address" \
  "- Error creating Service (module.app.google_cloud_run_v2_service.this)" "$summary"

run none '{"resource_changes":[{"address":"module.app.google_service_account.runtime","change":{"actions":["delete","create"]}}]}'
assert_eq "a plan that replaces a resource stops before applying" "1 init;plan;show;" "$status $calls"
assert_contains "a replacing plan is reported" "deletes or replaces a resource" "$summary"
assert_contains "a replacing plan names the check" "the delete check failed for me@1.2.3" "$summary"
run none '{"resource_changes":[{"address":"module.app.google_service_account.runtime","change":{"actions":["delete"]}}]}'
assert_eq "a plan that deletes a resource stops before applying" "1 init;plan;show;" "$status $calls"
run none '{"resource_changes":[{"address":"module.app.google_service_account.runtime","change":{"actions":["create","delete"]}}]}'
assert_eq "a create-before-destroy replace stops before applying" "1 init;plan;show;" "$status $calls"

# A log-based metric may be replaced, which is how it gains a label.
metric='module.app.module.alert_metrics[0].google_logging_metric.this[\"c\"]'
for actions in '"delete","create"' '"create","delete"'; do
  run none "{\"resource_changes\":[{\"address\":\"$metric\",\"change\":{\"actions\":[$actions]}}]}"
  assert_eq "replacing a log metric ($actions) applies" "0 init;plan;show;apply;" "$status $calls"
done
run none "{\"resource_changes\":[{\"address\":\"$metric\",\"change\":{\"actions\":[\"delete\"]}}]}"
assert_eq "deleting a log metric stops before applying" "1 init;plan;show;" "$status $calls"
run none "{\"resource_changes\":[{\"address\":\"$metric\",\"change\":{\"actions\":[\"delete\",\"create\"]}},{\"address\":\"module.app.google_service_account.runtime\",\"change\":{\"actions\":[\"delete\",\"create\"]}}]}"
assert_eq "a log metric's replacement doesn't let another one through" "1 init;plan;show;" "$status $calls"

run none '{"resource_changes":[{"address":"module.app.google_cloud_run_v2_service.this","change":{"actions":["update"]}}],"output_changes":{"old_output":{"actions":["delete"]}}}'
assert_eq "a removed output doesn't stop the apply" "0 init;plan;show;apply;" "$status $calls"

# A change list far larger than a pipe's buffer, with the replacement first.
jq -nc '{resource_changes: ([{address: "module.app.google_service_account.runtime", change: {actions: ["delete", "create"]}}] + [range(20000) | {address: "module.app.google_project_iam_member.m\(.)", change: {actions: ["update"]}}])}' >"$tmp_dir/big.json"
PLAN_FILE="$tmp_dir/big.json" run none
unset PLAN_FILE
assert_eq "a large plan that replaces a resource first stops before applying" "1 init;plan;show;" "$status $calls"

run show
assert_eq "a change list that can't be built stops before applying" "1 init;plan;show;" "$status $calls"
assert_contains "a failed change list is reported" "the change list failed to build" "$summary"

run apply
assert_eq "a failed apply fails" "1 init;plan;show;apply;" "$status $calls"
assert_contains "a failed apply is reported" "apply failed for me@1.2.3" "$summary"
if [[ "$out$summary" == *"member-name@example.iam"* ]]; then
  echo "FAIL: the output carries an error's detail"
  failures=$((failures + 1))
else
  echo "PASS: the output never carries an error's detail"
fi

printf 'resource "google_service_account_key" "k" {}\n' >"$tmp_dir/stack/key.tf"
run
assert_eq "a block that would put a secret in state stops before any tofu call" "1 " "$status $calls"
assert_contains "the summary names the failed check" "the secret check failed for me@1.2.3" "$summary"
assert_contains "the summary points at the check's own error" "its ::error:: line in the job log names the cause" "$summary"
assert_contains "the output names the block" "key.tf:1: resource google_service_account_key" "$out"
rm "$tmp_dir/stack/key.tf"

# --plan-only: the pre-approval plan, as the read-only plan account.
opts=(--plan-only "$tmp_dir/list")
rm -f "$tmp_dir/list"
run
assert_eq "plan-only plans and lists, and never applies" "0 init;plan;show;" "$status $calls"
assert_eq "plan-only writes the change list" "update module.app.google_cloud_run_v2_service.this" "$(cat "$tmp_dir/list")"
assert_contains "plan-only lists the changes in the summary" "update module.app.google_cloud_run_v2_service.this" "$summary"
assert_contains "plan-only says nothing was applied" "Not applied:" "$summary"
logged="$(cat "$tmp_dir/bin/calls.log")"
assert_contains "plan-only takes no state lock" "plan -lock=false -input=false" "$logged"
assert_contains "plan-only plans with an image no service runs" "-var placeholder_image=us-docker.pkg.dev/cloudrun/container/hello:release-apply-plan-only" "$logged"
assert_contains "plan-only plans with the release tag" "-var release=me@1.2.3" "$logged"

run none '{}'
assert_eq "plan-only with no changes writes an empty list" "0 " "$status $(cat "$tmp_dir/list")"

rm -f "$tmp_dir/list"
run plan
assert_eq "a failed plan-only plan writes no list" "1 no list" "$status $([[ -e "$tmp_dir/list" ]] && echo list || echo no list)"

run none '{"resource_changes":[{"address":"module.app.google_service_account.runtime","change":{"actions":["delete","create"]}}]}'
assert_eq "plan-only fails a plan the deploy would refuse" "1 init;plan;show;" "$status $calls"

# --published: the deploy after approval applies only the published changes.
update_line="update module.app.google_cloud_run_v2_service.this"
opts=(--published "$tmp_dir/published")
printf '%s\n' "$update_line" >"$tmp_dir/published"
run
assert_eq "a plan matching the published list applies" "0 init;plan;show;apply;" "$status $calls"
logged="$(cat "$tmp_dir/bin/calls.log")"
if [[ "$logged" == *placeholder_image* ]]; then
  echo "FAIL: the deploy plans with a placeholder image"
  failures=$((failures + 1))
else
  echo "PASS: the deploy plans with the release's own image"
fi

printf '%s\n' "update module.app.google_project_iam_member.m" "$update_line" >"$tmp_dir/published"
run none '{"resource_changes":[{"address":"module.app.google_cloud_run_v2_service.this","change":{"actions":["update"]}},{"address":"module.app.google_project_iam_member.m","change":{"actions":["update"]}}]}'
assert_eq "the published list's order doesn't matter" "0 init;plan;show;apply;" "$status $calls"

printf '%s\n' "$update_line" >"$tmp_dir/published"
run none '{"resource_changes":[{"address":"module.app.google_cloud_run_v2_service.this","change":{"actions":["update"]}},{"address":"module.app.google_project_iam_member.m","change":{"actions":["create"]}}]}'
assert_eq "a change that wasn't published stops before applying" "1 init;plan;show;" "$status $calls"
assert_contains "the summary names the unpublished change" "- not published: create module.app.google_project_iam_member.m" "$summary"
assert_contains "the summary says how to go on" "re-run the plan-prod job" "$summary"

printf '%s\n' "$update_line" "create module.app.google_project_iam_member.m" >"$tmp_dir/published"
run
assert_eq "a published change the plan lacks stops before applying" "1 init;plan;show;" "$status $calls"
assert_contains "the summary names the missing change" "- published, not planned: create module.app.google_project_iam_member.m" "$summary"

printf '%s\n' "create module.app.google_cloud_run_v2_service.this" >"$tmp_dir/published"
run
assert_eq "a different action on a published address stops before applying" "1 init;plan;show;" "$status $calls"

# The placeholder image always lists the service's update; a retry with the
# same image after a partial apply plans none.
printf '%s\n' "$update_line" "update module.app.google_project_iam_member.m" >"$tmp_dir/published"
run none '{"resource_changes":[{"address":"module.app.google_project_iam_member.m","change":{"actions":["update"]}}]}'
assert_eq "a published service update the plan lacks still applies" "0 init;plan;show;apply;" "$status $calls"
printf '%s\n' "update module.app.google_project_iam_member.m" >"$tmp_dir/published"
run none '{"resource_changes":[{"address":"module.app.google_cloud_run_v2_service.this","change":{"actions":["update"]}},{"address":"module.app.google_project_iam_member.m","change":{"actions":["update"]}}]}'
assert_eq "an unpublished service update stops before applying" "1 init;plan;show;" "$status $calls"

# Only the service's own update is exempt.
for line in "update module.app.google_project_iam_member.m" \
  "create module.app.google_cloud_run_v2_service.this" \
  "update module.app.google_cloud_run_v2_service_iam_policy.this"; do
  printf '%s\n' "$line" >"$tmp_dir/published"
  run none '{}'
  assert_eq "a published '$line' the plan lacks stops before applying" "1 init;plan;show;" "$status $calls"
done

# A comparison that can't run must stop the deploy.
printf '#!/usr/bin/env bash\nexit 2\n' >"$tmp_dir/bin/comm"
chmod +x "$tmp_dir/bin/comm"
: >"$tmp_dir/published"
run
assert_eq "a failed comparison stops before applying" "1 init;plan;show;" "$status $calls"
rm "$tmp_dir/bin/comm"

: >"$tmp_dir/published"
run none '{}'
assert_eq "an empty plan matching an empty published list applies" "0 init;plan;show;apply;" "$status $calls"

rm -f "$tmp_dir/published"
run
assert_eq "a missing published list stops before any tofu call" "1 " "$status $calls"
assert_contains "a missing published list is reported" "the published change list can't be read" "$summary"

opts=(--published)
run
assert_eq "--published without a file is a usage error" "2 " "$status $calls"
opts=(--published "")
run
assert_eq "--published with an empty file name is a usage error" "2 " "$status $calls"
opts=(--plan-only "")
run
assert_eq "--plan-only with an empty file name is a usage error" "2 " "$status $calls"
opts=(--plan-only "$tmp_dir/list" --published "$tmp_dir/published")
run
assert_eq "--plan-only and --published together are a usage error" "2 " "$status $calls"
opts=()

if [[ "$failures" -ne 0 ]]; then
  echo "${failures} test(s) failed"
  exit 1
fi
