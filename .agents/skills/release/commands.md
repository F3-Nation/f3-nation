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

- Each block starts with `SET default_transaction_read_only = on;` unless
  it's the migration itself, and its first check is
  `SELECT current_database() = '<database>' AS right_database;`.
- Combine a step's checks into one row: each detail as its own column and an
  `all_ok` column that is true only when every detail is as expected. A
  comment above the query names what to expect.
- Put each query in the step that runs it, never in a section at the end.
- Grant checks read the explicit grants (`aclexplode(relacl)` for objects,
  `pg_default_acl` for what new objects will get) for the logins that use the
  object. Effective-privilege functions such as `has_table_privilege` answer
  through role membership, and app logins can belong to broad roles, so they
  pass whatever was granted.
- A row backup writes exactly the rows the migration changes, to a file name
  that says the database and migration, followed by a shell check that the
  file starts with the table's header and a `chmod 600`.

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

Beside the check, give the fix for a login it reports. It runs as the
migration login itself, with the migration step's proxy running:
`ALTER DEFAULT PRIVILEGES FOR ROLE db_migrator` needs membership in
`db_migrator`, and on Production `db_migrator` is already a member of the
operator's role, so granting that membership back is refused as circular.
Interactive, when the check already printed `f`, write the login it named;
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

Approve from the terminal with the run IDs in `pending_deploys`, one block per
group that's approved together. It watches only the runs it approved, and a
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
  ENV_ID=$(printf '%s' "$PENDING" | jq -r '.[0].environment.id // empty')
  if [ -z "$ENV_ID" ]; then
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
    ENV_ID=$(printf '%s' "$PENDING" | jq -r '.[0].environment.id // empty')
    if [ -n "$ENV_ID" ]; then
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

## Rollback

The rollback command is in the template's "If something goes wrong" section
([`plan-template.md`](plan-template.md)): it sends traffic back to the
revision before this release, which works for every app. Add after it which
apps must not be rolled back once a migration has run, and why.

For each app [deployed by its stacks](#how-each-app-is-deployed) that may be
rolled back, also add how to make the rollback stick. Its stack still
declares this release's image and sends traffic to the newest revision, so
the daily drift run reports the moved traffic until the stack is applied
again. Once the earlier revision is serving, redeploy the release whose
deploy last succeeded in that environment before this one, from its tag,
which applies that release's stack with its image. Name it from the deploy
workflow's runs, not from the release before this one: an environment can
skip a release.

Before redeploying, plan that tag's stacks against both environments, since
an older stack drops whatever the newer release added. It prints
`deletes nothing: true` for each; stop on `false` or any error. (A secret the
newer release added is deletion-protected, so its apply would fail anyway.)

```bash
TAG=<app>@x.y.z
DIR=$(mktemp -d) && git fetch origin tag "$TAG" && git worktree add --detach "$DIR/wt" "$TAG"
for ENV in staging production; do
  D="$DIR/wt/apps/<app>/infra/$ENV"
  tofu -chdir="$D" init -input=false >/dev/null \
    && tofu -chdir="$D" plan -lock=false -input=false -var release="$TAG" -out=tfplan >/dev/null \
    && tofu -chdir="$D" show -json tfplan \
      | jq -r --arg env "$ENV" '"\($env) deletes nothing: \([.resource_changes[]? | select(.change.actions | index("delete"))] | length == 0)"' \
    || echo "$ENV deletes nothing: false (plan failed)"
done
git worktree remove --force "$DIR/wt"
```

The redeploy runs both environments: staging applies at once, and production
waits for approval. Reject that approval when only staging is being rolled
back.

```bash
gh workflow run deploy-<app>.yml -R <owner>/<repo> --ref "$TAG" -f tag="$TAG"
```

(The skill fills in the app, the earlier release's tag and the repository.)

When the earlier release predates the stacks, it can't be redeployed: leave
traffic on its revision and fix forward in a new release.
