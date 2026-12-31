-- Adding the foreign keys blocks writes to event_instances, orgs and slack_spaces until this transaction ends. Give up
-- rather than queue behind a long transaction, since every later write to those tables would queue behind this one.
SET LOCAL lock_timeout = '3s';
--> statement-breakpoint
CREATE TABLE "slackbot"."backblast_cross_posts" (
	"event_instance_id" integer NOT NULL,
	"slack_space_id" integer NOT NULL,
	"channel_id" text NOT NULL,
	"slack_ts" varchar(32) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "backblast_cross_posts_pkey" PRIMARY KEY("event_instance_id","slack_space_id")
);
--> statement-breakpoint
CREATE TABLE "slackbot"."q_lineup_posts" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer NOT NULL,
	"slack_space_id" integer NOT NULL,
	"channel_id" text NOT NULL,
	"slack_ts" varchar(32) NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"send_method" varchar(16) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "q_lineup_posts_message_key" UNIQUE("slack_space_id","channel_id","slack_ts"),
	CONSTRAINT "q_lineup_posts_send_method_check" CHECK ("slackbot"."q_lineup_posts"."send_method" IN ('yes_per_ao', 'yes_for_all')),
	CONSTRAINT "q_lineup_posts_date_range_check" CHECK ("slackbot"."q_lineup_posts"."start_date" <= "slackbot"."q_lineup_posts"."end_date")
);
--> statement-breakpoint
-- Copies where each backblast was cross-posted from event_instances.meta. Entries that don't name a known workspace, a
-- channel and a message are skipped. When an event lists a workspace twice, the last entry wins, as the bot read it.
-- Runs before the foreign keys are added, so reading all of event_instances happens before their locks are taken.
INSERT INTO "slackbot"."backblast_cross_posts" ("event_instance_id", "slack_space_id", "channel_id", "slack_ts")
SELECT DISTINCT ON (event.id, space.id) event.id, space.id, post.entry ->> 'channel', post.entry ->> 'ts'
FROM "public"."event_instances" AS event
CROSS JOIN LATERAL jsonb_array_elements(
	CASE WHEN jsonb_typeof(event.meta -> 'downrange_posts') = 'array'
		THEN event.meta -> 'downrange_posts' ELSE '[]'::jsonb END
) WITH ORDINALITY AS post(entry, position)
JOIN "public"."slack_spaces" AS space ON space.team_id = post.entry ->> 'team_id'
WHERE jsonb_typeof(post.entry -> 'channel') = 'string'
	AND post.entry ->> 'channel' <> ''
	AND jsonb_typeof(post.entry -> 'ts') = 'string'
	AND post.entry ->> 'ts' ~ '^[0-9]+[.][0-9]+$'
	AND length(post.entry ->> 'ts') <= 32
ORDER BY event.id, space.id, post.position DESC
ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE "slackbot"."backblast_cross_posts" ADD CONSTRAINT "backblast_cross_posts_event_instance_id_fkey" FOREIGN KEY ("event_instance_id") REFERENCES "public"."event_instances"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slackbot"."backblast_cross_posts" ADD CONSTRAINT "backblast_cross_posts_slack_space_id_fkey" FOREIGN KEY ("slack_space_id") REFERENCES "public"."slack_spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slackbot"."q_lineup_posts" ADD CONSTRAINT "q_lineup_posts_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slackbot"."q_lineup_posts" ADD CONSTRAINT "q_lineup_posts_slack_space_id_fkey" FOREIGN KEY ("slack_space_id") REFERENCES "public"."slack_spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_backblast_cross_posts_slack_space_id" ON "slackbot"."backblast_cross_posts" USING btree ("slack_space_id");--> statement-breakpoint
CREATE INDEX "idx_q_lineup_posts_org_id_end_date" ON "slackbot"."q_lineup_posts" USING btree ("org_id","end_date");
