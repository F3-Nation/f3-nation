SET LOCAL lock_timeout = '3s';--> statement-breakpoint
ALTER TABLE "event_instances" ADD COLUMN "deactivated_by_series_end" boolean DEFAULT false NOT NULL;
