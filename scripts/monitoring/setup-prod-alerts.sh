#!/usr/bin/env bash
# Create or update the production log-based counters in the production
# projects that no OpenTofu stack manages yet.
#
# The alert policies that read these counters, and the metrics scope that
# lets them, are in infra/monitoring. A production project whose stack is in
# tofu declares the counters itself (modules/log-metrics through
# cloud-run-app's alert_metrics), so it is not listed here. Both use the
# definitions in infra/modules/log-metrics/metrics.
#
# Hand-run by a GCP owner. Re-running updates the same counters. It never
# touches a staging, preview, or sandbox project.
#
# macOS bash 3.2 and WSL. No associative arrays.
#
# Usage:
#   scripts/monitoring/setup-prod-alerts.sh
#   scripts/monitoring/setup-prod-alerts.sh --dry-run

tmp_dir=""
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
  cat <<'EOF_USAGE'
Usage: scripts/monitoring/setup-prod-alerts.sh [--dry-run]

Creates or updates the production log-based counters in each production
project that no OpenTofu stack manages yet. infra/monitoring owns the alert
policies that read them.

--dry-run prints whether each counter would be created or updated and does
not change Google Cloud.
EOF_USAGE
}

# The production projects infra/monitoring watches whose stack doesn't
# declare the counters. When a project's production stack sets
# alert_metrics, remove it here in the same change.
production_project_ids() {
  printf '%s\n' \
    f3-slackbot \
    f3-map-app \
    f3-admin-portal \
    f3-authentication \
    f3nation-identity \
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
    -e 's/Bearer [A-Za-z0-9._-]*/Bearer [redacted]/g'
}

require_tools() {
  command -v gcloud >/dev/null 2>&1 \
    || die "gcloud is not on PATH. Install the Google Cloud CLI and log in, then re-run."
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

apply_metric() {
  local project="$1" file="$2" name verb describe_err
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

  for project in $(production_project_ids); do
    for file in "$metrics_dir"/*.json; do
      apply_metric "$project" "$file"
    done
  done

  if [ "$dry_run" -eq 1 ]; then
    echo "Dry run only. Nothing was changed."
  else
    echo "Production counters are up to date."
  fi
}

# An empty CDPATH keeps cd from printing the directory it found, which would end up
# in script_dir.
script_dir="$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
metrics_dir="${script_dir}/../../infra/modules/log-metrics/metrics"

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main "$@"
fi
