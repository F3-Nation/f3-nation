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
assert_eq "eight production projects" "8" "$(printf '%s\n' "$project_list" | grep -c .)"
assert_eq "scoping project is f3data" "f3data" "$SCOPING_PROJECT"
assert_eq "slack channel is #prod-alerts" "#prod-alerts" "$SLACK_CHANNEL_NAME"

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

# --- committed definitions ---

python3 - "$script_dir" "$project_list" <<'PY'
import json, re, sys
from pathlib import Path
root = Path(sys.argv[1])
errors = []
# Alert policies refuse != and functions such as one_of() on project_id, so
# "every production project but f3-slackbot" is an OR of equalities. It must
# list every other project the script lists: the metrics scope plus f3data,
# the scoping project.
other_projects = sorted(p for p in sys.argv[2].split() if p != "f3-slackbot")
PROJECT_EQ = r'resource\.label\.project_id="[^"]+"'
PROJECT_GROUP = re.compile(r"\((%s(?:\s+OR\s+%s)*)\)" % (PROJECT_EQ, PROJECT_EQ))


def pinned_projects(filt):
    """The projects a filter matches, or None unless it pins them as one
    equality or one parenthesized group of equalities joined only by OR."""
    total = filt.count("project_id")
    groups = PROJECT_GROUP.findall(filt)
    if len(groups) == 1:
        found = re.findall(r'project_id="([^"]+)"', groups[0])
    elif not groups and total == 1:
        found = re.findall(r'resource\.label\.project_id="([^"]+)"', filt)
    else:
        return None
    return sorted(found) if len(found) == total else None


group_terms = ['resource.label.project_id="%s"' % p for p in other_projects]
or_group = 'metric.type="x" AND (%s)' % " OR ".join(group_terms)
and_group = 'metric.type="x" AND (%s)' % " AND ".join(group_terms)
if pinned_projects(or_group) != other_projects:
    errors.append("an OR group of the other projects is not read as those projects")
if pinned_projects(and_group) is not None:
    errors.append("an AND group of the other projects is accepted as a project pin")
if pinned_projects('metric.type="x" AND resource.label.project_id="f3-slackbot"') != ["f3-slackbot"]:
    errors.append("a single project equality is not read as that project")

repeated = json.loads((root / "policies" / "repeated-app-error.json").read_text())
if repeated["notificationChannels"] != []:
    errors.append("repeated policy must not bake in a channel id")
for condition in repeated["conditions"]:
    threshold = condition["conditionThreshold"]
    if "project_id!=" in threshold["filter"] or "project_id=one_of" in threshold["filter"]:
        errors.append("%s uses a project filter alert policies refuse" % condition["displayName"])
        continue
    pinned = pinned_projects(threshold["filter"])
    if pinned == ["f3-slackbot"]:
        want = 29
    elif pinned == other_projects:
        want = 4
    else:
        errors.append("condition %s has no project pin" % condition["displayName"])
        continue
    if threshold["thresholdValue"] != want:
        errors.append(
            "%s threshold is %s" % (condition["displayName"], threshold["thresholdValue"])
        )
modes = {
    condition["conditionThreshold"]["evaluationMissingData"]
    for condition in repeated["conditions"]
}
if modes != {"EVALUATION_MISSING_DATA_INACTIVE"}:
    errors.append("repeated-app-error missing-data mode is %s" % modes)
pairs = set()
for condition in repeated["conditions"]:
    filt = condition["conditionThreshold"]["filter"]
    pinned = pinned_projects(filt)
    if pinned == ["f3-slackbot"]:
        scope = "slackbot"
    elif pinned == other_projects:
        scope = "other"
    else:
        continue
    kinds = [
        kind
        for kind in ("cloud_run_revision", "cloud_run_job")
        if 'resource.type="%s"' % kind in filt
    ]
    if len(kinds) != 1:
        errors.append("%s pins resource types %s" % (condition["displayName"], kinds))
        continue
    pairs.add((scope, kinds[0]))
want_pairs = {
    (scope, kind)
    for scope in ("slackbot", "other")
    for kind in ("cloud_run_revision", "cloud_run_job")
}
if pairs != want_pairs:
    errors.append("repeated conditions cover %s, not %s" % (sorted(pairs), sorted(want_pairs)))
comparisons = [
    condition["conditionThreshold"]["comparison"] for condition in repeated["conditions"]
]
if comparisons != ["COMPARISON_GT"] * 4:
    errors.append("repeated comparisons are %s" % comparisons)
joined = json.dumps(repeated)
if "webhook" in joined.lower():
    errors.append("webhook channel is not allowed")
filters = " ".join(
    condition["conditionThreshold"]["filter"] for condition in repeated["conditions"]
)
if 'resource.label.project_id="f3-slackbot"' not in filters:
    errors.append("slackbot threshold is not pinned to project f3-slackbot")
metric = json.loads((root / "metrics" / "app-error-count.json").read_text())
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
platform = json.loads((root / "metrics" / "cloudrun-platform-failure-count.json").read_text())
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
pipeline = json.loads((root / "metrics" / "error-pipeline-failure-count.json").read_text())
if 'resource.labels.job_name=~"-nonprod$"' not in pipeline["filter"]:
    errors.append("pipeline filter does not exclude -nonprod jobs")
if "observability.capture_exception_failed" not in pipeline["filter"]:
    errors.append("pipeline filter")
if "posthog.capture_exception_failed" not in pipeline["filter"]:
    errors.append("pipeline filter posthog")
for path in (root / "policies").glob("*.json"):
    policy = json.loads(path.read_text())
    if policy.get("notificationChannels") != []:
        errors.append("%s has a channel baked in" % path.name)
    if "staging" in json.dumps(policy).lower():
        errors.append("%s mentions staging" % path.name)
    if "COMPARISON_GE" in json.dumps(policy):
        errors.append("%s still uses COMPARISON_GE" % path.name)
    for condition in policy["conditions"]:
        threshold = condition["conditionThreshold"]
        if "evaluationMissingData" in threshold:
            duration = threshold.get("duration", "0s")
            seconds = int(duration[:-1]) if re.fullmatch(r"[0-9]+s", duration) else -1
            if seconds < 60:
                errors.append(
                    "%s %s sets evaluationMissingData with duration %s; it needs 60s or more"
                    % (path.name, condition["displayName"], duration)
                )
        for filt in re.findall(r'full_match\("([^"]*)"\)', threshold["filter"]):
            if "[a-z0-9_]+(?:\\.[a-z0-9_]+)+" not in filt:
                errors.append("%s filter regex drops digits or captures twice" % path.name)
            if re.compile(filt).fullmatch("auth.register.f3_api_failed") is None:
                errors.append("%s filter rejects auth.register.f3_api_failed" % path.name)
for policy_name in ("cloudrun-platform-failure.json", "error-pipeline-down.json"):
    policy = json.loads((root / "policies" / policy_name).read_text())
    prompts = (policy.get("alertStrategy") or {}).get("notificationPrompts")
    if prompts != ["OPENED"]:
        errors.append("%s notificationPrompts are %s" % (policy_name, prompts))
    for condition in policy["conditions"]:
        threshold = condition["conditionThreshold"]
        if threshold["comparison"] != "COMPARISON_GT" or threshold["thresholdValue"] != 0:
            errors.append(
                "%s threshold is %s %s"
                % (policy_name, threshold["comparison"], threshold["thresholdValue"])
            )
        periods = [item["alignmentPeriod"] for item in threshold["aggregations"]]
        aligners = [item["perSeriesAligner"] for item in threshold["aggregations"]]
        if periods != ["1800s"] or aligners != ["ALIGN_SUM"]:
            errors.append("%s window is %s %s" % (policy_name, periods, aligners))
        if threshold["evaluationMissingData"] != "EVALUATION_MISSING_DATA_NO_OP":
            errors.append(
                "%s missing-data mode is %s" % (policy_name, threshold["evaluationMissingData"])
            )
if errors:
    print("\n".join(errors))
    sys.exit(1)
print("definitions ok")
PY
assert_eq "committed metric and policy definitions" "0" "$?"

# --- subprocess runs against a stub gcloud and curl ---

work="$(mktemp -d "${TMPDIR:-/tmp}/setup-prod-alerts-test.XXXXXX")"
trap 'rm -rf "$work"' EXIT
stub_bin="${work}/bin"
mkdir -p "$stub_bin"

cat >"${stub_bin}/gcloud" <<'EOF'
#!/usr/bin/env bash
echo "gcloud $*" >>"${STUB_LOG}"
if [ "$1" = "auth" ]; then
  if [ "${STUB_AUTH_STATUS:-0}" != "0" ]; then
    exit "${STUB_AUTH_STATUS}"
  fi
  printf '%s\n' "ya29.TESTTOKEN"
  exit 0
fi
args="$*"
# Writes are refused unless this run opted in. Dry-run always refuses, even if
# the opt-in was left set. A grep for "channels list" used to hide a missing beta.
case "$args" in
  *"logging metrics create"*|*"logging metrics update"*|*"policies create"*|*"policies update"*)
    if [ "${STUB_DRY_RUN:-0}" = "1" ] || [ "${STUB_ALLOW_WRITES:-0}" != "1" ]; then
      echo "blocked write: $args" >>"${STUB_LOG}"
      echo "stub refuses mutating gcloud: $args" >&2
      exit 99
    fi
    ;;
esac
if [ "$1" = "beta" ] && [ "$2" = "monitoring" ] && [ "$3" = "channels" ] && [ "$4" = "list" ]; then
  cat "${STUB_DIR}/channels.json"
  exit 0
fi
if printf '%s' "$args" | grep -q "policies list"; then
  cat "${STUB_DIR}/policies.json"
  exit 0
fi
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
for arg in "$@"; do
  case "$arg" in
    --policy-from-file=*)
      python3 - "${arg#--policy-from-file=}" "${STUB_DIR}" <<'PY' || exit 98
import json, re, sys
policy = json.load(open(sys.argv[1]))
alert = (policy.get("userLabels") or {}).get("f3_alert") or ""
if not re.fullmatch(r"[a-z_]+", alert):
    sys.exit(1)
with open("%s/policy-%s.json" % (sys.argv[2], alert), "w") as handle:
    json.dump(policy, handle)
PY
      ;;
  esac
done
if printf '%s' "$args" | grep -q "policies create"; then
  exit 0
fi
if printf '%s' "$args" | grep -q "policies update"; then
  exit 0
fi
echo "unexpected gcloud: $args" >>"${STUB_LOG}"
exit 1
EOF

cat >"${stub_bin}/curl" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"${STUB_DIR}/curl-argv.log"
if [ "${1:-}" != "-q" ]; then
  echo "curl-not-q-first" >>"${STUB_LOG}"
fi
config=""
body_out=""
data=""
while [ $# -gt 0 ]; do
  case "$1" in
    -q) shift ;;
    --config)
      config="$2"
      shift 2
      ;;
    --output)
      body_out="$2"
      shift 2
      ;;
    --data-binary)
      data="${2#@}"
      shift 2
      ;;
    *)
      echo "curl-arg $1" >>"${STUB_LOG}"
      shift
      ;;
  esac
done
if [ "$config" != "-" ]; then
  echo "curl-config-not-stdin" >>"${STUB_LOG}"
  exit 2
fi
config_text="$(cat)"
url="$(printf '%s\n' "$config_text" | sed -n 's/^url = "\(.*\)"$/\1/p')"
echo "curl $url" >>"${STUB_LOG}"
if printf '%s\n' "$config_text" | grep -q "Authorization: Bearer ya29.TESTTOKEN"; then
  echo "auth-header-present" >>"${STUB_LOG}"
fi
if [ -n "$data" ]; then
  echo "data $(cat "$data")" >>"${STUB_LOG}"
fi
done_body='{"name":"operations/op0","done":true,"response":{"name":"locations/global/metricsScopes/f3data/projects/123"}}'
code="${STUB_CURL_CODE:-200}"
if printf '%s' "$url" | grep -q "/operations/"; then
  if [ -f "${STUB_DIR}/operation.json" ]; then
    cat "${STUB_DIR}/operation.json" >"$body_out"
  else
    printf '%s' "$done_body" >"$body_out"
  fi
  printf '%s' "${STUB_OP_CODE:-200}"
  exit 0
fi
if [ "$code" = "bad-name" ]; then
  python3 -c 'import json,sys; json.dump({"done": False, "name": "operations/x\"\nurl = \"https://example.invalid"}, sys.stdout)' >"$body_out"
  printf '%s' "200"
  exit 0
fi
if [ "$code" = "poll" ]; then
  # done is omitted on purpose. proto3 drops false, and the script must poll.
  printf '%s' '{"name":"operations/op1"}' >"$body_out"
  printf '%s' "200"
  exit 0
fi
case "$code" in
  200) printf '%s' "$done_body" >"$body_out" ;;
  409) printf '%s' '{"error":{"code":409,"status":"ALREADY_EXISTS"}}' >"$body_out" ;;
  500) printf '%s' '{"error":{"message":"nope ya29.LEAKED"}}' >"$body_out" ;;
  *) printf '%s' '{}' >"$body_out" ;;
esac
printf '%s' "$code"
exit 0
EOF
cat >"${stub_bin}/sleep" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
chmod +x "${stub_bin}/gcloud" "${stub_bin}/curl" "${stub_bin}/sleep"

write_channels() {
  cat >"${work}/channels.json" <<'EOF'
[
  {
    "name": "projects/f3data/notificationChannels/123456789",
    "type": "slack",
    "enabled": true,
    "labels": {
      "channel_name": "#prod-alerts",
      "auth_token": "xoxb-SECRETVALUE"
    }
  }
]
EOF
}

write_policies() {
  printf '%s\n' "$1" >"${work}/policies.json"
}

run_script() {
  : >"${work}/stub.log"
  : >"${work}/curl-argv.log"
  rm -f "${work}"/policy-*.json
  # env -i drops BASH_ENV, HOME, and any SDK bin a caller shell prepended.
  output="$(
    env -i \
      PATH="${safe_path}" \
      HOME="${work}/home" \
      TMPDIR="${work}" \
      STUB_DIR="$work" \
      STUB_LOG="${work}/stub.log" \
      STUB_CURL_CODE="${STUB_CURL_CODE:-200}" \
      STUB_METRIC_EXISTS="${STUB_METRIC_EXISTS:-0}" \
      STUB_METRIC_CREATE_STATUS="${STUB_METRIC_CREATE_STATUS:-0}" \
      STUB_ALLOW_WRITES="${STUB_ALLOW_WRITES:-0}" \
      STUB_DRY_RUN="${STUB_DRY_RUN:-0}" \
      STUB_AUTH_STATUS="${STUB_AUTH_STATUS:-0}" \
      STUB_DESCRIBE_ERROR="${STUB_DESCRIBE_ERROR:-}" \
      STUB_OP_CODE="${STUB_OP_CODE:-200}" \
      "$BASH" ${RUN_BASH_FLAGS:+"$RUN_BASH_FLAGS"} "$script" "$@" </dev/null 2>&1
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
for tool in python3 grep sed mktemp chmod cat rm mkdir cp printf tr sleep dirname; do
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
if PATH="${work}/empty" command -v gcloud >/dev/null 2>&1; then
  echo "FAIL: empty PATH still finds gcloud"
  failures=$((failures + 1))
else
  echo "PASS: empty PATH has no gcloud"
fi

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
assert_not_contains "missing gcloud does not start setup" "$output" "Scoping project"

omit_file="${work}/omit-done.json"
printf '%s\n' '{"name":"operations/op1"}' >"$omit_file"
omit_result="$(classify_body "$omit_file")"
assert_eq "omitted done is polled" "poll operations/op1" "$omit_result"
printf '%s\n' '{"name":"operations/op1","done":true,"response":{"name":"locations/global/metricsScopes/f3data/projects/1"}}' >"$omit_file"
omit_result="$(classify_body "$omit_file")"
assert_eq "done true with a response is finished" "ok" "$omit_result"
printf '%s\n' '{"name":"operations/op1","done":true}' >"$omit_file"
omit_result="$(classify_body "$omit_file")"
assert_eq "done true without a response is not success" "fail" "$omit_result"
printf '%s\n' '{}' >"$omit_file"
omit_result="$(classify_body "$omit_file")"
assert_eq "empty body is not success" "fail" "$omit_result"
printf '%s\n' '{"done":true,"error":{"code":6}}' >"$omit_file"
omit_result="$(classify_body "$omit_file")"
assert_eq "gRPC ALREADY_EXISTS is ok" "ok" "$omit_result"
printf '%s\n' '{"name":"operations/bad name"}' >"$omit_file"
omit_result="$(classify_body "$omit_file")"
assert_eq "operation name with a space is rejected" "fail" "$omit_result"

: >"${work}/stub.log"
STUB_DIR="$work" STUB_LOG="${work}/stub.log" STUB_DRY_RUN=1 PATH="${safe_path}" \
  "${stub_bin}/gcloud" beta logging metrics create app_error_count >/dev/null 2>&1
write_status="$?"
assert_eq "dry-run marker makes the stub refuse a write" "99" "$write_status"
assert_contains "refused write is logged" "$(cat "${work}/stub.log")" "blocked write:"

# A caller BASH_ENV can prepend the gcloud SDK. The script under test must not
# see it. This fails while run_script still inherits the caller's environment.
tripwire_bin="${work}/tripwire-bin"
mkdir -p "$tripwire_bin" "${work}/home"
cat >"${tripwire_bin}/gcloud" <<'EOF'
#!/usr/bin/env bash
echo "TRIPWIRE_GCLOUD" >>"${STUB_LOG}"
exit 99
EOF
chmod +x "${tripwire_bin}/gcloud"
cat >"${work}/bash-env.sh" <<EOF
export PATH="${tripwire_bin}:\$PATH"
EOF
write_channels
write_policies "[]"
STUB_CURL_CODE=200
STUB_METRIC_EXISTS=0
STUB_METRIC_CREATE_STATUS=0
STUB_ALLOW_WRITES=1
STUB_DRY_RUN=0
BASH_ENV="${work}/bash-env.sh" run_script
assert_eq "bash env does not change the script exit" "0" "$status"
assert_not_contains "bash env tripwire gcloud is not called" "$(cat "${work}/stub.log")" "TRIPWIRE_GCLOUD"

write_channels
write_policies "[]"
STUB_CURL_CODE=200
STUB_METRIC_EXISTS=0
STUB_METRIC_CREATE_STATUS=0
STUB_ALLOW_WRITES=1
STUB_DRY_RUN=0
run_script
assert_eq "create path exits 0" "0" "$status"
assert_eq "creates 24 metrics" "24" "$(count_log "logging metrics create")"
assert_eq "does not update metrics on first run" "0" "$(count_log "logging metrics update")"
assert_eq "creates 3 policies" "3" "$(count_log "policies create")"
assert_eq "scope posts skip the scoping project" "7" "$(count_log "curl https://monitoring.googleapis.com")"
assert_eq "channel lookup uses the beta command" "1" "$(count_log "gcloud beta monitoring channels list")"
assert_not_contains "does not add f3data to its own scope" "$(cat "${work}/stub.log")" 'projects/f3data"'
assert_contains "scope add uses the full resource name" "$(cat "${work}/stub.log")" '"name":"locations/global/metricsScopes/f3data/projects/f3-api-app"'
assert_not_contains "scope add is not a short project name" "$(cat "${work}/stub.log")" '"name":"projects/'
assert_not_contains "output has no access token" "$output" "ya29.TESTTOKEN"
assert_not_contains "output has no slack token" "$output" "xoxb-SECRETVALUE"
assert_eq "every Monitoring request carries the bearer header" "7" "$(count_log "auth-header-present")"
assert_eq "curl gets no unexpected arguments" "0" "$(count_log "curl-arg")"
assert_eq "curl reads -q before any config" "0" "$(count_log "curl-not-q-first")"
assert_not_contains "access token is never on curl argv" "$(cat "${work}/curl-argv.log")" "ya29."
for alert in repeated_app_error cloudrun_platform_failure error_pipeline_down; do
  python3 - "${work}/policy-${alert}.json" <<'PY'
import json, sys
try:
    policy = json.load(open(sys.argv[1]))
except (OSError, ValueError) as error:
    print("policy not captured: %s" % error)
    sys.exit(1)
want = ["projects/f3data/notificationChannels/123456789"]
if policy.get("notificationChannels") != want:
    print("channel is %s" % policy.get("notificationChannels"))
    sys.exit(1)
print("channel attached")
PY
  assert_eq "${alert} policy carries the slack channel" "0" "$?"
done

# re-run updates in place and treats an existing scope membership as success
write_policies '[
  {"name":"projects/f3data/alertPolicies/111","userLabels":{"f3_managed_by":"setup_prod_alerts","f3_alert":"repeated_app_error"}},
  {"name":"projects/f3data/alertPolicies/222","userLabels":{"f3_managed_by":"setup_prod_alerts","f3_alert":"cloudrun_platform_failure"}},
  {"name":"projects/f3data/alertPolicies/333","userLabels":{"f3_managed_by":"setup_prod_alerts","f3_alert":"error_pipeline_down"}}
]'
STUB_METRIC_EXISTS=1
STUB_CURL_CODE=409
STUB_ALLOW_WRITES=1
STUB_DRY_RUN=0
run_script
assert_eq "re-run exits 0" "0" "$status"
assert_eq "re-run updates metrics" "24" "$(count_log "logging metrics update")"
assert_eq "re-run does not create metrics" "0" "$(count_log "logging metrics create")"
assert_eq "re-run updates policies" "3" "$(count_log "policies update")"
assert_eq "re-run does not create policies" "0" "$(count_log "policies create")"
assert_not_contains "re-run output has no access token" "$output" "ya29."

# dry-run reads, and does not create or call the metrics-scope API
STUB_METRIC_EXISTS=0
STUB_CURL_CODE=200
STUB_ALLOW_WRITES=0
STUB_DRY_RUN=1
write_policies "[]"
run_script --dry-run
assert_eq "dry-run exits 0" "0" "$status"
assert_contains "dry-run says it would create a metric" "$output" "dry-run: create metric app_error_count in f3-slackbot"
assert_contains "dry-run says it would add a project" "$output" "dry-run: add f3-api-app"
assert_contains "dry-run says it would create a policy" "$output" "dry-run: create policy"
assert_eq "dry-run does not create metrics" "0" "$(count_log "logging metrics create")"
assert_eq "dry-run does not update metrics" "0" "$(count_log "logging metrics update")"
assert_eq "dry-run does not create policies" "0" "$(count_log "policies create")"
assert_eq "dry-run does not update policies" "0" "$(count_log "policies update")"
assert_eq "dry-run does not call curl" "0" "$(count_log "curl https://")"
assert_not_contains "dry-run stub was not asked to block a write" "$(cat "${work}/stub.log")" "blocked write:"

# The create-path dry-run never takes the update branch. Cover that branch too.
write_policies '[
  {"name":"projects/f3data/alertPolicies/111","userLabels":{"f3_managed_by":"setup_prod_alerts","f3_alert":"repeated_app_error"}},
  {"name":"projects/f3data/alertPolicies/222","userLabels":{"f3_managed_by":"setup_prod_alerts","f3_alert":"cloudrun_platform_failure"}},
  {"name":"projects/f3data/alertPolicies/333","userLabels":{"f3_managed_by":"setup_prod_alerts","f3_alert":"error_pipeline_down"}}
]'
STUB_METRIC_EXISTS=1
STUB_ALLOW_WRITES=0
STUB_DRY_RUN=1
run_script --dry-run
assert_eq "dry-run update path exits 0" "0" "$status"
assert_contains "dry-run says it would update a metric" "$output" "dry-run: update metric app_error_count in f3-slackbot"
assert_contains "dry-run says it would update a policy" "$output" "dry-run: update policy repeated_app_error"
assert_eq "dry-run update path does not update metrics" "0" "$(count_log "logging metrics update")"
assert_eq "dry-run update path does not create metrics" "0" "$(count_log "logging metrics create")"
assert_eq "dry-run update path does not update policies" "0" "$(count_log "policies update")"
assert_eq "dry-run update path does not create policies" "0" "$(count_log "policies create")"
assert_not_contains "dry-run update path blocks no write" "$(cat "${work}/stub.log")" "blocked write:"

# missing Slack channel fails before any create
printf '%s\n' "[]" >"${work}/channels.json"
STUB_ALLOW_WRITES=0
STUB_DRY_RUN=0
run_script
assert_eq "missing slack channel exits 1" "1" "$status"
assert_contains "missing channel names the slack channel" "$output" "#prod-alerts"
assert_contains "missing channel says an admin does it" "$output" "Slack workspace admin"
assert_contains "missing channel rejects a webhook" "$output" "webhook"
assert_eq "missing channel creates nothing" "0" "$(count_log "logging metrics create")"

# two matching channels is not a guess
cat >"${work}/channels.json" <<'EOF'
[
  {"name":"projects/f3data/notificationChannels/1","type":"slack","enabled":true,"labels":{"channel_name":"#prod-alerts"}},
  {"name":"projects/f3data/notificationChannels/2","type":"slack","enabled":true,"labels":{"channel_name":"#prod-alerts"}}
]
EOF
run_script
assert_eq "two slack channels exits 1" "1" "$status"
assert_contains "two channels explains the refusal" "$output" "More than one Slack channel"

# a disabled channel does not count
cat >"${work}/channels.json" <<'EOF'
[
  {"name":"projects/f3data/notificationChannels/1","type":"slack","enabled":false,"labels":{"channel_name":"#prod-alerts"}}
]
EOF
run_script
assert_eq "disabled slack channel exits 1" "1" "$status"

# metric create failure stops the script
write_channels
write_policies "[]"
STUB_METRIC_EXISTS=0
STUB_METRIC_CREATE_STATUS=1
STUB_ALLOW_WRITES=1
STUB_DRY_RUN=0
run_script
assert_eq "metric create failure exits 1" "1" "$status"
assert_contains "metric failure names the metric" "$output" "Could not create metric"

# scope API failure is non-zero, and a token in the error body is scrubbed
STUB_METRIC_CREATE_STATUS=0
STUB_CURL_CODE=500
STUB_ALLOW_WRITES=1
STUB_DRY_RUN=0
run_script
assert_eq "scope HTTP 500 exits 1" "1" "$status"
assert_contains "scope failure is scrubbed" "$output" "[redacted]"
assert_not_contains "scope failure does not echo the leaked token" "$output" "ya29.LEAKED"
assert_not_contains "scope failure does not echo the access token" "$output" "ya29.TESTTOKEN"

# an unfinished scope operation is polled to done without treating it as an error.
# The first response omits done, which is how proto3 sends false.
STUB_CURL_CODE=poll
STUB_ALLOW_WRITES=1
STUB_DRY_RUN=0
run_script
assert_eq "polled scope operation exits 0" "0" "$status"
assert_contains "poll follows the operation" "$(cat "${work}/stub.log")" "operations/op1"

# A hand-made policy with the same f3_alert but no f3_managed_by is left alone.
write_channels
write_policies '[{"name":"projects/f3data/alertPolicies/999","userLabels":{"f3_alert":"repeated_app_error"}}]'
STUB_CURL_CODE=200
STUB_METRIC_EXISTS=0
STUB_ALLOW_WRITES=1
STUB_DRY_RUN=0
STUB_AUTH_STATUS=0
STUB_DESCRIBE_ERROR=
rm -f "${work}/operation.json"
run_script
assert_eq "unmanaged policy still exits 0" "0" "$status"
assert_eq "unmanaged policy still creates 3 policies" "3" "$(count_log "policies create")"
assert_not_contains "unmanaged policy is not updated" "$(cat "${work}/stub.log")" "alertPolicies/999"

write_policies '[
  {"name":"projects/f3data/alertPolicies/111","userLabels":{"f3_managed_by":"setup_prod_alerts","f3_alert":"repeated_app_error"}},
  {"name":"projects/f3data/alertPolicies/112","userLabels":{"f3_managed_by":"setup_prod_alerts","f3_alert":"repeated_app_error"}}
]'
run_script
assert_eq "duplicate managed policy exits 1" "1" "$status"
assert_contains "duplicate managed policy is refused" "$output" "More than one policy is labeled"

printf '%s\n' "not json" >"${work}/channels.json"
run_script
assert_eq "unreadable channel list exits 1" "1" "$status"
assert_contains "unreadable channel list says it could not be read" "$output" "Could not read the notification channel list"
assert_not_contains "unreadable channel list is not a duplicate" "$output" "More than one"

write_channels
write_policies "[]"
STUB_DESCRIBE_ERROR="PERMISSION_DENIED"
STUB_DRY_RUN=1
STUB_ALLOW_WRITES=0
run_script --dry-run
assert_eq "describe permission error exits 1" "1" "$status"
assert_contains "describe permission error names the read" "$output" "Could not read metric"
STUB_DESCRIBE_ERROR=

write_channels
write_policies "[]"
STUB_METRIC_EXISTS=0
STUB_CURL_CODE=200
STUB_ALLOW_WRITES=1
STUB_DRY_RUN=0
STUB_AUTH_STATUS=1
run_script
assert_eq "missing access token exits 1" "1" "$status"
assert_contains "missing access token explains itself" "$output" "could not get a gcloud access token"
STUB_AUTH_STATUS=0

STUB_CURL_CODE=bad-name
STUB_ALLOW_WRITES=1
STUB_DRY_RUN=0
run_script
assert_eq "bad operation name exits 1" "1" "$status"
assert_contains "bad operation name is a failure" "$output" "Adding"
assert_not_contains "bad operation name is not requested" "$(cat "${work}/stub.log")" "example.invalid"

printf '%s\n' '{"done":true,"error":{"code":6}}' >"${work}/operation.json"
STUB_CURL_CODE=poll
run_script
assert_eq "operation ALREADY_EXISTS exits 0" "0" "$status"

printf '%s\n' '{"done":true,"error":{"code":7}}' >"${work}/operation.json"
STUB_CURL_CODE=poll
run_script
assert_eq "operation error exits 1" "1" "$status"
assert_contains "operation error is reported" "$output" "operation failed"

printf '%s\n' '{"done":false,"name":"operations/op1"}' >"${work}/operation.json"
STUB_CURL_CODE=poll
run_script
assert_eq "operation timeout exits 1" "1" "$status"
assert_contains "operation timeout is reported" "$output" "did not finish"
rm -f "${work}/operation.json"

# a poll that does not return HTTP 200 is a failure, even with a done body
STUB_CURL_CODE=poll
STUB_OP_CODE=503
run_script
assert_eq "operation poll HTTP 503 exits 1" "1" "$status"
assert_contains "operation poll HTTP error is reported" "$output" "HTTP 503"
STUB_OP_CODE=200

# a POST that returns 200 with an empty body does not report the project added
STUB_CURL_CODE=empty
run_script
assert_eq "empty scope response exits 1" "1" "$status"
assert_not_contains "empty scope response is not reported as added" "$output" "metrics scope includes f3-api-app"
STUB_CURL_CODE=200

# bash -x does not echo the access token
write_channels
write_policies "[]"
STUB_METRIC_EXISTS=0
STUB_ALLOW_WRITES=1
STUB_DRY_RUN=0
RUN_BASH_FLAGS=-x run_script
assert_eq "traced run exits 0" "0" "$status"
assert_contains "traced run is really traced" "$output" "+ "
assert_not_contains "traced run does not print the access token" "$output" "ya29.TESTTOKEN"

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
