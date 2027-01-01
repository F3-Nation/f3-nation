#!/usr/bin/env bash
# Regression tests for scripts/monitoring/setup-prod-alerts.sh.
# Run directly: bash scripts/monitoring/setup-prod-alerts.test.sh
set -uo pipefail

script_dir="$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
script="${script_dir}/setup-prod-alerts.sh"
# shellcheck source=scripts/monitoring/setup-prod-alerts.sh
. "$script"

failures=0
output=""
status=0

assert_eq() {
  if [ "$2" != "$3" ]; then
    echo "FAIL: $1"
    echo "  expected: $2"
    echo "  actual:   $3"
    failures=$((failures + 1))
  else
    echo "PASS: $1"
  fi
}

# grep reads a here-string, not a pipe. With pipefail, grep -q exiting early on
# a match can kill printf with SIGPIPE on large output, which would turn a match
# into a miss: a false FAIL here and a false PASS in assert_not_contains.
assert_contains() {
  if ! grep -F -q -- "$3" <<<"$2"; then
    echo "FAIL: $1"
    echo "  missing: $3"
    failures=$((failures + 1))
  else
    echo "PASS: $1"
  fi
}

assert_not_contains() {
  if grep -F -q -- "$3" <<<"$2"; then
    echo "FAIL: $1"
    echo "  unexpectedly found: $3"
    failures=$((failures + 1))
  else
    echo "PASS: $1"
  fi
}

# --- project guard, no cloud calls ---

project_list="$(production_project_ids)"
if [ -z "$project_list" ]; then
  echo "FAIL: the script lists no production project"
  failures=$((failures + 1))
fi

while IFS= read -r project; do
  [ -n "$project" ] || continue
  if ! refuse_non_production "$project"; then
    echo "FAIL: production list contains a refused project: ${project}"
    failures=$((failures + 1))
  fi
done <<EOF
$project_list
EOF
echo "PASS: every listed project is allowed"

for refused in f3-api-app-staging f3-slackbot-staging preview-app f3data-nonprod sandbox-test f3-nation-dev; do
  if refuse_non_production "$refused" >/dev/null 2>&1; then
    echo "FAIL: accepted non-production project ${refused}"
    failures=$((failures + 1))
  fi
done
echo "PASS: staging, preview, nonprod, sandbox, and f3-nation-dev are refused"

# --- every watched project gets the counters exactly once ---

# infra/monitoring alerts on each project in its production lists. Each needs
# the counters, from this script or from its production stack's
# alert_metrics, and never from both: the script would change what the stack
# owns. The stacks' project_id is read from the local that sets it.
repo_root="$(cd "${script_dir}/../.." && pwd)"
watched="$(sed -n -e 's/^  slackbot_project = "\([^"]*\)"$/\1/p' -e '/^  other_production_projects = \[$/,/^  \]$/s/^    "\([^"]*\)",$/\1/p' "${repo_root}/infra/monitoring/main.tf" | sort)"
in_stacks=""
for main in "${repo_root}"/apps/*/infra/production/main.tf; do
  if grep -Eq '^  alert_metrics += true$' "$main"; then
    in_stacks="${in_stacks}$(sed -n 's/^  project_id *= "\([^"]*\)"$/\1/p' "$main")
"
  fi
done
# An empty parse would make the comparison below pass on nothing.
if ! grep -q . <<<"$watched" || ! grep -q . <<<"$in_stacks"; then
  echo "FAIL: read no watched projects from infra/monitoring/main.tf or no alert_metrics stacks"
  failures=$((failures + 1))
fi
assert_eq "the script and the stacks together cover every watched project, once each" \
  "$watched" "$(printf '%s\n%s' "$project_list" "$in_stacks" | grep . | sort)"

# --- committed definitions ---

python3 - "$metrics_dir" <<'PY'
import json, re, sys
from pathlib import Path
root = Path(sys.argv[1])
errors = []
if sorted(p.name for p in root.glob("*.json")) != [
    "app-error-count.json",
    "cloudrun-failure-reason-count.json",
    "cloudrun-platform-failure-count.json",
    "error-pipeline-failure-count.json",
]:
    errors.append("metrics directory does not hold exactly the expected counters")
metric = json.loads((root / "app-error-count.json").read_text())
if metric["name"] != "app_error_count":
    errors.append("metric name")
if 'resource.labels.job_name=~"-nonprod$"' not in metric["filter"]:
    errors.append("app_error_count does not exclude -nonprod jobs")
if "jsonPayload.event" not in metric["labelExtractors"]["event"]:
    errors.append("event extractor")
if "jsonPayload.message" not in metric["labelExtractors"]["message_event"]:
    errors.append("message extractor")


def extractor_pattern(expr):
    match = re.search(r'REGEXP_EXTRACT\([^,]+,\s*"(.*)"\)\s*$', expr)
    if not match:
        errors.append("could not read extractor: %s" % expr)
        return None
    return match.group(1)


event_pattern = "[a-z0-9_]+(?:[.][a-z0-9_]+)+"
for key in ("event", "message_event"):
    if "\\" in metric["labelExtractors"][key]:
        errors.append("%s extractor has a backslash escape the Logging parser can reject" % key)
    pattern = extractor_pattern(metric["labelExtractors"][key])
    if pattern is None:
        continue
    compiled = re.compile(pattern)
    if compiled.groups != 1:
        errors.append("%s has %s capture groups" % (key, compiled.groups))
    matched = compiled.match("auth.register.f3_api_failed")
    if matched is None or matched.group(1) != "auth.register.f3_api_failed":
        errors.append("%s drops auth.register.f3_api_failed" % key)
    if event_pattern not in pattern:
        errors.append("%s regex is not the one-group digit pattern" % key)
platform = json.loads((root / "cloudrun-failure-reason-count.json").read_text())
for phrase in (
    "The user provided container failed to start",
    "Application exec likely failed",
    "The instance was not started",
    "the instance could not start successfully",
):
    if '"%s"' % phrase not in platform["filter"]:
        errors.append("platform filter missing startup phrase: %s" % phrase)
if "Memory limit of" not in platform["filter"]:
    errors.append("platform filter missing memory phrase")
if 'Container called exit\\(([1-9][0-9]*)\\)' not in platform["filter"]:
    errors.append("platform filter exit regex escaped wrong: %s" % platform["filter"])
if 'resource.labels.job_name=~"-nonprod$"' not in platform["filter"]:
    errors.append("platform filter does not exclude -nonprod jobs")
# The alert names a platform failure by its reason, so every kind of line the
# filter counts has to yield one.
reason = platform["labelExtractors"]["reason"]
if "\\" in reason:
    errors.append("reason extractor has a backslash escape the Logging parser can reject")
reason_pattern = extractor_pattern(reason)
if reason_pattern is not None:
    compiled = re.compile(reason_pattern)
    if compiled.groups != 1:
        errors.append("reason has %s capture groups" % compiled.groups)
    for line, expected in (
        ("Memory limit of 512 MiB exceeded with 530 MiB used.", "Memory limit of 512 MiB exceeded"),
        ("Memory limit of 2 GiB exceeded", "Memory limit of 2 GiB exceeded"),
        ("The instance was using too much memory and was terminated", "using too much memory and was terminated"),
        ("The request was aborted because there was no available instance", "no available instance"),
        ("aborted after waiting too long for an available instance", "waiting too long for an available instance"),
        ("Container called exit(1).", "Container called exit(1)"),
        ("The user provided container failed to start", "failed to start"),
        ("Application exec likely failed", "Application exec likely failed"),
        ("The instance was not started", "The instance was not started"),
        ("the instance could not start successfully", "the instance could not start successfully"),
    ):
        matched = compiled.search(line)
        if matched is None or matched.group(1) != expected:
            errors.append("reason extractor misses: %s" % line)
pipeline = json.loads((root / "error-pipeline-failure-count.json").read_text())
if 'resource.labels.job_name=~"-nonprod$"' not in pipeline["filter"]:
    errors.append("pipeline filter does not exclude -nonprod jobs")
if "observability.capture_exception_failed" not in pipeline["filter"]:
    errors.append("pipeline filter")
if "posthog.capture_exception_failed" not in pipeline["filter"]:
    errors.append("pipeline filter posthog")
if errors:
    print("\n".join(errors))
    sys.exit(1)
print("definitions ok")
PY
assert_eq "committed metric definitions" "0" "$?"

# --- subprocess runs against a stub gcloud ---

work="$(mktemp -d "${TMPDIR:-/tmp}/setup-prod-alerts-test.XXXXXX")"
trap 'rm -rf "$work"' EXIT
stub_bin="${work}/bin"
mkdir -p "$stub_bin"

cat >"${stub_bin}/gcloud" <<'EOF'
#!/usr/bin/env bash
echo "gcloud $*" >>"${STUB_LOG}"
args="$*"
# Writes are refused unless this run opted in. Dry-run always refuses, even if
# the opt-in was left set.
case "$args" in
  *"logging metrics create"*|*"logging metrics update"*)
    if [ "${STUB_DRY_RUN:-0}" = "1" ] || [ "${STUB_ALLOW_WRITES:-0}" != "1" ]; then
      echo "blocked write: $args" >>"${STUB_LOG}"
      echo "stub refuses mutating gcloud: $args" >&2
      exit 99
    fi
    ;;
esac
if printf '%s' "$args" | grep -q "logging metrics describe"; then
  if [ -n "${STUB_DESCRIBE_ERROR:-}" ]; then
    printf '%s\n' "${STUB_DESCRIBE_ERROR}" >&2
    exit 1
  fi
  if [ "${STUB_METRIC_EXISTS:-0}" = "1" ]; then
    exit 0
  fi
  echo "NOT_FOUND" >&2
  exit 1
fi
if printf '%s' "$args" | grep -q "logging metrics create"; then
  exit "${STUB_METRIC_CREATE_STATUS:-0}"
fi
if printf '%s' "$args" | grep -q "logging metrics update"; then
  exit 0
fi
echo "unexpected gcloud: $args" >>"${STUB_LOG}"
exit 1
EOF
chmod +x "${stub_bin}/gcloud"

run_script() {
  : >"${work}/stub.log"
  # env -i drops BASH_ENV, HOME, and any SDK bin a caller shell prepended.
  output="$(
    env -i \
      PATH="${safe_path}" \
      HOME="${work}/home" \
      TMPDIR="${work}" \
      STUB_LOG="${work}/stub.log" \
      STUB_METRIC_EXISTS="${STUB_METRIC_EXISTS:-0}" \
      STUB_METRIC_CREATE_STATUS="${STUB_METRIC_CREATE_STATUS:-0}" \
      STUB_ALLOW_WRITES="${STUB_ALLOW_WRITES:-0}" \
      STUB_DRY_RUN="${STUB_DRY_RUN:-0}" \
      STUB_DESCRIBE_ERROR="${STUB_DESCRIBE_ERROR:-}" \
      "$BASH" "$script" "$@" </dev/null 2>&1
  )"
  status="$?"
}

count_log() {
  grep -c -F -- "$1" "${work}/stub.log" || true
}

# PATH for every script run: the stub, then only the tools the script needs.
# No directory on this PATH contains the real gcloud.
tools="${work}/tools"
mkdir -p "$tools" "${work}/empty" "${work}/home"
for tool in python3 grep sed mktemp chmod cat rm mkdir printf dirname; do
  src="$(command -v "$tool")"
  ln -s "$src" "${tools}/${tool}"
done
ln -s "$BASH" "${tools}/bash"
safe_path="${stub_bin}:${tools}"

if [ -e "${tools}/gcloud" ] || [ -e "${work}/empty/gcloud" ]; then
  echo "FAIL: test PATH contains a gcloud outside the stub"
  failures=$((failures + 1))
else
  echo "PASS: test tool dirs have no gcloud"
fi
resolved="$(PATH="${safe_path}" command -v gcloud)"
assert_eq "script PATH resolves gcloud to the stub" "${stub_bin}/gcloud" "$resolved"

# help does not touch gcloud, and does not inherit the caller environment
output="$(
  env -i PATH="${safe_path}" HOME="${work}/home" TMPDIR="${work}" \
    "$BASH" "$script" --help </dev/null 2>&1
)"
status="$?"
assert_eq "help exits 0" "0" "$status"
assert_contains "help mentions dry-run" "$output" "--dry-run"

output="$(
  env -i PATH="${safe_path}" HOME="${work}/home" TMPDIR="${work}" \
    "$BASH" "$script" --nope </dev/null 2>&1
)"
status="$?"
assert_eq "unknown argument exits 1" "1" "$status"

# require_tools only. The directory exists and is the whole PATH, so this cannot
# fall through to /usr/bin/gcloud or the Homebrew gcloud.
output="$(PATH="${work}/empty" require_tools 2>&1)"
status="$?"
assert_eq "missing gcloud exits 1" "1" "$status"
assert_contains "missing gcloud explains itself" "$output" "gcloud is not on PATH"

: >"${work}/stub.log"
STUB_LOG="${work}/stub.log" STUB_DRY_RUN=1 PATH="${safe_path}" \
  "${stub_bin}/gcloud" logging metrics create app_error_count >/dev/null 2>&1
write_status="$?"
assert_eq "dry-run marker makes the stub refuse a write" "99" "$write_status"
assert_contains "refused write is logged" "$(cat "${work}/stub.log")" "blocked write:"

# A caller BASH_ENV can prepend the gcloud SDK. The script under test must not
# see it.
tripwire_bin="${work}/tripwire-bin"
mkdir -p "$tripwire_bin"
cat >"${tripwire_bin}/gcloud" <<'EOF'
#!/usr/bin/env bash
echo "TRIPWIRE_GCLOUD" >>"${STUB_LOG}"
exit 99
EOF
chmod +x "${tripwire_bin}/gcloud"
cat >"${work}/bash-env.sh" <<EOF
export PATH="${tripwire_bin}:\$PATH"
EOF
STUB_METRIC_EXISTS=0
STUB_METRIC_CREATE_STATUS=0
STUB_ALLOW_WRITES=1
STUB_DRY_RUN=0
BASH_ENV="${work}/bash-env.sh" run_script
assert_eq "bash env does not change the script exit" "0" "$status"
assert_not_contains "bash env tripwire gcloud is not called" "$(cat "${work}/stub.log")" "TRIPWIRE_GCLOUD"

# first run creates every counter in every listed project
run_script
assert_eq "create path exits 0" "0" "$status"
assert_eq "creates 24 metrics" "24" "$(count_log "logging metrics create")"
assert_eq "does not update metrics on first run" "0" "$(count_log "logging metrics update")"
assert_contains "creates from the module's definitions" "$(cat "${work}/stub.log")" "--config-from-file=${metrics_dir}/app-error-count.json"
for managed in f3-api-app f3-me-app; do
  assert_not_contains "leaves ${managed}'s counters to its stack" "$(cat "${work}/stub.log")" "--project=${managed}"
done
assert_eq "makes no unexpected gcloud call" "0" "$(count_log "unexpected gcloud")"

# re-run updates in place
STUB_METRIC_EXISTS=1
run_script
assert_eq "re-run exits 0" "0" "$status"
assert_eq "re-run updates metrics" "24" "$(count_log "logging metrics update")"
assert_eq "re-run does not create metrics" "0" "$(count_log "logging metrics create")"

# dry-run reads and changes nothing, on both the create and the update path
STUB_METRIC_EXISTS=0
STUB_ALLOW_WRITES=0
STUB_DRY_RUN=1
run_script --dry-run
assert_eq "dry-run exits 0" "0" "$status"
assert_contains "dry-run says it would create a metric" "$output" "dry-run: create metric app_error_count in f3-slackbot"
assert_not_contains "dry-run blocks no write" "$(cat "${work}/stub.log")" "blocked write:"

STUB_METRIC_EXISTS=1
run_script --dry-run
assert_eq "dry-run update path exits 0" "0" "$status"
assert_contains "dry-run says it would update a metric" "$output" "dry-run: update metric app_error_count in f3-slackbot"
assert_not_contains "dry-run update path blocks no write" "$(cat "${work}/stub.log")" "blocked write:"

# a read error other than NOT_FOUND stops the script, with tokens scrubbed
STUB_METRIC_EXISTS=0
STUB_DESCRIBE_ERROR="PERMISSION_DENIED for Bearer ya29.LEAKED"
run_script --dry-run
assert_eq "describe permission error exits 1" "1" "$status"
assert_contains "describe permission error names the read" "$output" "Could not read metric"
assert_not_contains "describe error does not echo the token" "$output" "ya29.LEAKED"
STUB_DESCRIBE_ERROR=

# metric create failure stops the script
STUB_DRY_RUN=0
STUB_ALLOW_WRITES=1
STUB_METRIC_CREATE_STATUS=1
run_script
assert_eq "metric create failure exits 1" "1" "$status"
assert_contains "metric failure names the metric" "$output" "Could not create metric"
assert_eq "metric create failure stops at the first failure" "1" "$(count_log "logging metrics create")"
STUB_METRIC_CREATE_STATUS=0

# CDPATH does not leak into script_dir. The single quotes are for the inner shell.
# shellcheck disable=SC2016
cdpath_dir="$(
  cd "${script_dir}/../.." \
    && env -i PATH="${safe_path}" CDPATH=. "$BASH" -c \
      '. scripts/monitoring/setup-prod-alerts.sh; printf "%s" "$script_dir"'
)"
# pwd -P on both sides, so a symlinked checkout path (macOS /tmp) still compares.
assert_eq "CDPATH does not change script_dir" \
  "$(cd "$script_dir" && pwd -P)" "$(cd "$cdpath_dir" 2>/dev/null && pwd -P)"

if [ "$failures" -gt 0 ]; then
  echo "${failures} test(s) failed."
  exit 1
fi

echo "All setup-prod-alerts.sh tests passed."
