-- Creating the trigger takes a brief lock on users.
SET LOCAL lock_timeout = '3s';
--> statement-breakpoint
-- An email merged into another account must never become a new account, and
-- the Slackbot inserts users with its own SQL, so the database enforces it.
-- SQLSTATE F3R01 is RETIRED_EMAIL_SQLSTATE in @acme/db. The message names no
-- email. citext's case-insensitive = lives in public, the schema migration
-- 0000 installed the extension into; the pinned search_path would otherwise
-- resolve a case-sensitive text comparison.
CREATE FUNCTION public.refuse_retired_email() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.email OPERATOR(public.=) OLD.email THEN
    RETURN NEW;
  END IF;
  IF EXISTS (
    SELECT FROM public.retired_emails r
    WHERE r.email OPERATOR(public.=) NEW.email AND r.lifted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'users: this email was merged into another account'
      USING ERRCODE = 'F3R01', TABLE = 'users', COLUMN = 'email';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.refuse_retired_email() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER users_refuse_retired_email
BEFORE INSERT OR UPDATE OF email ON public.users
FOR EACH ROW EXECUTE FUNCTION public.refuse_retired_email();
