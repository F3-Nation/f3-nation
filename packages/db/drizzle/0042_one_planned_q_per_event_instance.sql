SET LOCAL lock_timeout = '3s';--> statement-breakpoint

-- Allows one planned Q per event instance (ADR 0007). Actual (backblast)
-- attendance may still record several Qs.
--
-- The index can't be built while an event instance has more than one planned
-- Q, so those events are resolved first: the Q with the lowest attendance id
-- keeps the Q, and every other planned Q there becomes PAX. Each demoted
-- record keeps exactly one link row, PAX, and the sync_attendance_type
-- trigger derives its column from it; the closing UPDATE sets the column for
-- a record with no Q link row for the trigger to act on.
--
-- Locking attendance first keeps new Qs from arriving between the clean-up
-- and the index build. Reads go on; attendance writes wait until the
-- migration commits.
LOCK TABLE public.attendance IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint

CREATE TEMPORARY TABLE extra_planned_q ON COMMIT DROP AS
SELECT id
FROM (
  SELECT
    id,
    row_number() OVER (PARTITION BY event_instance_id ORDER BY id) AS q_rank
  FROM public.attendance
  WHERE is_planned AND attendance_type = 'q'::public.attendance_type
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

CREATE UNIQUE INDEX "attendance_planned_q_event_instance_id_key" ON "attendance" USING btree ("event_instance_id") WHERE is_planned AND attendance_type = 'q'::attendance_type;
