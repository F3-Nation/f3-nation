-- The foreign keys to users take a brief lock on that busy table.
SET LOCAL lock_timeout = '3s';
--> statement-breakpoint
CREATE TYPE "public"."account_merge_email_status" AS ENUM('awaiting_code', 'verified', 'declined', 'override_hold');--> statement-breakpoint
CREATE TYPE "public"."account_merge_request_status" AS ENUM('open', 'cancelled', 'declined', 'expired', 'completed');--> statement-breakpoint
CREATE TABLE "account_merge_request_emails" (
	"id" serial PRIMARY KEY NOT NULL,
	"request_id" integer NOT NULL,
	"old_user_id" integer,
	"old_email" "citext" NOT NULL,
	"status" "account_merge_email_status" DEFAULT 'awaiting_code' NOT NULL,
	"code_hash" text,
	"code_expires_at" timestamp,
	"wrong_code_count" integer DEFAULT 0 NOT NULL,
	"code_sent_at" timestamp[] DEFAULT '{}'::timestamp[] NOT NULL,
	"verified_at" timestamp,
	"decline_token_hash" text,
	"declined_at" timestamp,
	"decline_cleared_by_user_id" integer,
	"decline_cleared_reason" text,
	"decline_cleared_at" timestamp,
	"override_by_user_id" integer,
	"override_reason" text,
	"override_at" timestamp,
	"override_hold_until" timestamp,
	"slack_result" jsonb,
	"created" timestamp DEFAULT timezone('utc'::text, now()) NOT NULL,
	"updated" timestamp DEFAULT timezone('utc'::text, now()) NOT NULL,
	CONSTRAINT "account_merge_request_emails_request_email_key" UNIQUE("request_id","old_email"),
	CONSTRAINT "account_merge_request_emails_decline_token_hash_key" UNIQUE("decline_token_hash"),
	CONSTRAINT "account_merge_request_emails_wrong_code_count" CHECK ("account_merge_request_emails"."wrong_code_count" >= 0),
	CONSTRAINT "account_merge_request_emails_code_complete" CHECK (("account_merge_request_emails"."code_hash" IS NULL) = ("account_merge_request_emails"."code_expires_at" IS NULL)),
	CONSTRAINT "account_merge_request_emails_override_complete" CHECK (("account_merge_request_emails"."override_at" IS NULL) = ("account_merge_request_emails"."override_reason" IS NULL) AND ("account_merge_request_emails"."override_at" IS NULL) = ("account_merge_request_emails"."override_hold_until" IS NULL) AND ("account_merge_request_emails"."override_reason" IS NULL OR "account_merge_request_emails"."override_reason" ~ '[^[:space:]]')),
	CONSTRAINT "account_merge_request_emails_override_hold" CHECK ("account_merge_request_emails"."status" <> 'override_hold' OR "account_merge_request_emails"."override_hold_until" IS NOT NULL),
	CONSTRAINT "account_merge_request_emails_decline_cleared_complete" CHECK (("account_merge_request_emails"."decline_cleared_at" IS NULL) = ("account_merge_request_emails"."decline_cleared_reason" IS NULL) AND ("account_merge_request_emails"."decline_cleared_reason" IS NULL OR "account_merge_request_emails"."decline_cleared_reason" ~ '[^[:space:]]'))
);
--> statement-breakpoint
CREATE TABLE "account_merge_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"kept_user_id" integer NOT NULL,
	"status" "account_merge_request_status" DEFAULT 'open' NOT NULL,
	"expires_at" timestamp NOT NULL,
	"slack_checked_at" timestamp,
	"created" timestamp DEFAULT timezone('utc'::text, now()) NOT NULL,
	"updated" timestamp DEFAULT timezone('utc'::text, now()) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "retired_emails" (
	"email" "citext" PRIMARY KEY NOT NULL,
	"retired_into_user_id" integer,
	"request_id" integer,
	"retired_at" timestamp DEFAULT timezone('utc'::text, now()) NOT NULL,
	"lifted_by_user_id" integer,
	"lifted_at" timestamp,
	"lift_reason" text,
	CONSTRAINT "retired_emails_lift_complete" CHECK (("retired_emails"."lifted_at" IS NULL) = ("retired_emails"."lift_reason" IS NULL) AND ("retired_emails"."lift_reason" IS NULL OR "retired_emails"."lift_reason" ~ '[^[:space:]]'))
);
--> statement-breakpoint
ALTER TABLE "account_merge_request_emails" ADD CONSTRAINT "account_merge_request_emails_request_id_account_merge_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."account_merge_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_merge_request_emails" ADD CONSTRAINT "account_merge_request_emails_old_user_id_users_id_fk" FOREIGN KEY ("old_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_merge_request_emails" ADD CONSTRAINT "account_merge_request_emails_decline_cleared_by_user_id_users_id_fk" FOREIGN KEY ("decline_cleared_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_merge_request_emails" ADD CONSTRAINT "account_merge_request_emails_override_by_user_id_users_id_fk" FOREIGN KEY ("override_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_merge_requests" ADD CONSTRAINT "account_merge_requests_kept_user_id_users_id_fk" FOREIGN KEY ("kept_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retired_emails" ADD CONSTRAINT "retired_emails_retired_into_user_id_users_id_fk" FOREIGN KEY ("retired_into_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retired_emails" ADD CONSTRAINT "retired_emails_request_id_account_merge_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."account_merge_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retired_emails" ADD CONSTRAINT "retired_emails_lifted_by_user_id_users_id_fk" FOREIGN KEY ("lifted_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_account_merge_request_emails_old_user_id" ON "account_merge_request_emails" USING btree ("old_user_id");--> statement-breakpoint
CREATE INDEX "idx_account_merge_request_emails_old_email" ON "account_merge_request_emails" USING btree ("old_email");--> statement-breakpoint
CREATE UNIQUE INDEX "account_merge_requests_one_open_per_user" ON "account_merge_requests" USING btree ("kept_user_id") WHERE "account_merge_requests"."status" = 'open';--> statement-breakpoint
CREATE TRIGGER set_updated_account_merge_requests
BEFORE UPDATE ON public.account_merge_requests
FOR EACH ROW EXECUTE FUNCTION public.set_updated_column();
--> statement-breakpoint
CREATE TRIGGER set_updated_account_merge_request_emails
BEFORE UPDATE ON public.account_merge_request_emails
FOR EACH ROW EXECUTE FUNCTION public.set_updated_column();
--> statement-breakpoint
-- Code and decline-token hashes are never kept in history.
SELECT audit.enable_tracking('public.account_merge_requests', ARRAY['updated']);
SELECT audit.enable_tracking('public.account_merge_request_emails', ARRAY['updated'], ARRAY['code_hash', 'decline_token_hash']);
SELECT audit.enable_tracking('public.retired_emails');
