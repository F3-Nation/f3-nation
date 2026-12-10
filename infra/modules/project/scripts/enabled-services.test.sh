#!/usr/bin/env bash
# Tests for enabled-services.sh, the module's external data program: its
# output for a project, and that a missing project or a failed gcloud call
# exits non-zero rather than reporting a project with no APIs.
# `gcloud` is replaced by a stub that prints $SERVICES_JSON, or fails when
# $GCLOUD_FAIL is set.
# Run directly: bash infra/modules/project/scripts/enabled-services.test.sh
set -uo pipefail

if ! command -v jq >/dev/null 2>&1; then
  echo "FAIL: jq is required" >&2
  exit 1
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
failures=0

tmp_dir=""
trap 'if [[ -n "$tmp_dir" ]]; then rm -rf "$tmp_dir"; fi' EXIT
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/enabled-services-test.XXXXXX")" || exit 1

cat >"$tmp_dir/gcloud" <<'STUB'
#!/usr/bin/env bash
echo "$*" >"$(dirname "$0")/args.log"
if [[ -n "${GCLOUD_FAIL:-}" ]]; then
  echo "ERROR: permission denied" >&2
  exit 1
fi
printf '%s\n' "${SERVICES_JSON}"
STUB
chmod +x "$tmp_dir/gcloud"

# Runs enabled-services.sh with $1 as its query; sets $status and $out.
run() {
  status=0
  out="$(PATH="$tmp_dir:$PATH" bash "$script_dir/enabled-services.sh" <<<"$1" 2>/dev/null)" || status=$?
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

export SERVICES_JSON='[{"config":{"name":"run.googleapis.com"}},{"config":{"name":"iam.googleapis.com"}}]'
run '{"project":"p1"}'
assert_eq "lists the enabled APIs, sorted" '0 {"services":"iam.googleapis.com,run.googleapis.com"}' "$status $out"
assert_eq "asks gcloud about the queried project" "services list --enabled --project=p1 --format=json" "$(cat "$tmp_dir/args.log")"

SERVICES_JSON='[]' run '{"project":"p1"}'
assert_eq "a project with no APIs prints an empty list" '0 {"services":""}' "$status $out"

run '{}'
assert_eq "a query with no project fails" "1 " "$status $out"

GCLOUD_FAIL=1 run '{"project":"p1"}'
assert_eq "a failed gcloud call fails instead of reporting no APIs" "1 " "$status $out"

if [[ "$failures" -ne 0 ]]; then
  echo "${failures} test(s) failed"
  exit 1
fi
