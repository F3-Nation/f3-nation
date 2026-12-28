-- The better_auth_* tables back only the AUTH_USE_BETTER_AUTH code path, which
-- f3-auth3 runs and no app signs in through. f3-auth3 can't work without them.
-- The OpenID Connect provider uses the identity schema instead. The email sync
-- trigger only writes to better_auth_user.
DROP TRIGGER IF EXISTS users_email_sync_better_auth ON public.users;--> statement-breakpoint
DROP FUNCTION IF EXISTS auth.sync_better_auth_user_email();--> statement-breakpoint
DROP TABLE "auth"."better_auth_account" CASCADE;--> statement-breakpoint
DROP TABLE "auth"."better_auth_jwks" CASCADE;--> statement-breakpoint
DROP TABLE "auth"."better_auth_oauth_access_token" CASCADE;--> statement-breakpoint
DROP TABLE "auth"."better_auth_oauth_client" CASCADE;--> statement-breakpoint
DROP TABLE "auth"."better_auth_oauth_client_assertion" CASCADE;--> statement-breakpoint
DROP TABLE "auth"."better_auth_oauth_client_resource" CASCADE;--> statement-breakpoint
DROP TABLE "auth"."better_auth_oauth_consent" CASCADE;--> statement-breakpoint
DROP TABLE "auth"."better_auth_oauth_refresh_token" CASCADE;--> statement-breakpoint
DROP TABLE "auth"."better_auth_oauth_resource" CASCADE;--> statement-breakpoint
DROP TABLE "auth"."better_auth_session" CASCADE;--> statement-breakpoint
DROP TABLE "auth"."better_auth_user" CASCADE;--> statement-breakpoint
DROP TABLE "auth"."better_auth_verification" CASCADE;
