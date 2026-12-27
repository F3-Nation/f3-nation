#!/usr/bin/env bash
# Tests for log-metrics.sh, the module's external data program: its
# output for a project, and that a missing project or a failed gcloud call
# exits non-zero rather than reporting a project with no log-based metrics.
# `gcloud` is replaced by a stub that prints $METRICS_JSON, or fails when
# $GCLOUD_FAIL is set.
# Run directly: bash infra/modules/project/scripts/log-metrics.test.sh
set -uo pipefail

if ! command -v jq >/dev/null 2>&1; then
  echo "FAIL: jq is required" >&2
  exit 1
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
failures=0

tmp_dir=""
trap 'if [[ -n "$tmp_dir" ]]; then rm -rf "$tmp_dir"; fi' EXIT
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/log-metrics-test.XXXXXX")" || exit 1

cat >"$tmp_dir/gcloud" <<'STUB'
#!/usr/bin/env bash
echo "$*" >"$(dirname "$0")/args.log"
if [[ -n "${GCLOUD_FAIL:-}" ]]; then
  echo "ERROR: permission denied" >&2
  exit 1
fi
printf '%s\n' "${METRICS_JSON}"
STUB
chmod +x "$tmp_dir/gcloud"

# Runs log-metrics.sh with $1 as its query; sets $status and $out.
run() {
  status=0
  out="$(PATH="$tmp_dir:$PATH" bash "$script_dir/log-metrics.sh" <<<"$1" 2>/dev/null)" || status=$?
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

export METRICS_JSON='[{"name":"error_pipeline_failure_count","filter":"x"},{"name":"app_error_count","filter":"y"}]'
run '{"project":"p1"}'
assert_eq "lists the metrics, sorted" '0 {"metrics":"app_error_count,error_pipeline_failure_count"}' "$status $out"
assert_eq "asks gcloud about the queried project" "logging metrics list --project=p1 --format=json" "$(cat "$tmp_dir/args.log")"

METRICS_JSON='[]' run '{"project":"p1"}'
assert_eq "a project with no metrics prints an empty list" '0 {"metrics":""}' "$status $out"

run '{}'
assert_eq "a query with no project fails" "1 " "$status $out"

GCLOUD_FAIL=1 run '{"project":"p1"}'
assert_eq "a failed gcloud call fails instead of reporting no metrics" "1 " "$status $out"

if [[ "$failures" -ne 0 ]]; then
  echo "${failures} test(s) failed"
  exit 1
fi
