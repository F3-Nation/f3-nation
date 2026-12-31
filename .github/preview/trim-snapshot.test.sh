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
check_out=""
# ci.yml pins this digest. It is the Postgres 18.6 mirror of
# postgres:18.6-trixie, not a Docker Hub pull. TRIM_SNAPSHOT_POSTGRES_IMAGE
# overrides it, the same way the other Postgres tests override their image.
postgres_image="${TRIM_SNAPSHOT_POSTGRES_IMAGE:-ghcr.io/f3-nation/f3-nation-ci-postgres@sha256:55d810d8c285ca9aa56d4b8594f31e2b09b300ed64c9b072980216d33fb6f449}"

if ! command -v docker >/dev/null 2>&1; then
  echo "FAIL: docker is required"
  exit 1
fi

keep="$(awk '/trim-keep: start/,/trim-keep: end/' "$sql")"
check="$(awk '/trim-check: start/,/trim-check: end/' "$sql")"
people="$(awk '/trim-people: start/,/trim-people: end/' "$sql")"
dev_users="$(awk '/trim-dev-users: start/,/trim-dev-users: end/' "$sql")"
if [[ "$keep" != *"CREATE TEMP TABLE trim_keep"* || "$check" != *"not on the allowlist"* ]]; then
  echo "FAIL: could not find the allowlist check in trim-snapshot.sql"
  exit 1
fi
if [[ "$people" != *"DELETE FROM api_keys"* || "$people" == *"owner_id FROM api_keys"* ]]; then
  echo "FAIL: api key owners are still exempt from the user delete"
  exit 1
fi
if [[ "$dev_users" != *"non-dev users remain"* ]]; then
  echo "FAIL: the non-dev user check is missing"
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
  if [[ -n "$check_out" ]]; then
    rm -f "$check_out"
  fi
}
trap cleanup EXIT
check_out="$(mktemp)"

docker run -d --name "$container" \
  -e POSTGRES_HOST_AUTH_METHOD=trust \
  -e POSTGRES_PASSWORD=postgres \
  "$postgres_image" >/dev/null

# The image first starts a temporary server that listens on the local socket
# only. Probe TCP, so that this waits for the final server.
for _ in $(seq 1 30); do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
if ! docker exec "$container" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then
  echo "FAIL: postgres did not become ready"
  exit 1
fi

run_check() {
  docker exec -i "$container" psql -U postgres -d postgres -v ON_ERROR_STOP=1
}

# Stops the test when the rows to check could not be set up, so that this is
# never reported as a verdict on the allowlist.
run_fixture() {
  if ! docker exec -i "$container" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q "$@"; then
    echo "FAIL: could not set up the test data"
    exit 1
  fi
}

for table in update_requests user_strava_credentials slack_spaces expansions_x_users; do
  run_fixture -c \
    "DROP TABLE IF EXISTS ${table}; CREATE TABLE ${table} (id int); INSERT INTO ${table} VALUES (1);"
  if printf 'BEGIN;\n%s\n%s\nCOMMIT;\n' "$keep" "$check" | run_check >"$check_out" 2>&1; then
    echo "FAIL: a row in ${table} was allowed"
    failures=$((failures + 1))
  elif ! grep -q "not on the allowlist" "$check_out"; then
    echo "FAIL: ${table} failed for a different reason"
    cat "$check_out"
    failures=$((failures + 1))
  else
    echo "PASS: a row in ${table} is rejected"
  fi
  run_fixture -c "DROP TABLE IF EXISTS ${table};"
done

run_fixture -c \
  "DROP TABLE IF EXISTS orgs; CREATE TABLE orgs (id int); INSERT INTO orgs VALUES (1);"
if printf 'BEGIN;\n%s\n%s\nCOMMIT;\n' "$keep" "$check" | run_check >"$check_out" 2>&1; then
  echo "PASS: an allowlisted table may keep rows"
else
  echo "FAIL: public.orgs was rejected"
  cat "$check_out"
  failures=$((failures + 1))
fi

run_fixture -c \
  "CREATE SCHEMA extra; CREATE TABLE extra.secret (id int);"
if printf 'BEGIN;\n%s\n%s\nCOMMIT;\n' "$keep" "$check" | run_check >"$check_out" 2>&1; then
  echo "FAIL: an extra schema was allowed"
  failures=$((failures + 1))
elif ! grep -q "not created by migrations" "$check_out"; then
  echo "FAIL: extra schema failed for a different reason"
  cat "$check_out"
  failures=$((failures + 1))
else
  echo "PASS: a schema migrations do not create is rejected"
fi

run_fixture <<'SQL'
DROP TABLE IF EXISTS roles_x_users_x_org, roles_x_api_keys_x_org, api_keys, users;
CREATE TABLE users (id int PRIMARY KEY, email text);
CREATE TABLE api_keys (id int PRIMARY KEY, owner_id int);
CREATE TABLE roles_x_api_keys_x_org (api_key_id int, role_id int, org_id int);
CREATE TABLE roles_x_users_x_org (user_id int, role_id int, org_id int);
INSERT INTO users (id, email) VALUES
  (1, 'person@example.com'),
  (2, 'dev-admin@f3local.dev');
INSERT INTO api_keys (id, owner_id) VALUES (10, 1);
INSERT INTO roles_x_api_keys_x_org (api_key_id, role_id, org_id) VALUES (10, 1, 1);
INSERT INTO roles_x_users_x_org (user_id, role_id, org_id) VALUES (1, 1, 1), (2, 1, 1);
SQL

if printf 'BEGIN;\n%s\n%s\nCOMMIT;\n' "$people" "$dev_users" | run_check >"$check_out" 2>&1; then
  left="$(docker exec "$container" psql -U postgres -d postgres -At -c \
    "SELECT count(*) FROM users WHERE email IS NULL OR email NOT LIKE 'dev-%@f3local.dev'")"
  keys="$(docker exec "$container" psql -U postgres -d postgres -At -c \
    "SELECT count(*) FROM api_keys")"
  devs="$(docker exec "$container" psql -U postgres -d postgres -At -c \
    "SELECT count(*) FROM users WHERE email LIKE 'dev-%@f3local.dev'")"
  if [[ "$left" != "0" || "$keys" != "0" || "$devs" != "1" ]]; then
    echo "FAIL: api key owner was not trimmed (users=${left} keys=${keys} devs=${devs})"
    failures=$((failures + 1))
  else
    echo "PASS: an api key owner is trimmed and the dev user stays"
  fi
else
  echo "FAIL: trimming an api key owner errored"
  cat "$check_out"
  failures=$((failures + 1))
fi

run_fixture -c \
  "INSERT INTO users (id, email) VALUES (3, 'left-behind@example.com');"
if printf 'BEGIN;\n%s\nCOMMIT;\n' "$dev_users" | run_check >"$check_out" 2>&1; then
  echo "FAIL: a leftover non-dev user was allowed"
  failures=$((failures + 1))
elif ! grep -q "non-dev users remain" "$check_out"; then
  echo "FAIL: leftover non-dev user failed for a different reason"
  cat "$check_out"
  failures=$((failures + 1))
else
  echo "PASS: a leftover non-dev user fails the build"
fi

if [[ "$failures" -ne 0 ]]; then
  echo "${failures} failed"
  exit 1
fi
echo "ok"
