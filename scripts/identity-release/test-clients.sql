-- Creates the release-test OAuth clients on the sign-in provider (identity schema).
-- Run per environment, once the identity schema migrations are in that database.
--
--   psql <connection for f3_staging> -X -v env=staging -f test-clients.sql
--   psql <connection for f3_prod>    -X -v env=prod    -f test-clients.sql
--
-- Needs INSERT on identity.oauth_resource, identity.oauth_client and
-- identity.oauth_client_resource (app_auth, db_owner or the migrator all have it).
-- Safe to re-run: existing rows are left as they are.
--
-- What it creates (the same shape the provider's own tests register):
--   f3-release-test      public PKCE *native* client: openid profile email offline_access,
--                        authorization_code + refresh_token, linked to the API audience.
--                        This is the one the validation script drives end to end.
--   f3-release-test-web  public PKCE *web* client: openid profile email, authorization_code
--                        only. Used for one check: asking it for offline_access must fail
--                        with invalid_scope (web apps never get refresh tokens).
-- No client secret: both are public clients (token_endpoint_auth_method = none).
-- Redirects go to a path on the provider's own domain that answers 404, so the
-- code only ever shows up in the tester's own address bar. Change
-- redirect_uri / post_logout_uri below if you want somewhere else.
-- Remove everything afterwards with test-clients-cleanup.sql.

\set ON_ERROR_STOP on

\if :{?env}
\else
  \echo 'Pass -v env=staging or -v env=prod'
  \quit
\endif

SELECT :'env' IN ('staging', 'prod') AS env_ok \gset
\if :env_ok
\else
  \echo 'env must be staging or prod'
  \quit
\endif

-- Values per environment (see ADR 0009).
SELECT
  CASE :'env' WHEN 'staging' THEN 'f3_staging' ELSE 'f3_prod' END AS expected_db,
  CASE :'env' WHEN 'staging' THEN 'https://staging.auth3.f3nation.com'
                             ELSE 'https://auth3.f3nation.com' END AS origin,
  -- F3_API_AUDIENCE on the identity service. Must match it exactly.
  CASE :'env' WHEN 'staging' THEN 'https://staging.api.f3nation.com'
                             ELSE 'https://api.f3nation.com' END AS api_audience
\gset
\set redirect_uri :origin/release-test/callback
\set post_logout_uri :origin/

SELECT current_database() = :'expected_db' AS right_database \gset
\if :right_database
\else
  \echo 'Connected to the wrong database for this env. Nothing was written.'
  \quit
\endif

BEGIN;

-- The API resource. The provider also inserts this row by itself on its first
-- resource lookup (insert-only, name = identifier), so this matches that and
-- does nothing if it's already there. The client link below needs it to exist.
-- Cleanup leaves it in place: real clients link to it.
INSERT INTO identity.oauth_resource
  (identifier, name, disabled, dpop_bound_access_tokens_required, policy_version, created_at, updated_at)
VALUES
  (:'api_audience', :'api_audience', false, false, 1, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')
ON CONFLICT (identifier) DO NOTHING;

INSERT INTO identity.oauth_client
  (client_id, client_secret, name, disabled, skip_consent, enable_end_session,
   scopes, redirect_uris, post_logout_redirect_uris, token_endpoint_auth_method,
   application_type, grant_types, response_types, require_pkce, created_at, updated_at)
VALUES
  ('f3-release-test', NULL, 'F3 release test (native, delete after testing)', false, true, true,
   ARRAY['openid', 'profile', 'email', 'offline_access'],
   ARRAY[:'redirect_uri'], ARRAY[:'post_logout_uri'], 'none',
   'native', ARRAY['authorization_code', 'refresh_token'], ARRAY['code'], true,
   now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC'),
  ('f3-release-test-web', NULL, 'F3 release test (web, delete after testing)', false, true, true,
   ARRAY['openid', 'profile', 'email'],
   ARRAY[:'redirect_uri'], ARRAY[:'post_logout_uri'], 'none',
   'web', ARRAY['authorization_code'], ARRAY['code'], true,
   now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')
ON CONFLICT (client_id) DO NOTHING;

-- Without this link the provider answers invalid_target when the client asks
-- for the API audience (per-client resource checks are on by default).
INSERT INTO identity.oauth_client_resource (client_id, resource_id, created_at)
VALUES
  ('f3-release-test', :'api_audience', now() AT TIME ZONE 'UTC'),
  ('f3-release-test-web', :'api_audience', now() AT TIME ZONE 'UTC')
ON CONFLICT (client_id, resource_id) DO NOTHING;

COMMIT;

-- What's there now. Both rows should show disabled = f and a resource link.
SELECT c.client_id, c.application_type, c.disabled, c.scopes, c.grant_types,
       c.redirect_uris, c.post_logout_redirect_uris, r.resource_id
FROM identity.oauth_client c
LEFT JOIN identity.oauth_client_resource r ON r.client_id = c.client_id
WHERE c.client_id IN ('f3-release-test', 'f3-release-test-web')
ORDER BY c.client_id;

SELECT identifier, name, disabled FROM identity.oauth_resource WHERE identifier = :'api_audience';
