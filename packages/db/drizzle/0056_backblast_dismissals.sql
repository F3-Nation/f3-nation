-- Adding the foreign key blocks writes to event_instances until this transaction ends. Give up rather than queue behind
-- a long transaction, since every later write to event_instances would queue behind this one.
SET LOCAL lock_timeout = '3s';
--> statement-breakpoint
CREATE TABLE "backblast_dismissals" (
	"event_instance_id" integer NOT NULL,
	"kind" text NOT NULL,
	"created" timestamp DEFAULT timezone('utc'::text, now()) NOT NULL,
	CONSTRAINT "backblast_dismissals_pkey" PRIMARY KEY("event_instance_id","kind"),
	CONSTRAINT "backblast_dismissals_kind_check" CHECK ("backblast_dismissals"."kind" IN ('already_posted', 'removed_from_list'))
);
--> statement-breakpoint
-- Copies the dismissals kept in event_instances.meta, where only a JSON true counts. When each one was made isn't known,
-- so "created" is the time of the copy. Runs before the foreign key is added, so event_instances is read before it is
-- locked.
INSERT INTO "public"."backblast_dismissals" ("event_instance_id", "kind")
SELECT event.id, saved.kind
FROM "public"."event_instances" AS event
JOIN (VALUES
	('backblast_reminder_dismissed', 'already_posted'),
	('backblast_admin_dismissed', 'removed_from_list')
) AS saved(meta_key, kind) ON event.meta -> saved.meta_key = 'true'::jsonb
ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE "backblast_dismissals" ADD CONSTRAINT "backblast_dismissals_event_instance_id_fkey" FOREIGN KEY ("event_instance_id") REFERENCES "public"."event_instances"("id") ON DELETE cascade ON UPDATE no action;