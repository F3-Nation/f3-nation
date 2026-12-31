-- Removes the release-test clients made by test-clients.sql.
--
--   psql <connection for f3_staging> -X -v env=staging -f test-clients-cleanup.sql
--   psql <connection for f3_prod>    -X -v env=prod    -f test-clients-cleanup.sql
--
-- Deleting the client row cascades (foreign keys on the identity schema) to its
-- oauth_client_resource links, oauth_consent, oauth_access_token and
-- oauth_refresh_token rows, so any token issued during testing is gone too.
-- Left in place on purpose:
--   identity.oauth_resource  real clients link to the API resource.
--   identity.session         testers' own provider sign-ins; they expire on their own
--                            (or sign out at the provider).
--   identity.jwks            the provider's signing keys. Never delete these.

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

SELECT CASE :'env' WHEN 'staging' THEN 'f3_staging' ELSE 'f3_prod' END AS expected_db \gset
SELECT current_database() = :'expected_db' AS right_database \gset
\if :right_database
\else
  \echo 'Connected to the wrong database for this env. Nothing was deleted.'
  \quit
\endif

-- Before: what will go.
SELECT 'oauth_client' AS rows_for_test_clients, count(*) FROM identity.oauth_client WHERE client_id IN ('f3-release-test', 'f3-release-test-web')
UNION ALL SELECT 'oauth_client_resource', count(*) FROM identity.oauth_client_resource WHERE client_id IN ('f3-release-test', 'f3-release-test-web')
UNION ALL SELECT 'oauth_consent', count(*) FROM identity.oauth_consent WHERE client_id IN ('f3-release-test', 'f3-release-test-web')
UNION ALL SELECT 'oauth_access_token', count(*) FROM identity.oauth_access_token WHERE client_id IN ('f3-release-test', 'f3-release-test-web')
UNION ALL SELECT 'oauth_refresh_token', count(*) FROM identity.oauth_refresh_token WHERE client_id IN ('f3-release-test', 'f3-release-test-web');

BEGIN;
DELETE FROM identity.oauth_client WHERE client_id IN ('f3-release-test', 'f3-release-test-web');
COMMIT;

-- After: every count should be 0.
SELECT 'oauth_client' AS rows_left, count(*) FROM identity.oauth_client WHERE client_id IN ('f3-release-test', 'f3-release-test-web')
UNION ALL SELECT 'oauth_client_resource', count(*) FROM identity.oauth_client_resource WHERE client_id IN ('f3-release-test', 'f3-release-test-web')
UNION ALL SELECT 'oauth_consent', count(*) FROM identity.oauth_consent WHERE client_id IN ('f3-release-test', 'f3-release-test-web')
UNION ALL SELECT 'oauth_access_token', count(*) FROM identity.oauth_access_token WHERE client_id IN ('f3-release-test', 'f3-release-test-web')
UNION ALL SELECT 'oauth_refresh_token', count(*) FROM identity.oauth_refresh_token WHERE client_id IN ('f3-release-test', 'f3-release-test-web');
