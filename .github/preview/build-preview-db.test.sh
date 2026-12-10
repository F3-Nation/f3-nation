#!/usr/bin/env bash
# The preview database build has two paths. The snapshot path must load, then
# trim, then seed, and a failing step must stop the rest. Neither path needs
# Docker: PREVIEW_DB_RUNNER records the step names.
# Run directly: bash .github/preview/build-preview-db.test.sh
set -uo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
build="${script_dir}/build-preview-db.sh"
failures=0

assert_eq() {
  local description="$1" expected="$2" actual="$3"
  if [[ "$expected" != "$actual" ]]; then
    echo "FAIL: ${description}"
    echo "  expected: ${expected}"
    echo "  actual:   ${actual}"
    failures=$((failures + 1))
  else
    echo "PASS: ${description}"
  fi
}

tmp_dir=""
trap 'if [[ -n "$tmp_dir" ]]; then rm -rf "$tmp_dir"; fi' EXIT
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/build-preview-db-test.XXXXXX")" || exit 1

cat >"$tmp_dir/runner" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$1" >>"$PREVIEW_DB_LOG"
if [[ -n "${PREVIEW_DB_FAIL_ON:-}" && "$1" == "$PREVIEW_DB_FAIL_ON" ]]; then
  exit 1
fi
STUB
chmod +x "$tmp_dir/runner"

# Prints "<exit>: <comma-separated steps>".
run_build() {
  local use_snapshot="$1" fail_on="${2:-}"
  local log="$tmp_dir/steps.log"
  : >"$log"
  local out code
  set +e
  out="$(
    PREVIEW_DB_RUNNER="$tmp_dir/runner" \
      PREVIEW_DB_LOG="$log" \
      PREVIEW_DB_FAIL_ON="$fail_on" \
      USE_SNAPSHOT="$use_snapshot" \
      bash "$build" 2>&1
  )"
  code=$?
  set +e
  local steps
  steps="$(paste -sd, "$log")"
  printf '%s: %s\n' "$code" "$steps"
  if [[ -n "$out" ]]; then
    printf 'stderr: %s\n' "$out" >&2
  fi
}

seed_steps="start_postgres,wait_postgres,write_env,migrate,seed,fixtures,dump,remove_postgres,count_dump"
snapshot_steps="start_postgres,wait_postgres,write_env,migrate,record_catalog,mark_disposable,load_snapshot,trim_snapshot,check_catalog,seed,fixtures,dump,remove_postgres,count_dump"

assert_eq "seed path migrates then seeds, and does not load or trim" \
  "0: ${seed_steps}" \
  "$(run_build false)"

assert_eq "snapshot path loads, then trims, then seeds" \
  "0: ${snapshot_steps}" \
  "$(run_build true)"

assert_eq "a failed snapshot load does not trim or seed" \
  "1: start_postgres,wait_postgres,write_env,migrate,record_catalog,mark_disposable,load_snapshot" \
  "$(run_build true load_snapshot)"

assert_eq "a failed catalog check does not seed" \
  "1: start_postgres,wait_postgres,write_env,migrate,record_catalog,mark_disposable,load_snapshot,trim_snapshot,check_catalog" \
  "$(run_build true check_catalog)"

assert_eq "a failed trim does not seed" \
  "1: start_postgres,wait_postgres,write_env,migrate,record_catalog,mark_disposable,load_snapshot,trim_snapshot" \
  "$(run_build true trim_snapshot)"

assert_eq "a failed migrate stops before either dataset" \
  "1: start_postgres,wait_postgres,write_env,migrate" \
  "$(run_build false migrate)"

trim_fn="$(awk '/^trim_snapshot\(\)/,/^}/' "$build")"
if [[ "$trim_fn" == *"-q"* ]]; then
  echo "FAIL: trim_snapshot still passes -q, so delete counts stay out of the log"
  failures=$((failures + 1))
else
  echo "PASS: trim_snapshot does not pass -q"
fi
if [[ "$trim_fn" == *"ON_ERROR_STOP=1"* ]]; then
  echo "PASS: trim_snapshot stops on a SQL error"
else
  echo "FAIL: trim_snapshot lost ON_ERROR_STOP=1"
  failures=$((failures + 1))
fi

# docker exec without -i never reads the heredoc, so both catalog files
# would be empty and the diff would pass. This stub prints a schema line
# only when -i is present and the SQL arrives on stdin.
cat >"$tmp_dir/docker" <<'STUB'
#!/usr/bin/env bash
# EMPTY_CATALOG=1: a successful exec that prints no rows, so the capture
# file stays empty. The build must fail on that, not only mention the check.
if [[ "${EMPTY_CATALOG:-}" == "1" ]]; then
  exit 0
fi
interactive=false
for arg in "$@"; do
  if [[ "$arg" == "-i" ]]; then
    interactive=true
  fi
done
sql=""
if [[ "$interactive" == true ]]; then
  sql="$(cat)"
fi
if [[ "$interactive" == true && "$sql" == *"pg_namespace"* ]]; then
  printf 'schema public\n'
fi
STUB
chmod +x "$tmp_dir/docker"

dump_fn="$(awk '/^dump_catalog\(\)/,/^}/' "$build")"
{
  echo "set -o pipefail"
  echo "$dump_fn"
  echo 'dump_catalog "$1"'
} >"$tmp_dir/run-catalog.sh"

catalog_file="$tmp_dir/catalog.txt"
set +e
PATH="$tmp_dir:$PATH" bash "$tmp_dir/run-catalog.sh" "$catalog_file" \
  >"$tmp_dir/catalog.out" 2>"$tmp_dir/catalog.err"
catalog_code=$?
set +e
catalog_body="$(cat "$catalog_file" 2>/dev/null || true)"
if [[ "$catalog_code" -eq 0 && "$catalog_body" == *"schema public"* ]]; then
  echo "PASS: catalog capture is non-empty when docker exec has -i"
else
  echo "FAIL: catalog capture was empty or the query did not run (exit ${catalog_code})"
  cat "$tmp_dir/catalog.err"
  failures=$((failures + 1))
fi
empty_file="$tmp_dir/empty-catalog.txt"
set +e
EMPTY_CATALOG=1 PATH="$tmp_dir:$PATH" bash "$tmp_dir/run-catalog.sh" "$empty_file" \
  >"$tmp_dir/empty.out" 2>"$tmp_dir/empty.err"
empty_code=$?
set +e
if [[ "$empty_code" -ne 0 ]] && grep -q "catalog capture is empty" "$tmp_dir/empty.err"; then
  echo "PASS: an empty catalog capture fails the build"
else
  echo "FAIL: an empty catalog capture did not fail the build (exit ${empty_code})"
  cat "$tmp_dir/empty.err"
  failures=$((failures + 1))
fi

if [[ "$failures" -ne 0 ]]; then
  echo "${failures} failed"
  exit 1
fi
echo "ok"
