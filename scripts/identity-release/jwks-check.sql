-- Read-only: is identity.jwks empty in this database?
-- Run it BEFORE the first identity deploy reaches an environment. The provider
-- creates its first signing key on the first /jwks or /api/health request,
-- encrypted with that environment's BETTER_AUTH_SECRET, so after the first
-- deploy 1 row is the expected answer.
--
-- Through the Cloud SQL Auth Proxy (see docs/CLOUD_SQL_PROXY.md):
--   psql -h 127.0.0.1 -p <proxy port> -U <your login> -d <f3_staging or f3_prod> -X -f scripts/identity-release/jwks-check.sql
--
-- No ON_ERROR_STOP on purpose: if your login can't SELECT identity.jwks, the
-- stats line still answers (pg_stat_* needs no table privilege).
SET default_transaction_read_only = on;

SELECT current_database() AS database, current_user AS login;

-- Works without SELECT on the table. n_tup_ins = 0 means nothing was ever inserted
-- since stats were last reset; n_live_tup is an estimate.
SELECT relname, n_live_tup, n_tup_ins, n_tup_del
FROM pg_stat_all_tables
WHERE schemaname = 'identity' AND relname = 'jwks';

-- The real answer. Expect 0 before the first deploy.
SELECT count(*) AS identity_jwks_rows FROM identity.jwks;
