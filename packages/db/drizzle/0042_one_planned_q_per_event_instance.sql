SET LOCAL lock_timeout = '3s';--> statement-breakpoint

-- Allows one planned Q per event instance (ADR 0007). Actual (backblast)
-- attendance may still record several Qs.
--
-- The index can't be built while an event instance has more than one planned
-- Q, so those events are resolved first: the Q with the lowest attendance id
-- keeps the Q, and every other planned Q there becomes PAX. A record counts
-- as a Q when its attendance_type column or one of its link rows says so, so
-- a database where backfill_attendance_type() has not run yet is resolved
-- too, and the backfill can't later make two planned Qs on one event.
--
-- Each demoted record is left with exactly one link row, PAX. Changing its
-- link rows makes the sync_attendance_type trigger set its column; the
-- UPDATE after the deletes sets the column of a record whose link rows didn't
-- change (it already had only a PAX link row), which the trigger never saw.
--
-- The Q each event keeps then has its column set to q when only its link
-- rows said so. The index and the API's and Slack bot's Q checks read the
-- column, so without this they would miss that Q and let someone else take it.
--
-- Locking attendance and its link rows first keeps planned Qs from changing
-- between the clean-up and the index build. A link-row write would otherwise
-- go ahead and wait only at its trigger's attendance update, after the
-- clean-up had already read the links. Reads go on; writes to either table
-- wait until the migration commits.
LOCK TABLE public.attendance, public.attendance_x_attendance_types IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint

CREATE TEMPORARY TABLE extra_planned_q ON COMMIT DROP AS
SELECT id
FROM (
  SELECT
    a.id,
    row_number() OVER (PARTITION BY a.event_instance_id ORDER BY a.id) AS q_rank
  FROM public.attendance a
  WHERE a.is_planned
    AND (
      a.attendance_type = 'q'::public.attendance_type
      OR EXISTS (
        SELECT 1
        FROM public.attendance_x_attendance_types x
        JOIN public.attendance_types t ON t.id = x.attendance_type_id
        WHERE x.attendance_id = a.id AND t.type = 'Q'
      )
    )
) ranked
WHERE q_rank > 1;--> statement-breakpoint

INSERT INTO public.attendance_x_attendance_types (attendance_id, attendance_type_id)
SELECT e.id, t.id
FROM extra_planned_q e
JOIN public.attendance_types t ON t.type = 'PAX'
ON CONFLICT DO NOTHING;--> statement-breakpoint

DELETE FROM public.attendance_x_attendance_types x
USING extra_planned_q e
WHERE x.attendance_id = e.id
  AND x.attendance_type_id NOT IN (
    SELECT id FROM public.attendance_types WHERE type = 'PAX'
  );--> statement-breakpoint

UPDATE public.attendance a
SET attendance_type = 'pax'::public.attendance_type
FROM extra_planned_q e
WHERE a.id = e.id
  AND a.attendance_type <> 'pax'::public.attendance_type;--> statement-breakpoint

UPDATE public.attendance a
SET attendance_type = 'q'::public.attendance_type
WHERE a.is_planned
  AND a.attendance_type <> 'q'::public.attendance_type
  AND EXISTS (
    SELECT 1
    FROM public.attendance_x_attendance_types x
    JOIN public.attendance_types t ON t.id = x.attendance_type_id
    WHERE x.attendance_id = a.id AND t.type = 'Q'
  );--> statement-breakpoint

CREATE UNIQUE INDEX "attendance_planned_q_event_instance_id_key" ON "attendance" USING btree ("event_instance_id") WHERE is_planned AND attendance_type = 'q'::attendance_type;
