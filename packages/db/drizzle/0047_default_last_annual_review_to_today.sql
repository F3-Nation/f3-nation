SET LOCAL lock_timeout = '3s';--> statement-breakpoint

-- Setting a column default changes only the catalog: no existing row is
-- rewritten or given a date.
ALTER TABLE "events" ALTER COLUMN "last_annual_review" SET DEFAULT (timezone('utc'::text, now()))::date;--> statement-breakpoint
ALTER TABLE "locations" ALTER COLUMN "last_annual_review" SET DEFAULT (timezone('utc'::text, now()))::date;--> statement-breakpoint
ALTER TABLE "orgs" ALTER COLUMN "last_annual_review" SET DEFAULT (timezone('utc'::text, now()))::date;