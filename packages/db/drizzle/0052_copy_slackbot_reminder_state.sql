-- The Slack bot kept these values in users.meta. It reads them through the API, which reads only the tables below, so
-- without this copy it would nudge people who opted out and repeat reminders already sent. The keys stay in users.meta.
-- Safe to run again: it keeps every choice and reminder already saved, and adds only what is missing.
--
-- Each inserted row locks the user it refers to. Give up rather than wait behind a long transaction.
SET LOCAL lock_timeout = '3s';
--> statement-breakpoint
INSERT INTO "public"."user_preferences" ("user_id", "key", "value")
SELECT "id", 'home_region_nudge', 'false'::jsonb
FROM "public"."users"
WHERE "meta" -> 'home_region_nudge_opt_out' = 'true'::jsonb
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- fng_reminders_sent, on the FNG, holds how many reminders each contact got: {"<contact's user id>": 1 to 3}. Members
-- can write any JSON to their own meta, so keys and counts are matched as text: a cast could fail on a bad value.
INSERT INTO "public"."reminder_deliveries" ("reminder_key", "subject_id", "recipient_user_id", "step")
SELECT 'fng_followup', fng."id", contact."id", sent."step"
FROM "public"."users" AS fng
CROSS JOIN LATERAL jsonb_each(
	CASE WHEN jsonb_typeof(fng."meta" -> 'fng_reminders_sent') = 'object'
		THEN fng."meta" -> 'fng_reminders_sent' ELSE '{}'::jsonb END
) AS saved("contact_id", "count")
JOIN "public"."users" AS contact ON contact."id"::text = saved."contact_id"
JOIN (VALUES (1::smallint), (2::smallint), (3::smallint)) AS sent("step") ON sent."step"::text = saved."count"::text
ON CONFLICT DO NOTHING;
