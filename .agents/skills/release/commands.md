# Writing the commands in a release plan

The person running a release plan copies each command, runs it, and reads one
word back. These rules make that work.

## How each app is deployed

Before writing any step that changes or rolls back an app's Cloud Run
service, find how that app is deployed. Read its deploy workflow at the
release commit (`git show <release_sha>:.github/workflows/deploy-<app>.yml`):

- **By its OpenTofu stacks** when the workflow passes `infra_stack`. The
  stacks in `apps/<app>/infra/` declare the whole service (image, env vars,
  secret mounts, scaling, accounts), and each deploy job deploys the release
  by applying its environment's stack. A setting changed by hand is undone by
  the next release. Follow [Apps deployed by their stacks](#apps-deployed-by-their-stacks).
- **With gcloud** otherwise. The deploy changes the image and any setting its
  workflow passes as a flag; every other setting lives only on the service.
  Follow [Apps deployed with gcloud](#apps-deployed-with-gcloud).

## Blocks

- Every command the person runs is in a fenced block (`bash` or `sql`),
  indented under its checklist item, never inline in a sentence. One block per
  thing that runs at once; a block that must only run after another printed
  `true` says so in a line above it.
- Write real values in: the release commit, run IDs, project and service
  names, database names, file names. The person never looks a value up.
- Never put `<placeholder>` text inside a shell command: the shell reads `<`
  and `>` as redirects. When the person must supply a value, give it its own
  line, `NAME=paste-the-value-here`, and use `"$NAME"` below it.
- A shell block runs from the repository root unless it says otherwise, and
  never prints a secret: read a secret only to test it exists
  (`… >/dev/null && echo …`).
- A token or password the person supplies is read with `read -rs NAME`, never
  a `NAME=paste-…` line, which leaves it in the shell history and on screen.
  The step says where to get it: which page, cookie or Secret Manager secret,
  and which account can read it.

## The access check

The plan's first item checks, with one `true` or `false` line each, that the
Release lead can do everything the plan asks of them, so a missing grant
stops the release before anything changes:

- `gcloud` is signed in, and each Google Cloud project the plan reads or
  changes is readable: `gcloud run services list --project <project>
--region us-central1 --limit 1 >/dev/null`, or `gcloud projects describe
<project>` for a project without Cloud Run.
- Where the plan changes a Cloud Run setting (an ingress switch, an env
  var, a secret mount), the Release lead holds `run.services.update` in that
  project; read access alone doesn't show it. This asks without changing
  anything:
  `curl -fsS -X POST -H "Authorization: Bearer $(gcloud auth print-access-token)" -H 'Content-Type: application/json' -d '{"permissions":["run.services.update"]}' https://cloudresourcemanager.googleapis.com/v1/projects/<project>:testIamPermissions | jq -e '.permissions // [] | index("run.services.update") != null' >/dev/null && echo "<project> can update services: true" || echo "<project> can update services: false"`.
- The Release lead is a required reviewer of the environment each released
  app deploys through in the plan's stage: its deploy workflow's
  `staging_environment` for a Staging plan and `prod_environment` for a
  Production plan. Homepage has no Staging, and its production environment
  is `github-pages`:
  `approvers="$(set -eo pipefail; gh api repos/<owner>/<repo>/environments/<env> --jq '.protection_rules[].reviewers[]? | if .type == "Team" then "team:\(.reviewer.slug)" else .reviewer.login end' | while read -r r; do case "$r" in (team:*) gh api --paginate "orgs/<owner>/teams/${r#team:}/members" --jq '.[].login' || exit ;; (*) echo "$r" ;; esac; done | sort -u)" && { grep -qx '<login>' <<<"$approvers" && echo "<env> reviewer: true" || echo "<env> reviewer: false"; } || echo "<env> reviewer: false (lookup failed)"`.
  A reviewer team counts through its members.
- With a migration, the migration login's secret is readable
  (`gcloud secrets versions access latest --secret <MIGRATE_DATABASE_URL_…> --project f3data >/dev/null`).
- With a stacks-deployed app in a Production plan, its state bucket is
  readable (the stack check in Step 0 reads it).

- For a Production migration, check that the release lead can describe the
  refresh job (`gcloud run jobs describe f3-staging-refresh --project f3data --region us-central1 >/dev/null`).
  The Step 0 refresh item includes this check; keep it there.

The read-only `psql` login is checked in the next item, once the proxy is up.
For a Production migration also check the lead's own read-only `staging`
service through the Staging proxy on port 5482 before any changes.
When the skill drafts the plan, it runs this block for the
person asking and stops there unless every line prints `true`.

## Checks print true or false

Every check prints `true` or `false` (`t` or `f` in `psql`), with a short
label when one block prints several, so nothing is compared by eye. The
step's **Expected** and **Stop if** lines name the output.

- A command that succeeds or fails:
  `some-command && echo "label: true" || echo "label: false"`.
- Comparing a value, such as a commit hash or a file name:
  `test "$(some-command)" = expected-value && echo "label: true" || echo "label: false"`.
- Finding text in a download or other output: capture it first, then match,
  `OUT=$(curl -fsS https://…) && grep -q 'pattern' <<<"$OUT" && echo "label: true" || echo "label: false"`.
  Never pipe it into `grep -q`: grep exits at the first match, the writer
  then fails on the closed pipe (`curl: (23)`), and under `pipefail` the
  check prints `false` for a page that matched.
- A Cloud Run, GitHub or other JSON setting: pipe the read-only `describe`
  or `api` call to `jq '<boolean expression>'`, comparing against the exact
  expected value.
- A wait (a deploy, a workflow run, a certificate): a command that blocks
  until it finishes and exits non-zero on failure (`gh run watch <id>
--exit-status`), or a loop with an upper bound that prints the result, never
  an open-ended loop.

## Database blocks

- Every SQL block is a shell block that runs `psql` on the database the
  Step 0 proxy reaches, through the person's own `~/.pg_service.conf` entry
  (`service=prod` for Production, `service=staging` for Staging):

  ```bash
  psql "service=prod" -X -v ON_ERROR_STOP=1 <<'SQL'
  SET default_transaction_read_only = on;
  SELECT current_database() = 'f3_prod' AS right_database;
  SQL
  ```

  The heredoc is quoted (`<<'SQL'`) so the shell leaves `$` and backticks in
  the SQL alone. Only the migration and the default-privileges fix below
  use the migration login.

- Checks run as the person's own read-only login, so write and test them
  with that login, never an admin's. A read-only login may lack `EXECUTE`
  on the app's own functions: check the tables directly. Compare an enum
  column as text (`status::text = 'archived'`): before the migration adds a
  value, comparing the column with it as an enum errors instead of printing
  `f`.
- Each heredoc block starts with `SET default_transaction_read_only = on;`
  unless it's the migration itself, and its first check is
  `SELECT current_database() = '<database>' AS right_database;`. A one-line
  `psql -c` (a backup, the quiet window's lock check) skips both: it runs
  through the same read-only service entry, which already names the
  database.
- Combine a step's checks into one row: each detail as its own column and an
  `all_ok` column that is true only when every detail is as expected. A
  comment above the query names what to expect.
- Put each query in the step that runs it, never in a section at the end.
- Refresh readiness checks effective access on both databases: inherited
  ownership counts on Staging. Keep the template's read-only file queries
  and their per-object diagnostics. Record the image digest and execution
  metadata before migration so the operator can verify the rebuild.
- App grant checks read the explicit grants (`aclexplode(relacl)` for objects,
  `pg_default_acl` for what new objects will get) for the logins that use the
  object. Effective-privilege functions such as `has_table_privilege` answer
  through role membership, and app logins can belong to broad roles, so they
  pass whatever was granted.
- A row backup runs right before each migration attempt, in the migration
  step, so rows written since the plan started are in it. It writes exactly
  the rows the migration changes with `\copy` from the repository root, to
  `.personal/<database>-<migration>-<table>-<UTC time>.csv` (`.personal/` is
  gitignored). Each run writes a new file and never replaces one, so going
  through the steps again after the migration went through can't overwrite
  the copy taken before it. The block:
  - stops before writing anything unless `.personal/` can be made private
    (`chmod 700`), and writes with `umask 077` to a new temporary file;
  - stops if the release's newest migration is already in: its journal
    `when` (in `packages/db/drizzle/meta/_journal.json`) is in the
    `created_at` column of `drizzle.__drizzle_migrations_<database>`. Every
    file is then a copy from before the migration, and the rollback uses the
    newest one;
  - checks the journal, counts the rows and copies them in one read-only
    transaction, so live writes can't make the count and the file disagree,
    and a migration that commits during the backup can't turn the export
    into a post-migration copy;
  - checks the header, and counts the file's records with Python's `csv`
    module (a quoted field can hold a newline, so `wc -l` miscounts), with
    no field-size limit, since a text or JSON value can be longer than the
    module's default of 131,072 characters;
  - renames the file into place only when both checks pass and no file
    of that name exists, and deletes the temporary file otherwise;
  - prints one true or false line, and exits non-zero on `false` so the
    quiet window can stop on it.

  The heredoc is unquoted so the shell fills in `$T`; it fills in any other
  `$` too, so a `$` in the predicate is written `\$`, as the `DO` block's
  `\$\$` is.

  ```bash
  (
    umask 077
    F=.personal/f3_prod-0042_example-example-$(date -u +%Y%m%dT%H%M%SZ).csv
    mkdir -p .personal && chmod 700 .personal && T=$(mktemp .personal/backup.XXXXXX) \
      || { echo "backup written: false"; exit 1; }
    trap 'rm -f "$T"' EXIT
    N=$(psql "service=prod" -X -q -At -v ON_ERROR_STOP=1 <<SQL
  BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
  DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations_f3_prod WHERE created_at >= 1796844495026) THEN RAISE EXCEPTION 'the migration is already in'; END IF; END \$\$;
  SELECT count(*) FROM public.example WHERE …;
  \copy (SELECT * FROM public.example WHERE …) TO '$T' WITH (FORMAT csv, HEADER)
  COMMIT;
  SQL
    ) && head -n 1 "$T" | grep -q '^id,' \
      && test "$(python3 -c 'import csv, sys; csv.field_size_limit(sys.maxsize); print(sum(1 for _ in csv.reader(open(sys.argv[1], newline=""))) - 1)' "$T")" = "$N" \
      && test ! -e "$F" && mv "$T" "$F" && echo "backup written ($N rows): true" \
      || { echo "backup written: false"; exit 1; }
  )
  ```

  The backup can hold personal data: the plan's "Later" step deletes the
  files (`.personal/<database>-<migration>-<table>-*.csv`) once the release is settled (Production: after the Go comment's 7
  days pass without a rollback), with a check that it's gone.

### Migrating under live traffic

A migration that takes a lock on a table the apps write to can fail with
`deadlock detected` or `lock timeout`. Either one rolls the migration back,
so one retry is safe, after taking the backup again. When the retry fails
too, the plan's quiet-window item stops the writes. It:

- sets each service that writes to those tables to internal-only ingress;
- waits for in-flight requests, and checks that no other session holds a
  lock on the tables;
- takes the backup again while the writers are stopped;
- migrates;
- restores each service's ingress in an `EXIT` trap.

A watchdog started before the first service is closed ends the block after
5 minutes, so a stuck `gcloud` call, an unanswered confirmation or a stuck
migration can't keep the services closed (the migration's transaction rolls
back when it's stopped). The `EXIT` trap stops the watchdog before it
reopens anything, so the watchdog can't interrupt the restore, and gives
each reopen call 60 seconds, then 5 more after `SIGTERM` before `SIGKILL`,
so a call that ignores `SIGTERM` still ends: one that hangs prints
`reopened: false` with the service's old setting, and the next service is
still reopened.

The parentheses run the block in a subshell, which an interactive shell
runs as its own process group, so the trap fires as soon as the block ends
and the watchdog's `kill -TERM 0` reaches only the block:

```bash
(
  PAIRS="f3-api:f3-api-app f3-slackbot:f3-slackbot"
  RESTORE=""
  for P in $PAIRS; do
    ING=$(gcloud run services describe "${P%%:*}" --project "${P##*:}" --region us-central1 \
      --format='value(metadata.annotations."run.googleapis.com/ingress")') && [ -n "$ING" ] || exit 1
    echo "${P%%:*} ingress was: $ING"
    RESTORE="$RESTORE $P:$ING"
  done
  ( sleep 300; echo "quiet window over 5 minutes: stopping it"; kill -TERM 0 ) &
  WATCHDOG=$!
  reopen() {
    kill "$WATCHDOG" 2>/dev/null
    for R in $RESTORE; do
      S=${R%%:*}; REST=${R#*:}
      gcloud run services update "$S" --project "${REST%%:*}" --region us-central1 --ingress "${REST##*:}" --quiet >/dev/null &
      G=$!
      ( sleep 60; kill "$G"; sleep 5; kill -KILL "$G" ) 2>/dev/null &
      K=$!
      wait "$G" && echo "$S reopened: true" || echo "$S reopened: false (was ${REST##*:})"
      kill "$K" 2>/dev/null
    done
  }
  trap reopen EXIT
  trap 'exit 1' INT TERM
  for P in $PAIRS; do
    gcloud run services update "${P%%:*}" --project "${P##*:}" --region us-central1 --ingress internal --quiet >/dev/null || exit 1
  done
  sleep 20
  psql "service=prod" -X -Atc "SELECT count(*) = 0 FROM pg_locks l JOIN pg_stat_activity a USING (pid) WHERE a.pid <> pg_backend_pid() AND l.relation IN ('public.example'::regclass)" | grep -qx t \
    && echo "tables free: true" || { echo "tables free: false"; exit 1; }
  # The backup block from the migration step, unchanged:
  ( umask 077; … ) || exit 1
  pnpm db:migrate:prod
)
```

The example is Production's. In a plan, `PAIRS` holds the plan's own
environment's services and projects, the lock check uses
`service={{PG_SERVICE}}`, and the last line is the plan's migrate command
(`pnpm db:migrate:staging` or `pnpm db:migrate:prod`). List the services
from what writes to the tables (API routes, the Slack bot), and say in the
item what users see while it runs. Internal-only ingress stops only HTTP
traffic: a Cloud Run job or Cloud Scheduler call that writes to the tables
keeps running, so name any such writer in the item and pause it the same
way, or wait for a window when it doesn't run. A
stack-deployed service's ingress is put back by the trap, so the drift run
sees no change.

### Long-running scripts

A release step that runs a script over production data (a repair, a
backfill) says how long it should take, and what to do when it doesn't
finish:

- **Timing it.** Time the script on Staging with its
  own dry-run or read-only mode. When it has none, don't run it; give a
  read-only `SELECT count(*)` of the rows it will touch, and say it wasn't
  timed.
- **The step** gives the time as **Expected:** `~N min` and runs the script
  under `timeout` at three times that (`gtimeout` on macOS, from
  `brew install coreutils`). Its **Stop if** names the timeout.
- **After a timeout,** the step says what the script leaves behind: whether
  it commits as it goes or in one transaction, whether running it again
  picks up where it stopped, and the check that shows how far it got.

### The migration login's default privileges

When a migration creates a table or sequence, the pre-checks include this
check: the apps reach what `db_migrator` creates only through its default
privileges ([`docs/db-migrations.md`](../../../docs/db-migrations.md),
"New objects"). `logins` lists the app logins that use the schema, with
`required` false for one that may not exist on that database; the ones below
are `public`'s. `missing_logins` names each login that lacks the table DML or
sequence `USAGE` default, so a `f` says what to fix:

```sql
-- Expect: migrator_defaults_ok = t and missing_logins = {}.
WITH logins AS (
  SELECT n AS name, to_regrole(n) AS role, required
  FROM (VALUES ('map', true), ('app_auth', true), ('f3slackbot', true), ('app_slackbot', false)) v(n, required)),
d AS (
  SELECT a.grantee, d.defaclobjtype AS kind, a.privilege_type AS priv
  FROM pg_default_acl d, aclexplode(d.defaclacl) a
  WHERE d.defaclnamespace = 'public'::regnamespace AND d.defaclrole = 'db_migrator'::regrole),
missing AS (
  SELECT name FROM logins
  WHERE CASE WHEN role IS NULL THEN required ELSE NOT (
    (SELECT count(DISTINCT priv) FROM d WHERE grantee = role AND kind = 'r'
       AND priv IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')) = 4
    AND EXISTS (SELECT 1 FROM d WHERE grantee = role AND kind = 'S' AND priv = 'USAGE')) END)
SELECT NOT EXISTS (SELECT 1 FROM missing) AS migrator_defaults_ok,
  ARRAY(SELECT name FROM missing ORDER BY name) AS missing_logins;
```

Beside the check, give the fix for a login it reports. Only the Release
lead runs it, during the release: it changes privileges, so the skill never
runs it while drafting. It runs as the migration login itself, with the
migration step's proxy running:
`ALTER DEFAULT PRIVILEGES FOR ROLE db_migrator` needs membership in
`db_migrator`, and on Production `db_migrator` is already a member of the
operator's role, so granting that membership back is refused as circular.
When the check already printed `f`, write the login it named;
otherwise write one block per login in `logins` and say to run only those in
`missing_logins`. Never a placeholder. The block below is a Production
plan's; a Staging plan reads `MIGRATE_DATABASE_URL_STAGING` instead:

```bash
psql "$(gcloud secrets versions access latest --secret=MIGRATE_DATABASE_URL_PROD --project=f3data)" -X -v ON_ERROR_STOP=1 <<'SQL'
ALTER DEFAULT PRIVILEGES FOR ROLE db_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLES TO f3slackbot;
ALTER DEFAULT PRIVILEGES FOR ROLE db_migrator IN SCHEMA public
  GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO f3slackbot;
SQL
```

Then run the check again; it must print `t` before the migration.

## Cloud and repository changes

Every manual change the release needs gets three blocks:

1. **The change,** as a targeted command for just that setting, written as
   the app's section below says for a Cloud Run setting. Never a helper that
   pushes every setting from a local file.
2. **A check** that reads the setting back and prints true or false (for a
   secret, its mount: `.valueFrom.secretKeyRef`, never the value), and also
   checks the service serves its latest revision when the change makes a new
   one.
3. **A rollback** in "If something goes wrong", or beside the change when
   it's in the optional "Later" step.

When the order matters (a setting the new app needs, a domain moving
between services), the step says when to run it and what's broken in
between.

### Secrets and variables the deploys read

Each released app's deploy workflow (`.github/workflows/deploy-<app>.yml` at
the release commit, and any reusable workflow it calls) reads GitHub secrets
as `secrets.NAME` and variables as `vars.NAME`. Leave out:

- `GITHUB_TOKEN`, which GitHub gives every run;
- a name read with a fallback (`${{ vars.NAME || 'false' }}`);
- a name only a step the app doesn't run reads (`TOFU_APPLY_SA` and
  `TOFU_PLAN_SA` are read only when the workflow passes `infra_stack`);
- the names a reusable workflow declares under `on.workflow_call.secrets`:
  check the caller's `secrets.NAME` that feeds each one instead.

Check each name in the namespace it's read from (a secret named like a
variable doesn't count) and in the scopes the job reading it can see:

- **Read by a job with no `environment:`**, such as a caller passing a secret
  to a reusable workflow: the repository's and the organization's lists only.
- **Read by a job with an `environment:`:** those lists and that
  environment's own. Take `<env>` from the job, not the app's name; a job with
  no `environment:` reads only the repository's and organization's lists.

Listing them needs admin access to the repository; it never reads a value.
Every list must load, or the block prints `false`:

```bash
REPO_SECRETS=$( { gh api --paginate repos/<owner>/<repo>/actions/secrets --jq '.secrets[].name' \
  && gh api --paginate repos/<owner>/<repo>/actions/organization-secrets --jq '.secrets[].name'; } ) \
  && ENV_SECRETS=$(gh api --paginate repos/<owner>/<repo>/environments/<env>/secrets --jq '.secrets[].name') \
  && REPO_VARS=$( { gh api --paginate repos/<owner>/<repo>/actions/variables --jq '.variables[].name' \
  && gh api --paginate repos/<owner>/<repo>/actions/organization-variables --jq '.variables[].name'; } ) \
  && ENV_VARS=$(gh api --paginate repos/<owner>/<repo>/environments/<env>/variables --jq '.variables[].name') \
  && echo "names readable: true" || echo "names readable: false"
for NAME in POSTHOG_KEY; do
  grep -qx "$NAME" <<<"$REPO_SECRETS" && echo "secret $NAME set: true" || echo "secret $NAME set: false"
done
for NAME in …; do
  grep -qx "$NAME" <<<"$REPO_SECRETS"$'\n'"$ENV_SECRETS" && echo "secret $NAME set: true" || echo "secret $NAME set: false"
done
for NAME in POSTHOG_PROJECT_ID; do
  grep -qx "$NAME" <<<"$REPO_VARS" && echo "variable $NAME set: true" || echo "variable $NAME set: false"
done
for NAME in WIF_PROVIDER WIF_SA; do
  grep -qx "$NAME" <<<"$REPO_VARS"$'\n'"$ENV_VARS" && echo "variable $NAME set: true" || echo "variable $NAME set: false"
done
```

For each namespace, the first loop lists the names jobs with no environment
read, checked against the repository's and organization's lists only; the
second lists the names jobs in `<env>` read, checked against those and
that environment's list together. A plan leaves out a loop with no
names, so it never writes `…`.

A secret's value is never written in the issue or passed through
`--update-env-vars`. It's added as a new Secret Manager version read from a
hidden prompt:
`read -rs VALUE; printf %s "$VALUE" | gcloud secrets versions add NAME --project … --data-file=-`.

### Apps deployed by their stacks

- **An env var, secret mount or other service setting** changes only in the
  app's stacks, in a PR that ships in the release, so the deploy applies it
  with the code that needs it. The plan has no command for it, only its check
  after that environment's deploy. A setting the release needs that no stack
  change in it carries is a missing change: say so in the plan's summary and
  have it fixed in a stack PR before the release ships. Never write a
  `gcloud run services update` for it.
- **A secret's value** is added by hand, since the stack declares the secret
  but never its value. A revision whose secret has no version can't start, so
  a new secret takes two releases: one declares it, its value is added after
  that release's deploy, and a later one mounts it. A plan whose release
  declares and mounts the same secret says so in its summary: the deploy
  will fail.

### Apps deployed with gcloud

- **A setting the deploy workflow passes as a flag** (`--set-env-vars`,
  `--update-env-vars`, `--max-instances`, …) changes in that workflow, in a PR
  that ships in the release; a change on the service is undone by the next
  deploy.
- **An env var:** `gcloud run services update … --update-env-vars` or
  `--remove-env-vars` (values with commas use gcloud's `^DELIM^` syntax).
- **A secret:** add its value, then mount it with
  `--update-secrets KEY=NAME:latest` the way that app's
  `scripts/cloud-run-env.sh` mounts it.

## Deploy approvals

A Staging plan uses [Staging deploy approvals](#staging-deploy-approvals)
below, never this block: this one approves every later job of a run it
watches, so on a Staging deploy it would also approve that run's Production
deploy.

Approve Production from the terminal with the run IDs in `pending_deploys`,
one block per group that's approved together. It never approves a staging
environment (a name ending `-staging` or `-nonprod`) that waits in the same
run, such as a Staging job re-run after the Staging go/no-go. It watches only the runs it approved, and a
run someone already approved on the Actions page counts as approved. While it
watches, it also approves a job of the same run that reaches approval later
(Slackbot's two deploy jobs can arrive at different times), so the watch
never waits on an approval nobody sees. Each run's watch ends after an hour,
or as soon as a read or a later approval fails, and a run that didn't finish
prints `green: false`:

```bash
APPROVED=""
for RUN in 111 222; do
  PENDING=$(gh api repos/<owner>/<repo>/actions/runs/$RUN/pending_deployments) \
    || { echo "approved $RUN: false (read failed)"; continue; }
  ENV_ID=$(printf '%s' "$PENDING" | jq -r '[.[] | select(.environment.name | test("-(staging|nonprod)$") | not)][0].environment.id // empty')
  if [ -z "$ENV_ID" ] && [ "$(printf '%s' "$PENDING" | jq length)" -gt 0 ]; then
    echo "approved $RUN: false (only its Staging deployment is waiting)"; continue
  elif [ -z "$ENV_ID" ]; then
    echo "approved $RUN: true (nothing waiting)"; APPROVED="$APPROVED $RUN"; continue
  fi
  gh api -X POST repos/<owner>/<repo>/actions/runs/$RUN/pending_deployments \
    -F "environment_ids[]=$ENV_ID" -f state=approved -f comment="Release #<number>" --silent \
    && { echo "approved $RUN: true"; APPROVED="$APPROVED $RUN"; } || echo "approved $RUN: false"
done
for RUN in $APPROVED; do
  STATUS=""; DEADLINE=$((SECONDS + 3600))
  while [ "$SECONDS" -lt "$DEADLINE" ] \
    && STATUS=$(gh run view "$RUN" -R <owner>/<repo> --json status --jq .status) && [ "$STATUS" != completed ]; do
    PENDING=$(gh api repos/<owner>/<repo>/actions/runs/$RUN/pending_deployments) \
      || { echo "approved $RUN (later job): false (read failed)"; break; }
    ENV_ID=$(printf '%s' "$PENDING" | jq -r '[.[] | select(.environment.name | test("-(staging|nonprod)$") | not)][0].environment.id // empty')
    if [ -z "$ENV_ID" ] && [ "$(printf '%s' "$PENDING" | jq length)" -gt 0 ]; then
      echo "approved $RUN (later job): false (only its Staging deployment is waiting)"; break
    elif [ -n "$ENV_ID" ]; then
      gh api -X POST repos/<owner>/<repo>/actions/runs/$RUN/pending_deployments \
        -F "environment_ids[]=$ENV_ID" -f state=approved -f comment="Release #<number>" --silent \
        && echo "approved $RUN (later job): true" \
        || { echo "approved $RUN (later job): false"; break; }
    fi
    sleep 30
  done
  [ "$STATUS" = completed ] \
    && [ "$(gh run view "$RUN" -R <owner>/<repo> --json conclusion --jq .conclusion)" = success ] \
    && echo "run $RUN green: true" || echo "run $RUN green: false"
done
```

(The `<…>` here are for the skill to fill in when it writes the plan; the
plan itself has real values.) One run can hold several jobs waiting on the
same environment; one approval releases all of them. Also link the Actions
page for anyone who'd rather click.

### Staging deploy approvals

A Staging plan is filed when the release is cut, while each tag's deploy run
may still be waiting for CI, so the block finds the run from the tag instead
of taking run IDs. Give it one `"<tag> <environment> <jobs>"` row per released
app with a Staging deploy, in the group the migration order puts it in. Take
both values from the app's `deploy-<component>.yml` at `release_sha`: the
environment is its `staging_environment` input, and `<jobs>` is how many
reusable deploy workflows it calls, each with one `deploy-staging` job (2 for
Slackbot, 1 for every other app). The block takes only the tag's own push run
of the release commit, so a run from a branch that shares the tag's name never
counts. For each tag it approves only that staging environment, never another
one waiting in the same run, and watches until all `<jobs>` `deploy-staging`
jobs of the run have finished. It reads the jobs before each approval, so a
`deploy-staging` job that already failed stops it before it approves another. A run someone already approved on the Actions
page prints no `approved` line and is watched like the rest. Each tag's watch
ends after an hour, or as soon as a read or an approval fails, and the first
tag that doesn't print `green: true` stops the block, so no later app is
approved until the lead has dealt with it.

To approve and watch a manual redeploy, a run of the workflow started from
`main` with the tag as its input, add that run's ID as a fourth value in the
tag's row. First open the run on the Actions page and check that its `tag`
input is this release's tag.

```bash
for ROW in "me@1.2.3 me-staging 1" "slackbot@7.8.9 slackbot-staging 2"; do
  read -r TAG ENV JOBS RUN <<<"$ROW"
  if [ -z "$RUN" ]; then
    RUN=$(gh run list -R <owner>/<repo> --workflow "deploy-${TAG%@*}.yml" --branch "$TAG" \
      --commit <release_sha> --event push --limit 1 --json databaseId --jq '.[0].databaseId // empty') \
      || { echo "$TAG staging deploy green: false (lookup failed)"; break; }
  fi
  if [ -z "$RUN" ]; then echo "$TAG staging deploy green: false (no deploy run found)"; break; fi
  STATE=running; DEADLINE=$((SECONDS + 3600))
  while [ "$STATE" = running ] && [ "$SECONDS" -lt "$DEADLINE" ]; do
    JOBS_JSON=$(gh run view "$RUN" -R <owner>/<repo> --json jobs) || { STATE="read failed"; break; }
    STATE=$(jq -r --argjson jobs "$JOBS" '[.jobs[] | select(.name | endswith("deploy-staging"))]
      | if any(.status == "completed" and .conclusion != "success") then "failed"
        elif length >= $jobs and all(.status == "completed") then "green" else "running" end' <<<"$JOBS_JSON") \
      || { STATE="read failed"; break; }
    [ "$STATE" = running ] || break
    ENV_ID=$(gh api "repos/<owner>/<repo>/actions/runs/$RUN/pending_deployments" \
      --jq ".[] | select(.environment.name == \"$ENV\") | .environment.id") || { STATE="read failed"; break; }
    if [ -n "$ENV_ID" ]; then
      gh api -X POST "repos/<owner>/<repo>/actions/runs/$RUN/pending_deployments" \
        -F "environment_ids[]=$ENV_ID" -f state=approved -f comment="Release #<number>" --silent \
        && echo "$TAG approved: true" || { echo "$TAG approved: false"; STATE="approval failed"; break; }
    fi
    sleep 30
  done
  [ "$STATE" = green ] && echo "$TAG staging deploy green: true" \
    || { echo "$TAG staging deploy green: false ($STATE)"; break; }
done
```

An `approved: false` line means GitHub refused the approval: check that you
are still a reviewer of that environment (the access check's reviewer line)
and that `gh auth status` works, and look on the Actions page for whether the
deployment still waits. Then run the block again; a run someone approved
meanwhile is watched like the rest.

## Rollback

The rollback command is in the template's "If something goes wrong" section
([`plan-template.md`](plan-template.md)): it sends traffic back to the
revision before this release, which works for every app. Add after it which
apps must not be rolled back once a migration has run, and why.

For each app [deployed by its stacks](#how-each-app-is-deployed) that may be
rolled back, also say that the rollback holds until the fix ships in a new
release. The stack still declares this release's image and sends traffic to
the newest revision, so the daily drift run reports the moved traffic until
the next release applies the stack. Expect that report, and don't apply the
stack by hand in the meantime: the apply would send traffic back to this
release.

A release that stops mounting a secret moves it to the stack's
`retained_secrets`, so the runtime account keeps reading it and the earlier
revision still starts. When the release's diff of `apps/<app>/infra/` drops a
secret from `env_secrets` without adding it to `retained_secrets`, say so in
the plan's summary and have it fixed in a stack PR before the release ships:
otherwise a rollback, or a deploy that fails partway, leaves a revision that
can't start new instances.

Removing a secret itself takes two releases: one that lists it in the
stack's `deletable_secrets`, then one that removes it, which an owner
applies by hand (see
[`infra/README.md` § App stacks and releases](../../../infra/README.md#app-stacks-and-releases)).
Once a secret is removed, revisions that mount it can't start new instances:
flag a rollback to before that release as unsafe for that app, and recommend
fixing forward.
