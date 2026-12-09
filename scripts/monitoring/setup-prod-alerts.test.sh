#!/usr/bin/env bash
# Regression tests for scripts/monitoring/setup-prod-alerts.sh.
# Run directly: bash scripts/monitoring/setup-prod-alerts.test.sh
set -uo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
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

assert_contains() {
  if ! printf '%s' "$2" | grep -F -q -- "$3"; then
    echo "FAIL: $1"
    echo "  missing: $3"
    failures=$((failures + 1))
  else
    echo "PASS: $1"
  fi
}

assert_not_contains() {
  if printf '%s' "$2" | grep -F -q -- "$3"; then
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

python3 - "$script_dir" <<'PY'
import json, sys
from pathlib import Path
root = Path(sys.argv[1])
errors = []
repeated = json.loads((root / "policies" / "repeated-app-error.json").read_text())
if repeated["notificationChannels"] != []:
    errors.append("repeated policy must not bake in a channel id")
values = sorted(
    condition["conditionThreshold"]["thresholdValue"]
    for condition in repeated["conditions"]
)
if values != [5, 5, 30, 30]:
    errors.append("repeated thresholds are %s" % values)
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
if "jsonPayload.event" not in metric["labelExtractors"]["event"]:
    errors.append("event extractor")
if "jsonPayload.message" not in metric["labelExtractors"]["message_event"]:
    errors.append("message extractor")
platform = json.loads((root / "metrics" / "cloudrun-platform-failure-count.json").read_text())
if "Memory limit of" not in platform["filter"]:
    errors.append("platform filter missing memory phrase")
if 'Container called exit\\(([1-9][0-9]*)\\)' not in platform["filter"]:
    errors.append("platform filter exit regex escaped wrong: %s" % platform["filter"])
pipeline = json.loads((root / "metrics" / "error-pipeline-failure-count.json").read_text())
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
  printf '%s\n' "ya29.TESTTOKEN"
  exit 0
fi
args="$*"
if printf '%s' "$args" | grep -q "channels list"; then
  cat "${STUB_DIR}/channels.json"
  exit 0
fi
if printf '%s' "$args" | grep -q "policies list"; then
  cat "${STUB_DIR}/policies.json"
  exit 0
fi
if printf '%s' "$args" | grep -q "logging metrics describe"; then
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
      cp "${arg#--policy-from-file=}" "${STUB_DIR}/last-policy.json"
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
config=""
while [ $# -gt 0 ]; do
  case "$1" in
    --config)
      config="$2"
      shift 2
      ;;
    *)
      echo "curl-arg $1" >>"${STUB_LOG}"
      shift
      ;;
  esac
done
url="$(sed -n 's/^url = "\(.*\)"$/\1/p' "$config")"
echo "curl $url" >>"${STUB_LOG}"
if grep -q "Authorization: Bearer ya29.TESTTOKEN" "$config"; then
  echo "auth-header-present" >>"${STUB_LOG}"
fi
data="$(sed -n 's/^data-binary = "@\(.*\)"$/\1/p' "$config")"
if [ -n "$data" ]; then
  echo "data $(cat "$data")" >>"${STUB_LOG}"
fi
body_out="$(sed -n 's/^output = "\(.*\)"$/\1/p' "$config")"
code="${STUB_CURL_CODE:-200}"
if printf '%s' "$url" | grep -q "/operations/"; then
  printf '%s' '{"done":true}' >"$body_out"
  printf '%s' "200"
  exit 0
fi
if [ "$code" = "poll" ]; then
  printf '%s' '{"done":false,"name":"operations/op1"}' >"$body_out"
  printf '%s' "200"
  exit 0
fi
case "$code" in
  200) printf '%s' '{"done":true}' >"$body_out" ;;
  409) printf '%s' '{"error":{"code":409,"status":"ALREADY_EXISTS"}}' >"$body_out" ;;
  500) printf '%s' '{"error":{"message":"nope ya29.LEAKED"}}' >"$body_out" ;;
  *) printf '%s' '{}' >"$body_out" ;;
esac
printf '%s' "$code"
exit 0
EOF
chmod +x "${stub_bin}/gcloud" "${stub_bin}/curl"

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
  output="$(
    STUB_DIR="$work" \
      STUB_LOG="${work}/stub.log" \
      STUB_CURL_CODE="${STUB_CURL_CODE:-200}" \
      STUB_METRIC_EXISTS="${STUB_METRIC_EXISTS:-0}" \
      STUB_METRIC_CREATE_STATUS="${STUB_METRIC_CREATE_STATUS:-0}" \
      PATH="${stub_bin}:${PATH}" \
      "$BASH" "$script" "$@" </dev/null 2>&1
  )"
  status="$?"
}

count_log() {
  grep -c -F -- "$1" "${work}/stub.log" || true
}

# help does not touch gcloud
output="$("$BASH" "$script" --help 2>&1)"
status="$?"
assert_eq "help exits 0" "0" "$status"
assert_contains "help mentions dry-run" "$output" "--dry-run"

output="$("$BASH" "$script" --nope 2>&1)"
status="$?"
assert_eq "unknown argument exits 1" "1" "$status"

output="$(PATH="${work}/empty" "$BASH" "$script" 2>&1)"
status="$?"
mkdir -p "${work}/empty"
# PATH was set before mkdir; re-run now that the directory exists and has no gcloud.
output="$(PATH="${work}/empty:/usr/bin:/bin" "$BASH" "$script" 2>&1)"
status="$?"
assert_eq "missing gcloud exits 1" "1" "$status"
assert_contains "missing gcloud explains itself" "$output" "gcloud is not on PATH"

write_channels
write_policies "[]"
STUB_CURL_CODE=200
STUB_METRIC_EXISTS=0
STUB_METRIC_CREATE_STATUS=0
run_script
assert_eq "create path exits 0" "0" "$status"
assert_eq "creates 24 metrics" "24" "$(count_log "logging metrics create")"
assert_eq "does not update metrics on first run" "0" "$(count_log "logging metrics update")"
assert_eq "creates 3 policies" "3" "$(count_log "policies create")"
assert_eq "scope posts skip the scoping project" "7" "$(count_log "curl https://monitoring.googleapis.com")"
assert_not_contains "does not add f3data to its own scope" "$(cat "${work}/stub.log")" '"name":"projects/f3data"'
assert_contains "scope add names another project" "$(cat "${work}/stub.log")" '"name":"projects/f3-api-app"'
assert_not_contains "output has no access token" "$output" "ya29.TESTTOKEN"
assert_not_contains "output has no slack token" "$output" "xoxb-SECRETVALUE"
python3 - "${work}/last-policy.json" <<'PY'
import json, sys
policy = json.load(open(sys.argv[1]))
assert policy["notificationChannels"] == [
    "projects/f3data/notificationChannels/123456789"
], policy["notificationChannels"]
print("channel attached")
PY
assert_eq "applied policy carries the slack channel" "0" "$?"

# re-run updates in place and treats an existing scope membership as success
write_policies '[
  {"name":"projects/f3data/alertPolicies/111","userLabels":{"f3_managed_by":"setup_prod_alerts","f3_alert":"repeated_app_error"}},
  {"name":"projects/f3data/alertPolicies/222","userLabels":{"f3_managed_by":"setup_prod_alerts","f3_alert":"cloudrun_platform_failure"}},
  {"name":"projects/f3data/alertPolicies/333","userLabels":{"f3_managed_by":"setup_prod_alerts","f3_alert":"error_pipeline_down"}}
]'
STUB_METRIC_EXISTS=1
STUB_CURL_CODE=409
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
write_policies "[]"
run_script --dry-run
assert_eq "dry-run exits 0" "0" "$status"
assert_contains "dry-run says it would create a metric" "$output" "dry-run: create metric app_error_count in f3-slackbot"
assert_contains "dry-run says it would add a project" "$output" "dry-run: add f3-api-app"
assert_eq "dry-run does not create metrics" "0" "$(count_log "logging metrics create")"
assert_eq "dry-run does not call curl" "0" "$(count_log "curl https://")"

# missing Slack channel fails before any create
printf '%s\n' "[]" >"${work}/channels.json"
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
run_script
assert_eq "metric create failure exits 1" "1" "$status"
assert_contains "metric failure names the metric" "$output" "Could not create metric"

# scope API failure is non-zero, and a token in the error body is scrubbed
STUB_METRIC_CREATE_STATUS=0
STUB_CURL_CODE=500
run_script
assert_eq "scope HTTP 500 exits 1" "1" "$status"
assert_contains "scope failure is scrubbed" "$output" "[redacted]"
assert_not_contains "scope failure does not echo the leaked token" "$output" "ya29.LEAKED"
assert_not_contains "scope failure does not echo the access token" "$output" "ya29.TESTTOKEN"

# an unfinished scope operation is polled to done without treating it as an error
STUB_CURL_CODE=poll
run_script
assert_eq "polled scope operation exits 0" "0" "$status"
assert_contains "poll follows the operation" "$(cat "${work}/stub.log")" "operations/op1"

if [ "$failures" -gt 0 ]; then
  echo "${failures} test(s) failed."
  exit 1
fi

echo "All setup-prod-alerts.sh tests passed."
