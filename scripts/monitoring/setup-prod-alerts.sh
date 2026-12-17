#!/usr/bin/env bash
# Create or update the production Cloud Monitoring backstop.
#
# Hand-run by a GCP owner. Re-running updates the same metrics and policies.
# It does not create the Slack notification channel (that needs a browser
# OAuth), print credentials, or touch a staging, preview, or sandbox project.
#
# macOS bash 3.2 and WSL. No associative arrays.
#
# Usage:
#   scripts/monitoring/setup-prod-alerts.sh
#   scripts/monitoring/setup-prod-alerts.sh --dry-run

SCOPING_PROJECT="f3data"
SLACK_CHANNEL_NAME="#prod-alerts"

tmp_dir=""
last_http_code=""
last_body_file=""
dry_run=0

cleanup() {
  if [ -n "$tmp_dir" ] && [ -d "$tmp_dir" ]; then
    rm -rf "$tmp_dir"
  fi
}

die() {
  echo "setup-prod-alerts: $*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
Usage: scripts/monitoring/setup-prod-alerts.sh [--dry-run]

Creates or updates production log-based metrics, adds those projects to the
f3data metrics scope, and creates or updates the alerting policies that post
to the #prod-alerts Slack channel in f3data.

The Slack channel has to exist first. A Slack workspace admin creates it once
in Cloud Monitoring for project f3data (the console OAuth). This script never
creates a channel and never prints an access token.

--dry-run prints the actions, including whether each metric or policy would
be created or updated. It still looks up the Slack channel and does not
change Google Cloud.
EOF
}

production_project_ids() {
  printf '%s\n' \
    f3-slackbot \
    f3-api-app \
    f3-map-app \
    f3-admin-portal \
    f3-authentication \
    f3-me-app \
    f3-region-pages-app \
    f3data
}

# Return 1 for any project this script must not touch. The production list is
# checked against this before the first cloud call.
refuse_non_production() {
  case "$1" in
    *staging*|*preview*|*nonprod*|*sandbox*|f3-nation-dev)
      echo "Refusing non-production project: $1" >&2
      return 1
      ;;
  esac
  return 0
}

valid_project_id() {
  printf '%s' "$1" | grep -Eq '^[a-z][a-z0-9-]{4,28}[a-z0-9]$'
}

scrub() {
  sed \
    -e 's/ya29\.[A-Za-z0-9._-]*/[redacted]/g' \
    -e 's/Bearer [A-Za-z0-9._-]*/Bearer [redacted]/g' \
    -e 's/xox[baprs]-[A-Za-z0-9-]*/[redacted]/g'
}

require_tools() {
  command -v gcloud >/dev/null 2>&1 \
    || die "gcloud is not on PATH. Install the Google Cloud CLI and log in, then re-run."
  command -v curl >/dev/null 2>&1 || die "curl is not on PATH."
  command -v python3 >/dev/null 2>&1 || die "python3 is not on PATH."
}

json_field() {
  # $1 file, $2 top-level string field name. Exits 1 when it is missing or empty.
  python3 - "$1" "$2" <<'PY'
import json, sys
doc = json.load(open(sys.argv[1]))
key = sys.argv[2]
if key not in doc or not isinstance(doc[key], str) or not doc[key]:
    sys.exit(1)
print(doc[key])
PY
}

user_label() {
  python3 - "$1" "$2" <<'PY'
import json, sys
doc = json.load(open(sys.argv[1]))
labels = doc.get("userLabels") or {}
value = labels.get(sys.argv[2], "")
if not value:
    sys.exit(1)
print(value)
PY
}

find_slack_channel() {
  python3 - "$1" "$2" <<'PY'
import json, sys
channels = json.load(open(sys.argv[1]))
want = sys.argv[2]
if isinstance(channels, dict):
    channels = channels.get("channels") or channels.get("notificationChannels") or []
found = []
for channel in channels:
    if channel.get("type") != "slack":
        continue
    if channel.get("enabled", True) is False:
        continue
    labels = channel.get("labels") or {}
    if labels.get("channel_name") == want:
        name = channel.get("name") or ""
        if name:
            found.append(name)
if len(found) == 1:
    print(found[0])
elif len(found) == 0:
    sys.exit(2)
else:
    sys.exit(3)
PY
}

find_policy() {
  python3 - "$1" "$2" <<'PY'
import json, sys
policies = json.load(open(sys.argv[1]))
want = sys.argv[2]
if isinstance(policies, dict):
    policies = policies.get("policies") or policies.get("alertPolicies") or []
found = []
for policy in policies:
    labels = policy.get("userLabels") or {}
    if labels.get("f3_managed_by") != "setup_prod_alerts":
        continue
    if labels.get("f3_alert") == want:
        name = policy.get("name") or ""
        if name:
            found.append(name)
if len(found) == 1:
    print(found[0])
elif len(found) == 0:
    sys.exit(2)
else:
    sys.exit(3)
PY
}

write_policy_file() {
  python3 - "$1" "$2" "$3" <<'PY'
import json, re, sys
source, channel, dest = sys.argv[1:]
if not re.match(r"^projects/[a-z0-9-]+/notificationChannels/[0-9]+$", channel):
    sys.stderr.write("setup-prod-alerts: Slack channel resource name is not usable.\n")
    sys.exit(1)
policy = json.load(open(source))
for key in ("name", "etag", "creationRecord", "mutationRecord"):
    policy.pop(key, None)
policy["notificationChannels"] = [channel]
with open(dest, "w") as handle:
    json.dump(policy, handle)
PY
}

classify_body() {
  python3 - "$1" <<'PY'
import json, re, sys
try:
    doc = json.load(open(sys.argv[1]))
except Exception:
    print("fail")
    sys.exit(0)
if not isinstance(doc, dict):
    print("fail")
    sys.exit(0)
error = doc.get("error")
if isinstance(error, dict):
    code = error.get("code")
    status = error.get("status") or ""
    # Operation errors use the gRPC code. 6 is ALREADY_EXISTS. HTTP 409 is
    # handled in add_to_scope before this runs; 409 stays so a body that
    # still carries it is not reported as a failure.
    if code in (6, 409) or status == "ALREADY_EXISTS":
        print("ok")
    else:
        print("fail")
    sys.exit(0)
name = doc.get("name") or ""
# Success needs a finished operation that carries its result. A body that is
# empty, or done without a response, does not show the project was added.
if doc.get("done") is True:
    print("ok" if isinstance(doc.get("response"), dict) else "fail")
    sys.exit(0)
# proto3 omits done when it is false. Poll until the field is explicitly true.
# The name is written into the curl config next to the bearer token, so it
# has to be an operation resource and nothing else.
if name and re.fullmatch(r"(locations/global/)?operations/[A-Za-z0-9._-]+", name):
    print("poll " + name)
else:
    print("fail")
PY
}

# Writes the response body to last_body_file and the status to last_http_code.
# The access token reaches curl on stdin as a config line, so it is never on
# argv, never in a file, and never printed. Shell tracing is paused while the
# token is in a variable, so bash -x does not echo it either.
monitoring_request() {
  local restore_xtrace=0 rc=0
  case "$-" in
    *x*)
      restore_xtrace=1
      set +x
      ;;
  esac
  monitoring_request_untraced "$@" || rc=$?
  if [ "$restore_xtrace" -eq 1 ]; then
    set -x
  fi
  return "$rc"
}

monitoring_request_untraced() {
  local method="$1" url="$2" data_file="${3:-}"
  local token http_code
  last_body_file="$(mktemp "${tmp_dir}/body.XXXXXX")"
  token="$(gcloud auth print-access-token | tr -d '\n\r')" || token=""
  if [ -z "$token" ]; then
    echo "setup-prod-alerts: could not get a gcloud access token." >&2
    return 1
  fi
  # -q has to come first: it stops curl reading the operator's ~/.curlrc,
  # where an option such as fail would turn a 409 into an error. The file
  # paths are arguments, not config values, so curl's config quoting never
  # applies to TMPDIR.
  set -- -q --config - --output "$last_body_file"
  if [ -n "$data_file" ]; then
    set -- "$@" --data-binary "@${data_file}"
  fi
  http_code="$(
    {
      printf '%s\n' "silent" "show-error" 'proto = "=https"' "max-time = 60"
      printf '%s\n' 'write-out = "%{http_code}"'
      printf 'request = "%s"\n' "$method"
      printf 'header = "Authorization: Bearer %s"\n' "$token"
      printf '%s\n' 'header = "Content-Type: application/json"'
      printf 'url = "%s"\n' "$url"
    } | curl "$@"
  )" || {
    unset token
    return 1
  }
  unset token
  last_http_code="$http_code"
}

wait_operation() {
  local name="$1" attempt=0 result
  while [ "$attempt" -lt 6 ]; do
    monitoring_request GET "https://monitoring.googleapis.com/v1/${name}" "" \
      || die "Could not read the metrics-scope operation."
    if [ "$last_http_code" != "200" ]; then
      echo "Reading the metrics-scope operation failed with HTTP ${last_http_code}." >&2
      scrub <"$last_body_file" >&2
      return 1
    fi
    result="$(classify_body "$last_body_file")"
    case "$result" in
      ok) return 0 ;;
      fail)
        echo "Metrics scope operation failed." >&2
        scrub <"$last_body_file" >&2
        return 1
        ;;
      poll\ *) name="${result#poll }" ;;
      *)
        echo "Metrics scope operation returned an unexpected response." >&2
        scrub <"$last_body_file" >&2
        return 1
        ;;
    esac
    attempt=$((attempt + 1))
    if [ "$attempt" -lt 6 ]; then
      sleep 5
    fi
  done
  echo "Metrics scope operation did not finish." >&2
  return 1
}

add_to_scope() {
  local project="$1" code result body
  if [ "$dry_run" -eq 1 ]; then
    echo "dry-run: add ${project} to the ${SCOPING_PROJECT} metrics scope"
    return 0
  fi
  body="$(mktemp "${tmp_dir}/scope.XXXXXX")"
  printf '{"name":"locations/global/metricsScopes/%s/projects/%s"}\n' \
    "$SCOPING_PROJECT" "$project" >"$body"
  monitoring_request POST \
    "https://monitoring.googleapis.com/v1/locations/global/metricsScopes/${SCOPING_PROJECT}/projects" \
    "$body" || die "The metrics-scope request for ${project} failed."
  code="$last_http_code"
  if [ "$code" = "409" ]; then
    echo "metrics scope already includes ${project}"
    return 0
  fi
  if [ "$code" != "200" ]; then
    echo "Adding ${project} to the metrics scope failed with HTTP ${code}." >&2
    scrub <"$last_body_file" >&2
    return 1
  fi
  result="$(classify_body "$last_body_file")"
  case "$result" in
    ok) echo "metrics scope includes ${project}" ;;
    poll\ *)
      wait_operation "${result#poll }" || return 1
      echo "metrics scope includes ${project}"
      ;;
    *)
      echo "Adding ${project} to the metrics scope failed." >&2
      scrub <"$last_body_file" >&2
      return 1
      ;;
  esac
}

apply_metric() {
  local project="$1" file="$2" name verb
  name="$(json_field "$file" name)" || die "Metric file has no name: ${file}"
  describe_err="$(mktemp "${tmp_dir}/describe.XXXXXX")"
  if gcloud --verbosity=error logging metrics describe "$name" --project="$project" >"$describe_err" 2>&1; then
    verb="update"
  elif grep -q NOT_FOUND "$describe_err"; then
    verb="create"
  else
    scrub <"$describe_err" >&2
    die "Could not read metric ${name} in ${project}."
  fi
  if [ "$dry_run" -eq 1 ]; then
    echo "dry-run: ${verb} metric ${name} in ${project}"
    return 0
  fi
  echo "${verb} metric ${name} in ${project}"
  gcloud --quiet --verbosity=error logging metrics "$verb" "$name" \
    --project="$project" --config-from-file="$file" >/dev/null \
    || die "Could not ${verb} metric ${name} in ${project}."
}

apply_policy() {
  local file="$1"
  local alert existing prepared status
  alert="$(user_label "$file" f3_alert)" || die "Policy file has no f3_alert label: ${file}"
  gcloud --verbosity=error monitoring policies list \
    --project="$SCOPING_PROJECT" --format=json >"$tmp_dir/policies.json" \
    || die "Could not list alerting policies in ${SCOPING_PROJECT}."
  # set -e would exit on "not found" (status 2) before the case could run.
  set +e
  existing="$(find_policy "$tmp_dir/policies.json" "$alert")"
  status="$?"
  set -e
  case "$status" in
    0) ;;
    2) existing="" ;;
    3) die "More than one policy is labeled f3_alert=${alert}. Remove the extra before re-running." ;;
    *) die "Could not read the policy list from ${SCOPING_PROJECT} (status ${status})." ;;
  esac
  prepared="$(mktemp "${tmp_dir}/policy.XXXXXX")"
  write_policy_file "$file" "$slack_channel" "$prepared" \
    || die "Could not attach the Slack channel to ${alert}."
  if [ -n "$existing" ]; then
    if [ "$dry_run" -eq 1 ]; then
      echo "dry-run: update policy ${alert}"
      return 0
    fi
    echo "update policy ${alert}"
    gcloud --quiet --verbosity=error monitoring policies update "$existing" \
      --policy-from-file="$prepared" >/dev/null \
      || die "Could not update policy ${alert}."
  else
    if [ "$dry_run" -eq 1 ]; then
      echo "dry-run: create policy ${alert}"
      return 0
    fi
    echo "create policy ${alert}"
    gcloud --quiet --verbosity=error monitoring policies create \
      --project="$SCOPING_PROJECT" --policy-from-file="$prepared" >/dev/null \
      || die "Could not create policy ${alert}."
  fi
}

lookup_slack_channel() {
  local status
  gcloud beta monitoring channels list \
    --verbosity=error \
    --project="$SCOPING_PROJECT" --format=json >"$tmp_dir/channels.json" \
    || die "Could not list notification channels in ${SCOPING_PROJECT}."
  chmod 600 "$tmp_dir/channels.json"
  # set -e would exit on "not found" (status 2) before the message below.
  set +e
  slack_channel="$(find_slack_channel "$tmp_dir/channels.json" "$SLACK_CHANNEL_NAME")"
  status="$?"
  set -e
  case "$status" in
    0) ;;
    2)
      cat >&2 <<EOF
setup-prod-alerts: no Slack channel named ${SLACK_CHANNEL_NAME} in ${SCOPING_PROJECT}.

A Slack workspace admin does this once, in a browser. The script cannot do it.

1. Open Cloud Monitoring for project ${SCOPING_PROJECT}.
2. Go to Alerting, then Edit notification channels, then Slack.
3. Approve the Google Cloud Monitoring Slack app and choose ${SLACK_CHANNEL_NAME}.
4. Re-run this script.

Do not create a webhook channel pointed at a Slack incoming webhook. Slack
rejects the payload Cloud Monitoring sends.
EOF
      exit 1
      ;;
    3)
      die "More than one Slack channel in ${SCOPING_PROJECT} is named ${SLACK_CHANNEL_NAME}. Remove the extra so one channel is attached."
      ;;
    *)
      die "Could not read the notification channel list from ${SCOPING_PROJECT} (status ${status})."
      ;;
  esac
  rm -f "$tmp_dir/channels.json"
}

main() {
  set -euo pipefail
  local project file arg
  while [ $# -gt 0 ]; do
    arg="$1"
    case "$arg" in
      --dry-run) dry_run=1 ;;
      -h|--help) usage; exit 0 ;;
      *) die "Unknown argument: ${arg}" ;;
    esac
    shift
  done

  require_tools
  tmp_dir=""
  trap cleanup EXIT
  tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/setup-prod-alerts.XXXXXX")"
  chmod 700 "$tmp_dir"

  for project in $(production_project_ids); do
    valid_project_id "$project" || die "Refusing unusual project id: ${project}"
    refuse_non_production "$project" || exit 1
  done

  echo "Scoping project: ${SCOPING_PROJECT}"
  echo "Slack channel: ${SLACK_CHANNEL_NAME}"
  lookup_slack_channel
  echo "Using the existing Slack channel in ${SCOPING_PROJECT}."

  for project in $(production_project_ids); do
    for file in "$script_dir"/metrics/*.json; do
      apply_metric "$project" "$file"
    done
  done

  for project in $(production_project_ids); do
    if [ "$project" = "$SCOPING_PROJECT" ]; then
      echo "${SCOPING_PROJECT} is the scoping project, so it is already in its own metrics scope."
      continue
    fi
    add_to_scope "$project"
  done

  for file in "$script_dir"/policies/*.json; do
    apply_policy "$file"
  done

  if [ "$dry_run" -eq 1 ]; then
    echo "Dry run only. Nothing was changed."
  else
    echo "Production alert policies now notify ${SLACK_CHANNEL_NAME}."
  fi
}

# An empty CDPATH keeps cd from printing the directory it found, which would end up
# in script_dir.
script_dir="$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main "$@"
fi
