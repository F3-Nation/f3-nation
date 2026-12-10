#!/usr/bin/env bash
# The trim's final check is an allowlist. A row in a person table the
# allowlist does not name must fail that check, and an extra schema must
# fail it too. Needs Docker. Run directly:
#   bash .github/preview/trim-snapshot.test.sh
set -uo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
sql="${script_dir}/trim-snapshot.sql"
failures=0
container="trim-snapshot-test-$$"

if ! command -v docker >/dev/null 2>&1; then
  echo "FAIL: docker is required"
  exit 1
fi

keep="$(awk '/trim-keep: start/,/trim-keep: end/' "$sql")"
check="$(awk '/trim-check: start/,/trim-check: end/' "$sql")"
if [[ "$keep" != *"CREATE TEMP TABLE trim_keep"* || "$check" != *"not on the allowlist"* ]]; then
  echo "FAIL: could not find the allowlist check in trim-snapshot.sql"
  exit 1
fi

for table in update_requests user_strava_credentials slack_spaces expansions_x_users; do
  if [[ "$keep" == *"public.${table}"* ]]; then
    echo "FAIL: ${table} is on the allowlist"
    failures=$((failures + 1))
  else
    echo "PASS: ${table} is not on the allowlist"
  fi
done

cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker run -d --name "$container" \
  -e POSTGRES_HOST_AUTH_METHOD=trust \
  -e POSTGRES_PASSWORD=postgres \
  postgres:18.0 >/dev/null

for _ in $(seq 1 30); do
  if docker exec "$container" pg_isready -U postgres >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
if ! docker exec "$container" pg_isready -U postgres >/dev/null 2>&1; then
  echo "FAIL: postgres did not become ready"
  exit 1
fi

run_check() {
  docker exec -i "$container" psql -U postgres -d postgres -v ON_ERROR_STOP=1
}

for table in update_requests user_strava_credentials slack_spaces expansions_x_users; do
  docker exec "$container" psql -U postgres -d postgres -q -c \
    "DROP TABLE IF EXISTS ${table}; CREATE TABLE ${table} (id int); INSERT INTO ${table} VALUES (1);"
  if printf 'BEGIN;\n%s\n%s\nCOMMIT;\n' "$keep" "$check" | run_check >/tmp/trim-check.out 2>&1; then
    echo "FAIL: a row in ${table} was allowed"
    failures=$((failures + 1))
  elif ! grep -q "not on the allowlist" /tmp/trim-check.out; then
    echo "FAIL: ${table} failed for a different reason"
    cat /tmp/trim-check.out
    failures=$((failures + 1))
  else
    echo "PASS: a row in ${table} is rejected"
  fi
  docker exec "$container" psql -U postgres -d postgres -q -c "DROP TABLE IF EXISTS ${table};"
done

docker exec "$container" psql -U postgres -d postgres -q -c \
  "DROP TABLE IF EXISTS orgs; CREATE TABLE orgs (id int); INSERT INTO orgs VALUES (1);"
if printf 'BEGIN;\n%s\n%s\nCOMMIT;\n' "$keep" "$check" | run_check >/tmp/trim-check.out 2>&1; then
  echo "PASS: an allowlisted table may keep rows"
else
  echo "FAIL: public.orgs was rejected"
  cat /tmp/trim-check.out
  failures=$((failures + 1))
fi

docker exec "$container" psql -U postgres -d postgres -q -c \
  "CREATE SCHEMA extra; CREATE TABLE extra.secret (id int);"
if printf 'BEGIN;\n%s\n%s\nCOMMIT;\n' "$keep" "$check" | run_check >/tmp/trim-check.out 2>&1; then
  echo "FAIL: an extra schema was allowed"
  failures=$((failures + 1))
elif ! grep -q "not created by migrations" /tmp/trim-check.out; then
  echo "FAIL: extra schema failed for a different reason"
  cat /tmp/trim-check.out
  failures=$((failures + 1))
else
  echo "PASS: a schema migrations do not create is rejected"
fi

if [[ "$failures" -ne 0 ]]; then
  echo "${failures} failed"
  exit 1
fi
echo "ok"
