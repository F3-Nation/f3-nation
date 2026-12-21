SET LOCAL lock_timeout = '3s';--> statement-breakpoint
ALTER TABLE "event_instances" ADD COLUMN "series_slot_date" date;
