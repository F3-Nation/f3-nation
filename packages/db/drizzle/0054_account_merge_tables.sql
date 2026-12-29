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
	CONSTRAINT "account_merge_request_emails_old_email_trimmed" CHECK ("account_merge_request_emails"."old_email"::text = btrim("account_merge_request_emails"."old_email"::text)),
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
	CONSTRAINT "retired_emails_email_trimmed" CHECK ("retired_emails"."email"::text = btrim("retired_emails"."email"::text)),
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
CREATE INDEX "idx_account_merge_requests_kept_user_id" ON "account_merge_requests" USING btree ("kept_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "account_merge_requests_one_open_per_user" ON "account_merge_requests" USING btree ("kept_user_id") WHERE "account_merge_requests"."status" = 'open';--> statement-breakpoint
CREATE INDEX "idx_retired_emails_retired_into_user_id" ON "retired_emails" USING btree ("retired_into_user_id");
--> statement-breakpoint
CREATE TRIGGER set_updated_account_merge_requests
BEFORE UPDATE ON public.account_merge_requests
FOR EACH ROW EXECUTE FUNCTION public.set_updated_column();
--> statement-breakpoint
CREATE TRIGGER set_updated_account_merge_request_emails
BEFORE UPDATE ON public.account_merge_request_emails
FOR EACH ROW EXECUTE FUNCTION public.set_updated_column();
--> statement-breakpoint
-- An override, a cleared decline and a lifted email are stored with the admin
-- who made them. A CHECK can't require that: deleting the admin's account sets
-- the ID to NULL. These triggers look only at a write that records or edits an action.
CREATE FUNCTION public.refuse_action_without_admin() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RAISE EXCEPTION '%: an admin action needs the acting admin', TG_TABLE_NAME
    USING ERRCODE = 'check_violation', TABLE = TG_TABLE_NAME, CONSTRAINT = TG_NAME;
END
$$;
--> statement-breakpoint
CREATE TRIGGER account_merge_emails_override_admin_insert
AFTER INSERT ON public.account_merge_request_emails
FOR EACH ROW WHEN (NEW.override_at IS NOT NULL AND NEW.override_by_user_id IS NULL)
EXECUTE FUNCTION public.refuse_action_without_admin();
--> statement-breakpoint
CREATE TRIGGER account_merge_emails_override_admin_update
AFTER UPDATE ON public.account_merge_request_emails
FOR EACH ROW WHEN (NEW.override_at IS NOT NULL AND NEW.override_by_user_id IS NULL
  AND (NEW.override_at, NEW.override_reason, NEW.override_hold_until)
    IS DISTINCT FROM (OLD.override_at, OLD.override_reason, OLD.override_hold_until))
EXECUTE FUNCTION public.refuse_action_without_admin();
--> statement-breakpoint
CREATE TRIGGER account_merge_emails_decline_cleared_admin_insert
AFTER INSERT ON public.account_merge_request_emails
FOR EACH ROW WHEN (NEW.decline_cleared_at IS NOT NULL AND NEW.decline_cleared_by_user_id IS NULL)
EXECUTE FUNCTION public.refuse_action_without_admin();
--> statement-breakpoint
CREATE TRIGGER account_merge_emails_decline_cleared_admin_update
AFTER UPDATE ON public.account_merge_request_emails
FOR EACH ROW WHEN (NEW.decline_cleared_at IS NOT NULL AND NEW.decline_cleared_by_user_id IS NULL
  AND (NEW.decline_cleared_at, NEW.decline_cleared_reason)
    IS DISTINCT FROM (OLD.decline_cleared_at, OLD.decline_cleared_reason))
EXECUTE FUNCTION public.refuse_action_without_admin();
--> statement-breakpoint
CREATE TRIGGER retired_emails_lift_admin_insert
AFTER INSERT ON public.retired_emails
FOR EACH ROW WHEN (NEW.lifted_at IS NOT NULL AND NEW.lifted_by_user_id IS NULL)
EXECUTE FUNCTION public.refuse_action_without_admin();
--> statement-breakpoint
CREATE TRIGGER retired_emails_lift_admin_update
AFTER UPDATE ON public.retired_emails
FOR EACH ROW WHEN (NEW.lifted_at IS NOT NULL AND NEW.lifted_by_user_id IS NULL
  AND (NEW.lifted_at, NEW.lift_reason) IS DISTINCT FROM (OLD.lifted_at, OLD.lift_reason))
EXECUTE FUNCTION public.refuse_action_without_admin();
--> statement-breakpoint
-- History tracking requires a table to have the same owner as public_history,
-- which can differ from the login that runs the migration.
DO $$
DECLARE
  owner_name text := (SELECT pg_get_userbyid(relowner) FROM pg_class
    WHERE oid = 'public.users'::regclass);
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['account_merge_requests', 'account_merge_request_emails', 'retired_emails'] LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO %I', tbl, owner_name);
  END LOOP;
  EXECUTE format('ALTER FUNCTION public.refuse_action_without_admin() OWNER TO %I', owner_name);
END $$;
--> statement-breakpoint
-- Code and decline-token hashes are never kept in history.
SELECT audit.enable_tracking('public.account_merge_requests', ARRAY['updated']);
SELECT audit.enable_tracking('public.account_merge_request_emails', ARRAY['updated'], ARRAY['code_hash', 'decline_token_hash']);
SELECT audit.enable_tracking('public.retired_emails');
