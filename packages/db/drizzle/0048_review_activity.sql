CREATE FUNCTION public.review_activity(
  org_ids integer[], threshold date, launch timestamptz, as_of timestamptz
) RETURNS TABLE (
  qualifying integer, with_edits integer, email_added integer,
  logistics integer, weeks integer[]
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  -- History has no backfill. Before every source has evidence of capture,
  -- an empty window is indistinguishable from an unobserved one.
  WITH coverage AS (
    SELECT CASE WHEN count(DISTINCT tgrelid) = 3 THEN greatest(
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
    )
  FROM coverage LEFT JOIN campaign ON since <= launch AND launch < as_of
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.review_activity(integer[], date, timestamptz, timestamptz) FROM PUBLIC;
--> statement-breakpoint
-- Default privileges can also grant named roles EXECUTE directly.
-- Only an explicit grant after installation may expose these counts.
DO $$
DECLARE
  grantee_name text;
BEGIN
  FOR grantee_name IN
    SELECT r.rolname FROM pg_proc p
    CROSS JOIN LATERAL aclexplode(p.proacl) a JOIN pg_roles r ON r.oid = a.grantee
    WHERE p.oid = 'public.review_activity(integer[],date,timestamptz,timestamptz)'::regprocedure
      AND a.grantee <> p.proowner
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION public.review_activity(integer[],date,timestamptz,timestamptz) FROM %I', grantee_name);
  END LOOP;
END
$$;
