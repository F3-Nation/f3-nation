-- The role an API key holds to call the API on behalf of an F3 user (ADR 0006).
-- ADD VALUE keeps the enum's OID, so existing rows and plans are untouched.
-- Nothing in this batch uses the value: Postgres refuses a new enum value in
-- the transaction that adds it, so its public.roles row is created when the
-- role is first granted.
ALTER TYPE "public"."user_role" ADD VALUE IF NOT EXISTS 'act_for_users';
