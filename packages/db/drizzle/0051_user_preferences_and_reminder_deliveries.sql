-- Adding the foreign keys blocks writes to users until this transaction ends. Give up rather than queue behind a long
-- transaction, since every later write to users would queue behind this one.
SET LOCAL lock_timeout = '3s';
--> statement-breakpoint
CREATE TABLE "reminder_deliveries" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"reminder_key" text NOT NULL,
	"subject_id" integer NOT NULL,
	"recipient_user_id" integer NOT NULL,
	"step" smallint NOT NULL,
	"claimed_at" timestamp DEFAULT timezone('utc'::text, now()) NOT NULL,
	"released_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "user_preferences" (
	"user_id" integer NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"updated" timestamp DEFAULT timezone('utc'::text, now()) NOT NULL,
	CONSTRAINT "user_preferences_pkey" PRIMARY KEY("user_id","key")
);
--> statement-breakpoint
ALTER TABLE "reminder_deliveries" ADD CONSTRAINT "reminder_deliveries_recipient_user_id_fkey" FOREIGN KEY ("recipient_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_preferences" ADD CONSTRAINT "user_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "reminder_deliveries_active_key" ON "reminder_deliveries" USING btree ("reminder_key","subject_id","recipient_user_id","step") WHERE released_at IS NULL;--> statement-breakpoint
CREATE INDEX "idx_reminder_deliveries_reminder_key_claimed_at" ON "reminder_deliveries" USING btree ("reminder_key","claimed_at");--> statement-breakpoint
CREATE INDEX "idx_reminder_deliveries_recipient_user_id" ON "reminder_deliveries" USING btree ("recipient_user_id");