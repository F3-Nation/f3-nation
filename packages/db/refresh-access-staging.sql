-- Match the loader: prefer this database's journal, otherwise require a sole candidate.
WITH load_schemas AS (
  SELECT oid FROM pg_namespace WHERE nspname IN ('public', 'auth', 'identity', 'slackbot')
), foreign_keys AS (
  -- Dropping a foreign key requires ownership of the referencing table.
  SELECT fk.conrelid, child.relnamespace, fk.confrelid, fk.confkey,
         parent.relnamespace AS parent_schema
  FROM pg_constraint fk
  JOIN pg_class parent ON parent.oid = fk.confrelid
  JOIN pg_class child ON child.oid = fk.conrelid
  JOIN pg_namespace n ON n.oid = child.relnamespace
  WHERE fk.contype = 'f' AND fk.conparentid = 0
    AND (parent.relnamespace IN (SELECT oid FROM load_schemas)
         OR child.relnamespace IN (SELECT oid FROM load_schemas))
    AND NOT starts_with(n.nspname, 'refresh_keep')
), candidates AS (
  SELECT c.oid, c.relname, c.relowner
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'drizzle' AND c.relkind IN ('r', 'p')
    AND starts_with(c.relname, '__drizzle_migrations')
), journal AS (
  SELECT * FROM candidates
  WHERE relname = '__drizzle_migrations_' || current_database()
     OR (SELECT count(*) FROM candidates) = 1
)
-- Table privileges cannot substitute for ownership when disabling triggers.
SELECT quote_ident(datname) AS object_name, 'CREATE ON DATABASE' AS requirement,
       pg_get_userbyid(datdba) AS grantor,
       CASE WHEN has_database_privilege(oid, 'CREATE WITH GRANT OPTION')
         THEN format('GRANT CREATE ON DATABASE %I TO staging_refresh;', datname) END AS repair,
       CASE WHEN has_database_privilege(oid, 'CREATE WITH GRANT OPTION')
         THEN format('REVOKE CREATE ON DATABASE %I FROM staging_refresh;', datname) END AS undo
FROM pg_database
WHERE datname = current_database() AND NOT has_database_privilege(to_regrole('staging_refresh')::oid, oid, 'CREATE')
UNION ALL
SELECT format('%I.%I', n.nspname, c.relname), 'REVIEW OWNERSHIP',
       pg_get_userbyid(c.relowner), NULL, NULL
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE ((n.oid IN (SELECT oid FROM load_schemas) AND c.relkind = 'r' AND NOT c.relispartition)
       OR c.oid IN (SELECT conrelid FROM foreign_keys))
  AND NOT pg_has_role(to_regrole('staging_refresh')::oid, c.relowner, 'USAGE')
UNION ALL
SELECT 'staging_refresh', 'REVIEW LOGIN', NULL, NULL, NULL
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'staging_refresh' AND rolcanlogin
  AND (rolvaliduntil IS NULL OR rolvaliduntil > now()))
UNION ALL
SELECT rolname, 'REVIEW ROLE ATTRIBUTES', NULL, NULL, NULL
FROM pg_roles WHERE rolname = 'staging_refresh'
  AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
UNION ALL
SELECT r.rolname, 'REVIEW MEMBERSHIP', NULL, NULL, NULL
FROM pg_roles r
WHERE pg_has_role(to_regrole('staging_refresh')::oid, r.oid, 'MEMBER')
  AND (r.rolname IN ('postgres', 'cloudsqlsuperuser', 'cloudsqladmin') OR starts_with(r.rolname, 'pg_'))
UNION ALL
SELECT quote_ident(nspname), 'REVIEW SCHEMA USAGE', pg_get_userbyid(nspowner), NULL, NULL
FROM pg_namespace
WHERE (nspname = 'drizzle' OR oid IN (SELECT oid FROM load_schemas)
       OR oid IN (SELECT relnamespace FROM foreign_keys)
       OR oid IN (SELECT parent_schema FROM foreign_keys))
  AND NOT has_schema_privilege(to_regrole('staging_refresh')::oid, oid, 'USAGE')
UNION ALL
-- Recreating a constraint requires REFERENCES on every target column.
-- has_column_privilege also counts a table-wide grant.
SELECT DISTINCT format('%I.%I', n.nspname, c.relname), 'REVIEW REFERENCES',
       pg_get_userbyid(c.relowner), NULL, NULL
FROM foreign_keys fk JOIN pg_class c ON c.oid = fk.confrelid
JOIN pg_namespace n ON n.oid = fk.parent_schema
WHERE EXISTS (
  SELECT FROM unnest(fk.confkey) AS key_col(attnum)
  WHERE NOT has_column_privilege(to_regrole('staging_refresh')::oid, c.oid, key_col.attnum, 'REFERENCES')
)
UNION ALL
SELECT 'drizzle', 'REVIEW JOURNAL SELECTION', NULL, NULL, NULL
WHERE NOT EXISTS (SELECT FROM journal)
UNION ALL
SELECT format('drizzle.%I', relname), 'REVIEW JOURNAL SELECT', pg_get_userbyid(relowner), NULL, NULL
FROM journal WHERE NOT has_table_privilege(to_regrole('staging_refresh')::oid, oid, 'SELECT')
ORDER BY object_name;
