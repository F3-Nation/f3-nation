SET LOCAL lock_timeout = '3s';
--> statement-breakpoint
-- A staging reload truncates orgs with the other source tables but keeps
-- audit rows. A reused numeric id does not identify the same record.
CREATE TABLE audit.review_activity_boundary (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  since timestamptz NOT NULL
);
--> statement-breakpoint
CREATE FUNCTION audit.mark_review_activity_boundary() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO audit.review_activity_boundary (since) VALUES (clock_timestamp())
  ON CONFLICT (singleton) DO UPDATE SET since = EXCLUDED.since;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER review_activity_reload AFTER TRUNCATE ON public.orgs
FOR EACH STATEMENT EXECUTE FUNCTION audit.mark_review_activity_boundary();
--> statement-breakpoint
CREATE FUNCTION public.review_activity(
  org_ids integer[], threshold date, launch timestamptz, as_of timestamptz
) RETURNS TABLE (
  qualifying integer, with_edits integer, email_added integer,
  logistics integer, weeks integer[], capture_missing boolean
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  -- History has no backfill. Before every source has evidence of capture,
  -- an empty window is indistinguishable from an unobserved one.
  WITH coverage AS (
    SELECT CASE WHEN count(DISTINCT tgrelid) = 3 THEN greatest(
      (SELECT since FROM audit.review_activity_boundary),
      coalesce((SELECT min(changed_at) FROM public_history.orgs), 'infinity'),
      coalesce((SELECT min(changed_at) FROM public_history.locations), 'infinity'),
      coalesce((SELECT min(changed_at) FROM public_history.events), 'infinity')
    ) END AS since
    FROM pg_trigger
    WHERE tgrelid IN ('public.orgs'::regclass, 'public.locations'::regclass, 'public.events'::regclass)
      AND tgfoid = 'audit.log_change()'::regprocedure AND tgenabled IN ('O', 'A')
  ), history AS (
    SELECT 'org' AS kind, h.row_id, h.changed_at, h.old_row, h.new_row
    FROM public_history.orgs h JOIN public.orgs o ON o.id::text = h.row_id
    WHERE o.id = ANY(org_ids) AND o.is_active AND h.op = 'U'
    UNION ALL
    SELECT 'location', h.row_id, h.changed_at, h.old_row, h.new_row
    FROM public_history.locations h JOIN public.locations l ON l.id::text = h.row_id
    WHERE l.org_id = ANY(org_ids) AND l.is_active AND h.op = 'U'
    UNION ALL
    SELECT 'event', h.row_id, h.changed_at, h.old_row, h.new_row
    FROM public_history.events h JOIN public.events e ON e.id::text = h.row_id
    WHERE e.org_id = ANY(org_ids) AND e.is_active AND h.op = 'U'
  ), edits AS (
    -- Compare each pair before deduplication: separate updates can share
    -- a transaction timestamp without belonging to the same review save.
    SELECT kind, row_id, date_bin(interval '168 hours', changed_at, as_of) AS week_start,
      changed_at >= launch AND old_row->>'is_active' = 'true'
        AND coalesce((old_row->>'last_annual_review')::date < threshold, true)
        AND (new_row->>'last_annual_review')::date >= threshold AS crossed,
      changes.*
    FROM history
    CROSS JOIN LATERAL (
      SELECT count(*) > 0 AS edited,
        bool_or(key = 'email' AND coalesce(old_row->>key, '') !~ '[^[:space:]]') AS added,
        bool_or(key IN ('latitude', 'longitude', 'address_street', 'start_time', 'location_id', 'day_of_week')) AS moved
      FROM jsonb_each_text(new_row)
      WHERE key NOT IN ('updated', 'last_annual_review', 'meta', 'ao_count', 'is_active')
        AND old_row->>key IS DISTINCT FROM value
        AND btrim(regexp_replace(coalesce(old_row->>key, ''), '[[:space:]]+', ' ', 'g'))
         <> btrim(regexp_replace(coalesce(value, ''), '[[:space:]]+', ' ', 'g'))
    ) AS changes
    WHERE changed_at >= least(launch, as_of - 7 * interval '168 hours') AND changed_at < as_of
  ), campaign AS (
    SELECT count(DISTINCT (kind, row_id))::integer AS reviewed,
      count(DISTINCT (kind, row_id)) FILTER (WHERE edited)::integer AS edited,
      count(DISTINCT (kind, row_id)) FILTER (WHERE added)::integer AS added,
      count(DISTINCT (kind, row_id)) FILTER (WHERE moved)::integer AS moved
    FROM edits WHERE crossed
  ), weekly AS (
    SELECT week_start, count(DISTINCT (kind, row_id))::integer AS records
    FROM edits WHERE edited GROUP BY week_start
  )
  SELECT reviewed, edited, added, moved,
    ARRAY(
      SELECT CASE WHEN since <= period THEN coalesce(records, 0) END
      FROM generate_series(as_of - 7 * interval '168 hours', as_of - interval '168 hours', interval '168 hours') AS period
      LEFT JOIN weekly ON week_start = period ORDER BY period
    ), since IS NULL
  FROM coverage LEFT JOIN campaign ON since <= launch AND launch < as_of
$$;
--> statement-breakpoint
DO $$
DECLARE
  owner_name text := (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'public.orgs'::regclass);
  grant_row record;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_class
    WHERE oid IN ('public.locations'::regclass, 'public.events'::regclass)
      AND pg_get_userbyid(relowner) <> owner_name
  ) THEN
    RAISE EXCEPTION 'public.orgs, public.locations and public.events must share one owner';
  END IF;
  IF NOT has_schema_privilege(owner_name, 'audit', 'USAGE') THEN
    RAISE EXCEPTION 'The public.orgs owner needs USAGE on schema audit to record review reloads';
  END IF;
  EXECUTE format('ALTER TABLE audit.review_activity_boundary OWNER TO %I', owner_name);
  EXECUTE format('ALTER FUNCTION audit.mark_review_activity_boundary() OWNER TO %I', owner_name);
  EXECUTE format('ALTER FUNCTION public.review_activity(integer[],date,timestamptz,timestamptz) OWNER TO %I', owner_name);

  REVOKE ALL ON TABLE audit.review_activity_boundary FROM PUBLIC;
  REVOKE EXECUTE ON FUNCTION audit.mark_review_activity_boundary() FROM PUBLIC;
  REVOKE EXECUTE ON FUNCTION public.review_activity(integer[],date,timestamptz,timestamptz) FROM PUBLIC;

  -- Default privileges can also grant named roles direct access.
  FOR grant_row IN
    SELECT p.oid::regprocedure AS signature, r.rolname FROM pg_proc p
    CROSS JOIN LATERAL aclexplode(p.proacl) a JOIN pg_roles r ON r.oid = a.grantee
    WHERE p.oid IN ('public.review_activity(integer[],date,timestamptz,timestamptz)'::regprocedure,
                    'audit.mark_review_activity_boundary()'::regprocedure)
      AND a.grantee <> p.proowner
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM %I', grant_row.signature, grant_row.rolname);
  END LOOP;
  FOR grant_row IN
    SELECT r.rolname, bool_or(a.privilege_type = 'SELECT') AS can_read
    FROM pg_class c
    CROSS JOIN LATERAL aclexplode(c.relacl) a JOIN pg_roles r ON r.oid = a.grantee
    WHERE c.oid = 'audit.review_activity_boundary'::regclass AND a.grantee <> c.relowner
    GROUP BY r.rolname
  LOOP
    EXECUTE format('REVOKE ALL ON TABLE audit.review_activity_boundary FROM %I', grant_row.rolname);
    -- The staging dump locks every audit table, including the cutoff.
    IF grant_row.rolname = 'staging_refresh' AND grant_row.can_read THEN
      GRANT SELECT ON TABLE audit.review_activity_boundary TO staging_refresh;
    END IF;
  END LOOP;
END
$$;
