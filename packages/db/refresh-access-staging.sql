-- Table privileges cannot substitute for ownership when disabling triggers.
SELECT quote_ident(datname) AS object_name, 'CREATE ON DATABASE' AS requirement,
       pg_get_userbyid(datdba) AS grantor,
       CASE WHEN has_database_privilege(oid, 'CREATE WITH GRANT OPTION')
         THEN format('GRANT CREATE ON DATABASE %I TO staging_refresh;', datname) END AS repair,
       CASE WHEN has_database_privilege(oid, 'CREATE WITH GRANT OPTION')
         THEN format('REVOKE CREATE ON DATABASE %I FROM staging_refresh;', datname) END AS undo
FROM pg_database
WHERE datname = current_database() AND NOT has_database_privilege('staging_refresh', oid, 'CREATE')
UNION ALL
SELECT format('%I.%I', n.nspname, c.relname), 'REVIEW OWNERSHIP',
       pg_get_userbyid(c.relowner), NULL, NULL
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname IN ('public', 'auth', 'identity', 'slackbot')
  AND c.relkind = 'r' AND NOT c.relispartition
  AND NOT pg_has_role('staging_refresh', c.relowner, 'USAGE')
UNION ALL
SELECT 'staging_refresh', 'REVIEW LOGIN', NULL, NULL, NULL
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'staging_refresh' AND rolcanlogin)
ORDER BY object_name;
