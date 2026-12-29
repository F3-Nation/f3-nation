-- Creating the trigger takes a brief lock on users.
SET LOCAL lock_timeout = '3s';
--> statement-breakpoint
-- users.email is stored without the spaces around it, as
-- auth.sync_better_auth_user_email() stores it on the sign-in record. Two
-- spellings of one address then meet on the unique key, which the retired-email
-- check below relies on. An unchanged email is left alone, so an older padded
-- row can still be edited.
CREATE FUNCTION public.trim_user_email() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.email::text <> OLD.email::text THEN
    NEW.email := btrim(NEW.email::text)::public.citext;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER users_trim_email
BEFORE INSERT OR UPDATE OF email ON public.users
FOR EACH ROW EXECUTE FUNCTION public.trim_user_email();
--> statement-breakpoint
-- An email merged into another account must never become a new account, and
-- the Slackbot inserts users with its own SQL, so the database enforces it.
-- SQLSTATE F3R01 is RETIRED_EMAIL_SQLSTATE in @acme/db. The message names no
-- email. citext's case-insensitive = lives in public, the schema migration
-- 0000 installed the extension into; the pinned search_path would otherwise
-- resolve a case-sensitive text comparison.
--
-- The trigger is AFTER, not BEFORE: a write to an email whose old account a
-- merge is deleting waits on the unique key until that merge commits. A lookup
-- made before the wait would miss the retirement the merge commits.
-- This needs READ COMMITTED: a REPEATABLE READ snapshot misses it either way.
CREATE FUNCTION public.refuse_retired_email() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.email OPERATOR(public.=) OLD.email THEN
    RETURN NULL;
  END IF;
  IF EXISTS (
    SELECT FROM public.retired_emails r
    WHERE r.email OPERATOR(public.=) NEW.email AND r.lifted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'users: this email was merged into another account'
      USING ERRCODE = 'F3R01', TABLE = 'users', COLUMN = 'email';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- It runs with its owner's rights, so it belongs to the owner of the tables.
DO $$
BEGIN
  EXECUTE format('ALTER FUNCTION public.refuse_retired_email() OWNER TO %I',
    (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'public.users'::regclass));
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.refuse_retired_email() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER users_refuse_retired_email
AFTER INSERT OR UPDATE OF email ON public.users
FOR EACH ROW EXECUTE FUNCTION public.refuse_retired_email();
