SET LOCAL lock_timeout = '3s';--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "last_annual_review" date;--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "last_annual_review" date;
