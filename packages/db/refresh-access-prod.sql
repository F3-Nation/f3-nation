-- A missing privilege is not permission to grant it. Return statements as
-- text only for a session with grant option; RLS needs separate review.
WITH schemas AS (
  SELECT oid, nspname, nspowner
  FROM pg_namespace
  WHERE nspname IN ('public', 'auth', 'identity', 'drizzle', 'slackbot', 'audit', 'public_history')
), gaps AS (
  SELECT quote_ident(nspname) AS object_name, nspowner AS owner_id,
         'USAGE ON SCHEMA' AS requirement,
         has_schema_privilege(oid, 'USAGE WITH GRANT OPTION') AS allowed
  FROM schemas
  WHERE NOT has_schema_privilege('staging_refresh', oid, 'USAGE')
  UNION ALL
  SELECT format('%I.%I', n.nspname, c.relname), c.relowner,
         CASE WHEN c.relrowsecurity THEN 'REVIEW ROW SECURITY'
              WHEN c.relkind = 'S' THEN 'SELECT ON SEQUENCE'
              -- A table REVOKE also removes column grants from that grantor.
              WHEN has_any_column_privilege('staging_refresh', c.oid, 'SELECT') THEN 'REVIEW COLUMN GRANTS'
              ELSE 'SELECT ON TABLE' END,
         NOT c.relrowsecurity AND has_schema_privilege(n.oid, 'USAGE') AND
         CASE WHEN c.relkind = 'S' THEN has_sequence_privilege(c.oid, 'SELECT WITH GRANT OPTION')
              ELSE has_table_privilege(c.oid, 'SELECT WITH GRANT OPTION')
                   AND NOT has_any_column_privilege('staging_refresh', c.oid, 'SELECT') END
  FROM pg_class c JOIN schemas n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p', 'm', 'S') AND
        (c.relrowsecurity OR NOT CASE WHEN c.relkind = 'S'
          THEN has_sequence_privilege('staging_refresh', c.oid, 'SELECT')
          ELSE has_table_privilege('staging_refresh', c.oid, 'SELECT') END)
)
SELECT object_name, requirement, pg_get_userbyid(owner_id) AS grantor,
       CASE WHEN allowed THEN format('GRANT %s %s TO staging_refresh;', requirement, object_name) END AS repair,
       CASE WHEN allowed THEN format('REVOKE %s %s FROM staging_refresh;', requirement, object_name) END AS undo
FROM gaps
UNION ALL
SELECT 'staging_refresh', 'REVIEW LOGIN', NULL, NULL, NULL
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'staging_refresh' AND rolcanlogin)
ORDER BY object_name;
