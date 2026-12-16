#!/usr/bin/env bash
# Build the preview database dump (.github/preview/seed.sql).
#
# The seed path migrates and loads the deterministic local seed. With
# USE_SNAPSHOT=true it loads the sanitized dev snapshot first, trims it to
# the map's tables, then seeds, so the E2E fixtures exist on top of
# real-shaped data. A failing command stops the script: a partial database
# must not be dumped into the preview image.
#
# Tests set PREVIEW_DB_RUNNER to an executable that receives each step name
# and can fail one. The workflow does not set it, so each step runs.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$root"

run_step() {
  if [[ -n "${PREVIEW_DB_RUNNER:-}" ]]; then
    "${PREVIEW_DB_RUNNER}" "$1"
    return
  fi
  "$1"
}

start_postgres() {
  docker run -d --name seed-postgres \
    -e POSTGRES_USER=f3local -e POSTGRES_PASSWORD=f3local -e POSTGRES_DB=f3nation \
    -p 5433:5432 postgres:18.7-trixie@sha256:64c8b0d31e4ab6ea665e8426ea406a94bf52de3c05b3a4a8bf713704eefa9328
}

wait_postgres() {
  until docker exec seed-postgres pg_isready -U f3local -d f3nation >/dev/null 2>&1; do
    sleep 1
  done
}

write_env() {
  # db scripts (pnpm db:migrate:local / db:seed:local) load env via dotenv
  # from packages/db/.env
  echo 'DATABASE_URL=postgresql://f3local:f3local@localhost:5433/f3nation' > packages/db/.env
}

migrate() {
  # CI= lets migrate.ts run (it refuses when CI is set); the database is
  # the throwaway seed-postgres container above, so the local-only guard passes.
  # SKIP_ENV_VALIDATION keeps @acme/env from demanding the full var set.
  CI='' SKIP_ENV_VALIDATION=1 pnpm db:migrate:local
}

mark_disposable() {
  # seed-postgres is a fresh throwaway container: mark it disposable the
  # way pnpm local:setup does, so the loader's local-only guard passes.
  docker exec seed-postgres psql -U f3local -d f3nation -q \
    -c "COMMENT ON DATABASE f3nation IS 'f3-disposable-local-v1'"
}

catalog_dir=""

dump_catalog() {
  # -i is required. Without it docker exec never reads this heredoc, psql
  # prints nothing, and the before/after files compare equal.
  docker exec -i seed-postgres psql -U f3local -d f3nation -v ON_ERROR_STOP=1 -At <<'SQL' | sort >"$1"
SELECT 'schema ' || nspname FROM pg_namespace
 WHERE nspname NOT IN ('pg_catalog', 'information_schema') AND nspname NOT LIKE 'pg_%'
UNION ALL
SELECT 'function ' || n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_%'
UNION ALL
SELECT 'trigger ' || n.nspname || '.' || c.relname || '.' || t.tgname
  FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE NOT t.tgisinternal
   AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_%';
SQL
  # A migrated database has at least `schema public`. An empty file means
  # the query never ran, so the later diff would pass for any snapshot.
  if [[ ! -s "$1" ]]; then
    echo "catalog capture is empty; the schema query did not run" >&2
    exit 1
  fi
}

record_catalog() {
  # What migrate created. check_catalog fails if the snapshot adds a
  # schema, function or trigger that a migrate-only database lacks.
  catalog_dir="$(mktemp -d)"
  dump_catalog "$catalog_dir/before"
}

check_catalog() {
  dump_catalog "$catalog_dir/after"
  if ! diff -u "$catalog_dir/before" "$catalog_dir/after"; then
    echo "snapshot added schemas, functions or triggers that migrations do not create" >&2
    exit 1
  fi
  rm -rf "$catalog_dir"
}

load_snapshot() {
  # The loader also checks the container itself, named
  # <F3_CONTAINER_PREFIX>-postgres.
  CI='' F3_CONTAINER_PREFIX=seed SKIP_ENV_VALIDATION=1 pnpm db:load:snapshot --yes
}

trim_snapshot() {
  # Quiet mode is off so the DELETE counts appear in the job log.
  # ON_ERROR_STOP makes a failed trim check roll back and fail this step.
  docker exec -i seed-postgres psql -U f3local -d f3nation -v ON_ERROR_STOP=1 \
    < .github/preview/trim-snapshot.sql
}

seed() {
  CI='' SKIP_ENV_VALIDATION=1 pnpm db:seed:local
}

fixtures() {
  # Preview-only E2E auth fixtures (docs/PREVIEW_AUTH.md). Previews
  # have no SMTP, so the auth app's email-MFA send path can't work;
  # instead pre-provision deterministic MFA codes (the plainly-fake
  # code 424242, stored as its SHA-256 like apps/auth does) for the
  # seeded dev users, and mark them onboarded so /api/oauth/authorize
  # doesn't bounce them to /onboarding. Codes are consume-once, so
  # seed a stack of 40 per user; the in-memory DB restores all of
  # them on every cold start.
  docker exec -i seed-postgres psql -U f3local -d f3nation -v ON_ERROR_STOP=1 <<'SQL'
    UPDATE users
    SET meta = (coalesce(meta::jsonb, '{}'::jsonb)
                || '{"onboarding_completed": true}'::jsonb)::json
    WHERE email LIKE 'dev-%@f3local.dev';
    INSERT INTO auth.email_mfa_codes (id, email, code_hash, expires_at)
    SELECT gen_random_uuid()::text,
           u.email,
           -- SHA-256 of "424242"
           '833dfc7e3eb11230369904322cc8481b2b9a166d965557f97d4832cd92e072af',
           '2099-01-01 00:00:00'
    FROM users u, generate_series(1, 40)
    WHERE u.email LIKE 'dev-%@f3local.dev';
SQL
}

dump() {
  docker exec seed-postgres pg_dump -U f3local --no-owner --no-privileges f3nation \
    > .github/preview/seed.sql
}

remove_postgres() {
  docker rm -f seed-postgres
}

count_dump() {
  wc -l .github/preview/seed.sql
}

run_step start_postgres
run_step wait_postgres
run_step write_env
run_step migrate
if [[ "${USE_SNAPSHOT:-}" == "true" ]]; then
  run_step record_catalog
  run_step mark_disposable
  run_step load_snapshot
  run_step trim_snapshot
  run_step check_catalog
fi
run_step seed
run_step fixtures
run_step dump
run_step remove_postgres
run_step count_dump
