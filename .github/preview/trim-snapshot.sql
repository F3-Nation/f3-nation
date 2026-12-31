-- Trim the sanitized dev snapshot down to what the map needs, for previews
-- labeled `preview-snapshot` (see preview-env.yml). Runs after
-- `pnpm db:load:snapshot` and before `pnpm db:seed:local`.
--
-- Previews are public and the local API keys are in the repo, so keep only
-- the org tree, locations, events and their types. Drop every person except
-- the seeded dev users, including anyone who owns an API key. The local
-- keys are recreated by the seed that runs after this script. Keep event
-- instances near today so the database fits the sidecar's in-memory volume
-- and restores quickly on cold start.
BEGIN;
DELETE FROM positions_x_orgs_x_users;
DELETE FROM attendance;
DELETE FROM achievements_x_users;
DELETE FROM expansions_x_users;
DELETE FROM slack_users;
DELETE FROM auth_accounts;
-- trim-people: start
-- Seed runs after this script and recreates the local keys. A key whose
-- owner is not a dev user would keep that person on the public preview,
-- so drop every key and then every non-dev user.
DELETE FROM roles_x_api_keys_x_org;
DELETE FROM api_keys;
DELETE FROM roles_x_users_x_org
  WHERE user_id IN (
    SELECT id FROM users
    WHERE email IS NULL OR email NOT LIKE 'dev-%@f3local.dev'
  );
DELETE FROM users
  WHERE email IS NULL OR email NOT LIKE 'dev-%@f3local.dev';
-- trim-people: end
DELETE FROM event_instances
  WHERE start_date < CURRENT_DATE - 7 OR start_date > CURRENT_DATE + 60;
-- The audit triggers copied every deleted row into public_history; clear it so
-- the removed people don't come back through the history tables.
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public_history' LOOP
    EXECUTE format('TRUNCATE public_history.%I', t);
  END LOOP;
END $$;
-- Tables that may keep rows, as schema.table. drizzle.* may keep its
-- migration rows. Every other table in a non-system schema is emptied
-- and then the check fails if any row remains, so a new person table
-- cannot ride along in the public preview.
-- trim-keep: start
CREATE TEMP TABLE trim_keep (name text PRIMARY KEY) ON COMMIT DROP;
INSERT INTO trim_keep (name) VALUES
  ('public.orgs'),
  ('public.locations'),
  ('public.events'),
  ('public.event_types'),
  ('public.event_tags'),
  ('public.positions'),
  ('public.achievements'),
  ('public.roles'),
  ('public.permissions'),
  ('public.roles_x_permissions'),
  ('public.events_x_event_types'),
  ('public.event_tags_x_events'),
  ('public.event_instances'),
  ('public.event_instances_x_event_types'),
  ('public.event_tags_x_event_instances'),
  ('public.users'),
  ('public.roles_x_users_x_org'),
  ('public.api_keys'),
  ('public.roles_x_api_keys_x_org'),
  ('auth.oauth_clients');
-- trim-keep: end
-- Replica skips FK and audit triggers so the delete order does not matter
-- and deleted people are not copied into public_history. The connection
-- ends with this script.
SET session_replication_role = replica;
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT n.nspname AS s, c.relname AS t
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind = 'r'
      AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND n.nspname NOT LIKE 'pg_%'
      AND n.nspname <> 'drizzle'
      AND NOT EXISTS (
        SELECT 1 FROM trim_keep k
        WHERE k.name = n.nspname || '.' || c.relname
      )
  LOOP
    EXECUTE format('DELETE FROM %I.%I', r.s, r.t);
  END LOOP;
END $$;
SET session_replication_role = DEFAULT;
-- trim-check: start
DO $$
DECLARE
  schemas text[] := ARRAY[
    'public', 'auth', 'identity', 'slackbot', 'codex', 'audit', 'public_history',
    'drizzle'
  ];
  n bigint;
  r record;
  sch text;
BEGIN
  FOR sch IN
    SELECT nspname FROM pg_namespace
    WHERE nspname NOT IN ('pg_catalog', 'information_schema')
      AND nspname NOT LIKE 'pg_%'
      AND nspname <> ALL (schemas)
  LOOP
    RAISE EXCEPTION 'trim-snapshot: schema % is not created by migrations', sch;
  END LOOP;
  FOR r IN
    SELECT n.nspname AS s, c.relname AS t
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind = 'r'
      AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND n.nspname NOT LIKE 'pg_%'
      AND n.nspname <> 'drizzle'
      AND NOT EXISTS (
        SELECT 1 FROM trim_keep k
        WHERE k.name = n.nspname || '.' || c.relname
      )
  LOOP
    EXECUTE format('SELECT count(*) FROM %I.%I', r.s, r.t) INTO n;
    IF n > 0 THEN
      RAISE EXCEPTION 'trim-snapshot: %.% has % rows and is not on the allowlist', r.s, r.t, n;
    END IF;
  END LOOP;
END $$;
-- trim-check: end
-- trim-dev-users: start
DO $$
DECLARE n bigint;
BEGIN
  SELECT count(*) INTO n FROM users
  WHERE email IS NULL OR email NOT LIKE 'dev-%@f3local.dev';
  IF n > 0 THEN
    RAISE EXCEPTION 'trim-snapshot: % non-dev users remain', n;
  END IF;
END $$;
-- trim-dev-users: end
COMMIT;
