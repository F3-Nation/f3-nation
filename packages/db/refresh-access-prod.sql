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
  WHERE NOT has_schema_privilege(to_regrole('staging_refresh')::oid, oid, 'USAGE')
  UNION ALL
  SELECT format('%I.%I', n.nspname, c.relname), c.relowner,
         CASE WHEN c.relrowsecurity THEN 'REVIEW ROW SECURITY'
              WHEN c.relkind = 'S' THEN 'SELECT ON SEQUENCE'
              -- A table REVOKE also removes column grants from that grantor.
              WHEN has_any_column_privilege(to_regrole('staging_refresh')::oid, c.oid, 'SELECT') THEN 'REVIEW COLUMN GRANTS'
              ELSE 'SELECT ON TABLE' END,
         NOT c.relrowsecurity AND has_schema_privilege(n.oid, 'USAGE') AND
         CASE WHEN c.relkind = 'S' THEN has_sequence_privilege(c.oid, 'SELECT WITH GRANT OPTION')
              ELSE has_table_privilege(c.oid, 'SELECT WITH GRANT OPTION')
                   AND NOT has_any_column_privilege(to_regrole('staging_refresh')::oid, c.oid, 'SELECT') END
  FROM pg_class c JOIN schemas n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p', 'm', 'S') AND
        (c.relrowsecurity OR NOT CASE WHEN c.relkind = 'S'
          THEN has_sequence_privilege(to_regrole('staging_refresh')::oid, c.oid, 'SELECT')
          ELSE has_table_privilege(to_regrole('staging_refresh')::oid, c.oid, 'SELECT') END)
)
SELECT object_name, requirement, pg_get_userbyid(owner_id) AS grantor,
       CASE WHEN allowed THEN format('GRANT %s %s TO staging_refresh;', requirement, object_name) END AS repair,
       CASE WHEN allowed THEN format('REVOKE %s %s FROM staging_refresh;', requirement, object_name) END AS undo
FROM gaps
UNION ALL
SELECT 'staging_refresh', 'REVIEW LOGIN', NULL, NULL, NULL
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'staging_refresh' AND rolcanlogin
  AND (rolvaliduntil IS NULL OR rolvaliduntil > now()))
UNION ALL
SELECT rolname, 'REVIEW ROLE ATTRIBUTES', NULL, NULL, NULL
FROM pg_roles WHERE rolname = 'staging_refresh'
  AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
UNION ALL
SELECT roleid::regrole::text, 'REVIEW MEMBERSHIP', NULL, NULL, NULL
FROM pg_auth_members WHERE member = to_regrole('staging_refresh')
UNION ALL
SELECT datname, 'REVIEW WRITE ACCESS', NULL, NULL, NULL
FROM pg_database WHERE datname = current_database()
  AND has_database_privilege(to_regrole('staging_refresh')::oid, oid, 'CREATE')
UNION ALL
SELECT quote_ident(nspname), 'REVIEW WRITE ACCESS', NULL, NULL, NULL
FROM schemas WHERE has_schema_privilege(to_regrole('staging_refresh')::oid, oid, 'CREATE')
UNION ALL
SELECT format('%I.%I', n.nspname, c.relname), 'REVIEW WRITE ACCESS', NULL, NULL, NULL
FROM pg_class c JOIN schemas n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND
  CASE WHEN c.relkind = 'S' THEN has_sequence_privilege(to_regrole('staging_refresh')::oid, c.oid, 'UPDATE, USAGE')
       ELSE has_table_privilege(to_regrole('staging_refresh')::oid, c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE')
         OR has_any_column_privilege(to_regrole('staging_refresh')::oid, c.oid, 'INSERT, UPDATE') END
UNION ALL
SELECT required.name, 'REVIEW REQUIRED SCHEMA', NULL, NULL, NULL
FROM (VALUES ('public'), ('auth'), ('drizzle')) AS required(name)
WHERE NOT EXISTS (SELECT FROM schemas WHERE nspname = required.name)
ORDER BY object_name;
