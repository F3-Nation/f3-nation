SET LOCAL lock_timeout = '3s';--> statement-breakpoint

CREATE INDEX "idx_event_instances_public_series_date" ON "event_instances" USING btree ("series_id","start_date","start_time","id") WHERE is_active AND NOT is_private;
