-- Adding the foreign key blocks writes to users until this transaction ends. Give up rather than queue behind a long
-- transaction, since every later write to users would queue behind this one.
SET LOCAL lock_timeout = '3s';
--> statement-breakpoint
CREATE TABLE "slackbot"."user_reminder_state" (
	"user_id" integer PRIMARY KEY NOT NULL,
	"home_region_nudge_opt_out" boolean DEFAULT false NOT NULL,
	"fng_reminders_sent" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "slackbot"."user_reminder_state" ADD CONSTRAINT "user_reminder_state_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- The bot reads this state only from here, so without the copy it would nudge people who opted out and repeat FNG
-- reminders already sent. The keys stay in users.meta. Members can write any JSON to their own meta, so only counts
-- keyed by a user id are copied: other values would break the reminder job or carry personal text into this table.
INSERT INTO "slackbot"."user_reminder_state" ("user_id", "home_region_nudge_opt_out", "fng_reminders_sent")
SELECT id, opted_out, sent
FROM (
	SELECT
		id,
		coalesce(meta -> 'home_region_nudge_opt_out' = 'true'::jsonb, false) AS opted_out,
		(
			SELECT coalesce(jsonb_object_agg(key, value), '{}'::jsonb)
			FROM jsonb_each(CASE WHEN jsonb_typeof(meta -> 'fng_reminders_sent') = 'object'
				THEN meta -> 'fng_reminders_sent' ELSE '{}'::jsonb END)
			WHERE key ~ '^[0-9]+$' AND value::text ~ '^[0-9]{1,9}$'
		) AS sent
	FROM "public"."users"
) AS legacy
WHERE opted_out OR sent <> '{}'::jsonb;
