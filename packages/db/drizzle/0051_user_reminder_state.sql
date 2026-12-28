-- Adding the foreign key blocks writes to users until this transaction ends. Give up rather than queue behind a long
-- transaction, since every later write to users would queue behind this one.
SET LOCAL lock_timeout = '3s';
--> statement-breakpoint
CREATE TABLE "user_reminder_state" (
	"user_id" integer PRIMARY KEY NOT NULL,
	"home_region_nudge_opt_out" boolean DEFAULT false NOT NULL,
	"fng_reminders_sent" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created" timestamp DEFAULT timezone('utc'::text, now()) NOT NULL,
	"updated" timestamp DEFAULT timezone('utc'::text, now()) NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_reminder_state" ADD CONSTRAINT "user_reminder_state_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
