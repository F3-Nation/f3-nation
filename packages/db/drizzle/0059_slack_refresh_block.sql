SET LOCAL lock_timeout = '3s';--> statement-breakpoint
ALTER TABLE "slack_spaces" ADD COLUMN "bot_refresh_blocked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "slack_spaces" ADD COLUMN "bot_refresh_error" varchar;