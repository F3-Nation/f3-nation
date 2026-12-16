SET LOCAL lock_timeout = '3s';--> statement-breakpoint

-- attendance.attendance_type is the only store of an attendance record's type
-- (ADR 0007). This drops the lookup and link tables it replaced and the
-- routines that derived the column from link rows. The audit history of both
-- tables stays in public_history.
--
-- No CASCADE: a view outside the migrations that still reads either table
-- makes this migration fail instead of being dropped with it. Postgres does
-- not track tables named in a function body, so a function that reads them
-- is not caught here and fails only when called.

SELECT audit.disable_tracking('public.attendance_x_attendance_types');--> statement-breakpoint
SELECT audit.disable_tracking('public.attendance_types');--> statement-breakpoint

DROP TRIGGER sync_attendance_type ON public.attendance_x_attendance_types;--> statement-breakpoint
DROP FUNCTION public.sync_attendance_type();--> statement-breakpoint
DROP PROCEDURE public.backfill_attendance_type(integer);--> statement-breakpoint
DROP FUNCTION public.attendance_type_from_links(integer);--> statement-breakpoint

DROP TABLE public.attendance_x_attendance_types;--> statement-breakpoint
DROP TABLE public.attendance_types;
