# Staging Refresh: Prod → Obfuscate → Staging (F3-65)

> **Status:** run by hand against real data on 2026-09-22/23 and 2026-10-07.
> Those runs are now one Cloud Run job, `f3-staging-refresh`, rehearsed end to
> end (including its rollback) against local stand-ins for prod and staging.
> Its first run in Cloud Run should be watched by someone who can read the
> logs and has staging DB access.

This document describes the staging-refresh pipeline: taking a copy of the
production database (`f3data`), obfuscating all PII and stripping all secrets,
and loading the result into staging (`f3data-nonprod`).

## How to refresh staging

```bash
gcloud run jobs execute f3-staging-refresh --project f3data --region us-central1 --wait
```

That's all. It takes about an hour (loading ~6M attendance rows into staging
took 18 minutes on 2026-10-07), and `--wait` returns when it's done: exit 0
means staging has fresh data, anything else means it stopped (see
[If it fails](#if-it-fails)).

**When:** right after a prod release, never right before a staging test cycle
(logins change and App Pioneers gets relinked, so leave time to work through
oddities before the next release is tested). Only when needed: prod has had
structural changes since the last refresh (new sectors or territories, a new
column prod has since populated), or someone needs fresh data. The job
refuses unless prod and staging are at the same migration level, which is
true right after a release.

**Dry run first if you're unsure.** It does everything except touch staging
(dump, obfuscate, verify, check the load), so it shows whether the real run
would go through:

```bash
gcloud run jobs execute f3-staging-refresh --project f3data --region us-central1 --wait --args=--dry-run
```

### What it does

1. Checks prod and staging are at the same migration level, and that prod
   isn't ahead of the code in the job's image.
2. Dumps prod's `public`, `auth`, `identity`, `drizzle`, `slackbot`, `audit` and
   `public_history` schemas with a read-only login. History table data is
   excluded; the audit helpers and empty history tables keep source triggers
   usable in the copy. Never `codex`, `regionpages` or `temp`: they hold PII
   nothing here classifies. `obfuscate-db`'s coverage checks skip `codex`, so
   drop that schema from any copy you scrub by hand: its admin emails and its
   submitters' names, emails and submission data would otherwise stay in place.
3. Restores the dump into a throwaway Postgres inside the job's container and
   deletes the dump. Raw prod data never leaves that container.
4. Obfuscates the copy (`obfuscate-db`), then runs the verification suite
   against it (`obfuscate-db:verify-target`); every check must pass. The
   obfuscator refuses a table **or column** nobody has reviewed (see
   [Review gate](#review-gate)).
5. Works out what to load: every table staging and the copy both have, except
   staging's own OAuth client registrations, which it keeps as they are (see
   below; loading the copy's broke admin login on 2026-09-24). Each table must
   have identical columns on both sides, and every foreign key between a kept
   table and a loaded one must be one the job can keep consistent. Up to
   here, staging is untouched.
6. Backs up staging's data, stashes staging's own API keys and Slack rows,
   empties the loaded tables and loads the obfuscated copy.
7. Puts back the API keys in the keep list
   (`tooling/scripts/src/staging-refresh.config.ts`; every other key is
   dropped) and staging's Slack data, resets sequences, validates every
   foreign key one at a time, and restarts the staging slackbot.
8. Prints a summary: row counts, kept and dropped keys, the Slack restore,
   the OAuth clients still on staging, foreign keys validated, timings.

### Reading the logs

The job's logs are routed to their own log bucket, `f3-staging-refresh`
(kept 30 days), which is all a runner can read: no other job's or app's
logs. From a terminal:

```bash
gcloud logging read 'resource.labels.job_name="f3-staging-refresh"' \
  --project f3data --bucket f3-staging-refresh --location global --view _AllLogs \
  --freshness 1d --order asc --format 'value(textPayload)'
```

In the Console: Logs Explorer in project `f3data`, **Refine scope** →
**Log view** → `f3-staging-refresh` / `_AllLogs`. The console link that
`gcloud run jobs execute` prints opens the project's default scope, which a
runner may not be able to read. Only runs after the bucket's sink was
created (by `setup.sh`) are in the bucket.

Each step starts with `== N/12`. The last line says how it ended:

| Last line                                            | Meaning                                                                                        |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `STAGING REFRESH: OK`                                | Done.                                                                                          |
| `STAGING REFRESH DRY RUN: OK`                        | The dry run found nothing that would stop a real run.                                          |
| `STAGING REFRESH FAILED — staging was not changed.`  | It stopped before touching staging. The reason is just above (`!! STOPPED: …`).                |
| `STAGING REFRESH FAILED — staging was rolled back …` | The load failed and staging was put back exactly as it was, keys and Slack included.           |
| `STAGING REFRESH FINISHED WITH PROBLEMS`             | Staging has the new data, but something listed needs a look (e.g. an FK that didn't validate). |
| `ROLLBACK FAILED`                                    | The rare bad case: see below.                                                                  |

The logs never contain row data: counts, table and key names only.

### If it fails

You don't need to clean anything up: either staging wasn't touched, or the
job rolled it back. Common reasons it stops:

| `!! STOPPED:` says                                                         | Do this                                                                                                                                                                                         |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `migration gate: prod is at … but staging is at …`                         | Wait until prod and staging run the same release, then run it again.                                                                                                                            |
| `… migration(s) this build's … _journal.json doesn't know`                 | The job's image is older than prod. Anyone with write access to the repo runs [Rebuild the image](#rebuild-the-image-after-a-prod-migration), then runs it again.                               |
| `permission denied` from `pg_dump`                                         | [Check refresh access](#check-refresh-access). Stop before retrying.                                                                                                                            |
| `obfuscate-db failed` with `column(s) nobody has reviewed for PII`         | A migration added a column without classifying it. That needs a code change (see [Review gate](#review-gate)), then a new image.                                                                |
| `copy and staging tables differ`                                           | Prod and staging have different columns on a table. Usually the same fix as the migration gate: wait for both to run the same release.                                                          |
| `more than one staging API key is named …` / `owner isn't in prod's users` | Fix the key on staging (or the keep list in `staging-refresh.config.ts`) and run again.                                                                                                         |
| `another staging refresh is running`                                       | Someone else started one. Wait for it.                                                                                                                                                          |
| `staging already has schema refresh_keep`                                  | An earlier run's rollback didn't finish. See below.                                                                                                                                             |
| `the job's login doesn't own …`                                            | [Check refresh access](#check-refresh-access). Stop before retrying.                                                                                                                            |
| `system triggers are left on …`                                            | A `DEFERRABLE` unique/exclusion constraint leaves a system trigger the job can't disable. Make it `NOT DEFERRABLE` on staging, or have `dropFksAndTruncate` drop and re-add it, then run again. |
| `trigger(s) not in the default enabled state`                              | Someone disabled a trigger on staging (or set it to `REPLICA` / `ALWAYS`). Set it back or drop it, then run again.                                                                              |

**`ROLLBACK FAILED`** means the load failed and putting staging back failed
too (e.g. staging was unreachable), three times. Staging's loaded tables may
be empty, but its own API keys, Slack rows and foreign-key definitions are
safe in the `refresh_keep` / `refresh_keep_slack` / `refresh_keep_fks`
schemas on staging. Load a fresh copy and put them back with:

```bash
gcloud run jobs execute f3-staging-refresh --project f3data --region us-central1 --wait --args=--reuse-existing-stash
```

If that load fails too, its rollback puts staging back as the run found it,
with the `refresh_keep` / `refresh_keep_slack` stash restored exactly (it
may be the only copy of staging's keys), so the same command can be run
again. A normal run keeps refusing until a recovery succeeds.

The staging slackbot restart is best-effort: if the job may not restart it,
the summary prints the `gcloud run services update …` command for someone
with access to `f3-slackbot-staging`.

### Setting it up (once)

`tooling/scripts/staging-refresh/setup.sh`, run by an Owner of `f3data` with
the `spuds` DB logins, creates everything and is safe to re-run. Name who may
run the refresh in the environment (kept out of this public repo):

```bash
STAGING_REFRESH_RUNNERS="user:<operator>@<domain> user:<other>@<domain>" \
  bash tooling/scripts/staging-refresh/setup.sh
```

It creates:

- service account `staging-refresh@f3data.iam.gserviceaccount.com`;
- DB login `staging_refresh`: on prod a plain read-only role
  (`prod-login.sql`: SELECT on `public`/`auth`/`identity`/`drizzle`/`slackbot`/`public_history`,
  USAGE on those schemas and `audit`, member of nothing,
  `default_transaction_read_only`), on staging a member of the roles
  that own staging's tables (`staging-login.sql`); passwords in Secret Manager
  (`staging-refresh-prod-db-password`, `staging-refresh-staging-db-password`);
- the job (`tooling/scripts/Dockerfile.staging-refresh`, built with Cloud
  Build into `cloud-run-builds`): 32Gi / 8 CPU (the copy lives in the
  container's in-memory filesystem), 3h timeout, no retries, Cloud SQL
  sockets for both instances;
- execute rights on the job (with `--args`, for `--dry-run`) for the
  members in `STAGING_REFRESH_RUNNERS`, and read access to the job's logs
  only: log bucket `f3-staging-refresh` (30 days), filled by log sink
  `f3-staging-refresh` with
  `resource.type="cloud_run_job" AND resource.labels.job_name="f3-staging-refresh"`,
  and `roles/logging.viewAccessor` conditioned on that bucket's `_AllLogs`
  view. It also removes what its first version made instead: a view on
  `_Default` that showed every Cloud Run job's logs, and its bindings;
- write access for the service account to `dev-snapshots/` in the public
  `f3-public-images` bucket and nowhere else in it: the custom role
  `roles/storage.objectUser` (its create and delete cover overwriting the
  fixed snapshot path), bound on the bucket with the condition
  `resource.name.startsWith("projects/_/buckets/f3-public-images/objects/dev-snapshots/")`.
  The script stops if the bucket doesn't use uniform bucket-level access (the
  condition needs it) and never changes the bucket's settings. The binding
  needs `storage.buckets.setIamPolicy` on the bucket; if the person running
  setup lacks it, the script prints the one
  `gcloud storage buckets add-iam-policy-binding` command for someone who has it.

`setup.sh --image-only` rebuilds and redeploys only the image, for an Owner
working from a local checkout. It prints the one permission it can't grant:
restarting the slackbot in `f3-slackbot-staging`.

The full setup also lets the
[Rebuild Staging refresh image](../.github/workflows/rebuild-staging-refresh.yml)
workflow do its one job. It creates the service account
`staging-refresh-deploy@f3data.iam.gserviceaccount.com`, which may push to the
`cloud-run-builds` repository (`roles/artifactregistry.writer`; the repository
holds other images too, which their deploys pin by digest), update only this
job (`roles/run.developer` on the job) and act as the job's service account.
GitHub Actions may act as it only through its own workload identity pool,
`staging-refresh-gh`, whose one provider (`github-main`) accepts only tokens
from `refs/heads/main` in this repo's `staging-refresh` environment. A run
from a branch or a tag can't sign in, even with an edited copy of the
workflow. The full setup also grants that trust only while the environment
exists and allows `main` alone (GitHub creates a missing environment,
unprotected, the first time a job names it), checked with `gh`. Without it,
it withholds the trust and warns; with a loosened policy, a re-run takes the
trust back.

Order, once: a repo admin applies [`infra/github`](../infra/github/main.tf),
which declares the GitHub environment `staging-refresh` with deployment
branches `main` only and no required reviewers. Then an Owner
runs the full setup. The workflow names the provider and account itself (not
through variables, which would fall back to the organization-level ones), so
there is nothing to set in GitHub after that.

### Rebuild the image after a prod migration

The job refuses to run while prod has a migration its image doesn't know
(`… migration(s) this build's … _journal.json doesn't know`), so rebuild it
after every prod migration. `pnpm db:migrate:prod` starts it for you when it
applies one, with your own `gh` login, and prints the link to the workflow's
runs. If it can't start it, it prints why and the command instead. Anyone
with write access to the repo can run it, with no Google Cloud access:

```bash
gh workflow run rebuild-staging-refresh.yml -R F3-Nation/f3-nation --ref main
```

(or Actions > **Rebuild Staging refresh image** > Run workflow, on `main`). It
waits for CI on main's newest commit, builds the image from it, and points the job
at it; nothing else about the job changes. It can only build `main`: the
credentials go only to the `staging-refresh` environment, which only `main`
may use.

The workflow waits for the CI checks named in its `ci-gate` job (the deploy
gate's required checks plus `obfuscate-db-verify`) on that commit, and fails,
leaving the job's image as it was, if anything under `packages/db/drizzle` or
`tooling/scripts` changes on main while it runs (a new migration, for instance).
Run it again then.

### Check refresh access

Check after every Production migration, even if the SQL looks harmless.
Reserve full setup for initial provisioning or a confirmed configuration gap:
it can also change IAM and the job. Never run a refresh to test a grant.

1. Use the [migration proxies](db-migrations.md#deploying-migrations) and
   your own read-only services. Confirm the targets are `f3_prod` and
   `f3_staging`, respectively. From the repository root:

   ```bash
   psql "service=prod" -X -v ON_ERROR_STOP=1 -c 'BEGIN READ ONLY' -f packages/db/refresh-access-prod.sql -c COMMIT
   psql "service=staging" -X -v ON_ERROR_STOP=1 -c 'BEGIN READ ONLY' -f packages/db/refresh-access-staging.sql -c COMMIT
   ```

2. Both queries must succeed. Zero rows on both means no grants to change.
   Production requires public, auth and drizzle. It checks schema USAGE and table and sequence SELECT, including
   history tables. Stop for elevated role attributes, memberships, database
   CREATE or write access in the dump schemas. On Staging, stop for elevated
   role attributes or membership in privileged or system roles. Ordinary
   owner-role memberships are expected. Staging checks database
   CREATE, schema USAGE, access to the migration journal and inherited
   ownership across the load schemas and on external tables whose foreign
   keys the loader must drop. Recreating those constraints requires schema
   USAGE and REFERENCES on every referenced column, not parent ownership.
   Compare ownership findings with the actual
   load set: a preserved table may not need trigger changes. Stop for a
   missing, disabled or password-expired login, row security, column grants or ownership
   review. A table-level REVOKE can remove existing column privileges,
   so a partial column grant requires a tailored rollback. Never grant owner
   membership, transfer ownership or bypass row security as a shortcut.
   A missing login is a provisioning gap, not a grant request. For a
   required table without effective ownership, ask the Staging database
   administrator to confirm the owner and approve the scope of any role
   membership. Review all rights that role conveys, not just this table.
   If the intended owner role is missing from the login, this is a confirmed
   Staging provisioning gap. For external referencing tables, do not use
   the provisioning script: it does not verify them. Require a separately
   reviewed repair that verifies the affected table before commit and
   preserves prior access. Only for eligible owners of load tables that
   the script verifies, the administrator can review and apply the
   Staging-only provisioning script (`tooling/scripts/staging-refresh/staging-login.sql`)
   with its existing secret inputs after checking every membership it would
   grant. Stop if the owner is excluded or the broader grants are not
   approved. Before running the script, save the login's existing role
   memberships and database CREATE access. Configure a separate
   `staging-admin` service for the authorized administrator pointing to
   `f3_staging` through the Staging proxy on 127.0.0.1:5482. Run
   `psql "service=staging-admin" -X --single-transaction -v ON_ERROR_STOP=1 -f tooling/scripts/staging-refresh/staging-login.sql`
   on the verified Staging connection so a failed ownership check rolls
   back every grant. Save inverse statements only for access the script
   added. Recheck both reports. An ownership gap alone does not require
   full setup or changes to IAM or the job.
3. Save each gap, object owner (`grantor`), current role and prior ACL
   privately. Inspect schema, relation and database grants with `\dn+`,
   `\dp` and `\l+` in psql. A blank repair means the session cannot
   perform the repair or a grant alone cannot fix it. Stop and report
   the object and requirement to its owner. A cloud project role does
   not confer database authority.
4. For an approved privilege gap, have the owner or an existing role with
   the exact grant option repeat the read-only query in that role. Review
   each proposed `repair` and matching `undo` before any write. For example,
   a missing table read produces `GRANT SELECT ON TABLE public.example TO staging_refresh;`
   paired with `REVOKE SELECT ON TABLE public.example FROM staging_refresh;`.
   Keep Production read-only for the refresh login. Do not grant writes,
   sequence USAGE, audit execution, default privileges or blanket access.
5. Apply only still-missing, approved statements through a reviewed database
   script in `packages/db`, in a transaction on the verified target. Recheck
   before committing; roll back on warnings, drift or remaining gaps. Save
   only the pairs actually applied. Repeat both checks after commit. To undo,
   use the same grantor and those inverses in reverse order after checking
   for intervening changes. Stop on drift; compare ACLs and effective access
   to the original record. Never revoke a pre-existing grant.

**Image verification is independent.** Before migrating, record the image
and execution history; repeat after the [rebuild](#rebuild-the-image-after-a-prod-migration):

```bash
gcloud run jobs describe f3-staging-refresh --project f3data --region us-central1 \
  --format='yaml(spec.template.spec.template.spec.containers[0].image,status.executionCount,status.latestCreatedExecution)'
```

If the job shows a tag, identify the successful Cloud Build that supplied
that exact tag for this deployment and save its pushed digest. A tag can
move; its current target alone is not evidence. Stop if uncertain.

Keep the full previous `image@sha256:…` for rollback. Stop if missing or
an execution is active. Confirm the deployed digest matches the workflow's
push and neither execution count nor latest execution changed. If rollback
is approved, a job administrator uses `gcloud run jobs update f3-staging-refresh --project f3data --region us-central1 --image "$PREVIOUS_IMAGE"`
with the saved digest, then verifies it and the execution history again.
An older image may not know the migration. Do not run the job without a
separate decision.

Row-level security is different: neither the full setup nor a policy fixes it.
If a migration enables it (`ENABLE ROW LEVEL SECURITY`) on a table the refresh
reads, the refresh stops: `pg_dump` runs without `--enable-row-security`, so a
login that neither owns the table nor bypasses RLS can't dump it. That needs a
change to the refresh first (dump with `--enable-row-security`, plus a policy
that lets the read-only login read every row), shipped before the migration.

The job's command is `pnpm -F @acme/scripts staging-refresh`
(`tooling/scripts/src/staging-refresh.ts`), which also runs outside Cloud Run
given `PROD_DATABASE_URL`, `STAGING_DATABASE_URL`, an empty
`INTERMEDIATE_DATABASE_URL`, `OBFUSCATION_SALT` and pg_dump/pg_restore 18:

```bash
pnpm -F @acme/scripts staging-refresh -- --allow-staging-db f3_staging --dry-run
pnpm -F @acme/scripts staging-refresh -- --allow-staging-db f3_staging --yes
```

## Developer snapshot (`--snapshot-only`)

The same job also produces the sanitized Prod snapshot that developers load
locally. It never touches staging:

```bash
gcloud run jobs execute f3-staging-refresh --project f3data --region us-central1 --wait --args=--snapshot-only
```

It runs the refresh's dump, restore, and obfuscate-and-verify steps
unchanged (the preflight is cut down, below), then cuts the snapshot from
that same obfuscated, verified copy. It has no obfuscation rules or Prod
login of its own. The steps match the job log's `1/6` to `6/6`:

1. **Preflight.** Only the migration check differs: Prod must not be ahead
   of the code in the job's image. The pg tool versions and the prod/copy
   guards are kept, and there is no prod = staging gate or staging lock,
   since nothing is loaded anywhere. The entrypoint builds no staging URL,
   and the snapshot code never opens a staging connection.
2. **Dump Prod**, as for a refresh.
3. **Restore it into the throwaway copy**, as for a refresh.
4. **Obfuscate and verify the copy** with
   `--email-sink dev.staging-email-sink@f3nation.local`, so every fake address
   is on a domain that can't receive mail. verify-target must pass 100%.
5. **Trim the copy in place**, in one transaction. Only `SNAPSHOT_TABLES`
   (`tooling/scripts/src/staging-refresh.config.ts`) are kept, and every
   other table in `public`, `auth`, `identity`, `slackbot` and `public_history` is
   emptied. The trim refuses if a kept table has a foreign key into an
   emptied one. Private event series (and series under them) and private
   event instances (and instances of a private series) are deleted with
   their link rows. `event_instances` keeps only `start_date` inside
   `SNAPSHOT_WINDOW` (days before and after the export date), with their
   link rows. `attendance` is a link row too, so it keeps only rows on a
   kept instance; `achievements_x_users` is not windowed. `preblast`, `backblast`,
   `preblast_rich` and `backblast_rich` are set to NULL; `pax_count` and
   `fng_count` are kept. `users.meta`, `attendance.meta` and
   `achievements_x_users.meta` are set to NULL: the obfuscator only scrubs
   emails and phones in the first two and copies award rows untouched, and
   the rest is free text. Before trimming, the job refuses if a kept table
   has a column that isn't in `obfuscate-db.columns.txt`.
6. **Leak scan, package and publish.**
   - verify-target runs again on the trimmed copy, so the scan covers
     exactly what will be published. It fails on any email-shaped string
     other than `dev.staging-email-sink+<tag>@f3nation.local`, any phone
     number that isn't one of the obfuscator's `555-` fakes, and any Slack
     mention (`<@U…>` / `<@W…>`) whose id isn't an obfuscator `Uf3…` id.
   - Every table in `SNAPSHOT_REQUIRED_TABLES` must have rows, so an empty
     copy can't replace a good snapshot.
   - If either check fails, nothing is built or uploaded. Otherwise a
     `pg_dump --data-only --format=custom` of the kept tables, plus
     `manifest.json`, goes into one uncompressed tar:
     `gs://f3-public-images/dev-snapshots/f3-dev-snapshot.tar`. Each run
     overwrites it, with `Cache-Control: no-cache`. The manifest holds
     `formatVersion`, `exportedAt`, the newest migration Prod had applied
     (`migration.tag`), the `event_instances` window, and the row count and
     column names of every table.

The run ends with `DEV SNAPSHOT: OK` or `DEV SNAPSHOT FAILED — nothing was
published; staging was not touched.`, followed by a temp-file cleanup line.
As for a refresh, the logs hold counts, never row data.

### Publishing a snapshot

The job has no schedule: a maintainer runs the command above when a fresh
snapshot is wanted. Publishing is a hand-run sequence for whoever runs
production operations:

1. Run the full setup first if the job's service account doesn't have the
   `dev-snapshots/` write access yet. Then, if a Production release added a
   migration, make sure the image is current
   ([Rebuild the image](#rebuild-the-image-after-a-prod-migration)).
2. Execute the job with `--args=--snapshot-only` and confirm the execution's
   logs contain `DEV SNAPSHOT: OK`.

From the moment the job uploads the tar, `pnpm db:load:snapshot` and new
`preview-snapshot` builds use it. A preview already deployed keeps the
snapshot baked into its database image until it's rebuilt.

The scoped-access check (a write outside `dev-snapshots/` is refused) was
done once when the grant was first applied, and is recorded on the pull
request that added it.

**Publishing is public.** The job writes straight to a world-readable
bucket, and the URL is in this public repo, so the tar is downloadable from
the moment the job uploads it, before it prints `DEV SNAPSHOT: OK`. The
leak scan, which runs before the upload, is
the only privacy check. If it was wrong, delete the object right away
(`gcloud storage rm`, as a bucket admin) and fix the cause before publishing
again. If the bucket has object versioning on,
earlier generations stay readable by generation number until they are
deleted.

The grant includes delete so a run can replace the previous snapshot. An IAM condition constrains the object name, not how the client
writes it, so the service account could delete any object under
`dev-snapshots/` outside the job's flow. That prefix holds nothing else and
the snapshot is regenerated on demand, so the exposure is accepted. Never
widen the grant beyond that prefix.

Anyone who can act as the service account can publish arbitrary content
to that URL, which developers then restore into their local databases:
members of `STAGING_REFRESH_RUNNERS` (the IAM members passed to
`setup.sh`, see [How to refresh staging](#how-to-refresh-staging); job overrides can set the command's
environment and arguments), whoever can push the job's image, and anyone
with token-creator rights on the service account. Keep those groups small.
The tar carries no signature, so the loader treats it as untrusted: it
checks the restore script built from the dump line by line and refuses
anything but rows for the manifest's own tables and columns, so a crafted
tar can fill a local database with bad rows but can't run other SQL.

Outside Cloud Run the snapshot is never uploaded. Pass an absolute
`--snapshot-out <file>` to write it locally instead:

```bash
pnpm -F @acme/scripts staging-refresh -- --snapshot-only --snapshot-out /tmp/f3-dev-snapshot.tar
```

That file is not uploaded. Load it with
`pnpm db:load:snapshot --file /tmp/f3-dev-snapshot.tar`.

`--snapshot-only` refuses `--yes`, `--dry-run`, `--reuse-existing-stash`,
`--skip-slackbot-restart` and `--allow-staging-db`, and a refresh refuses
`--snapshot-out`. Adding a table to
`SNAPSHOT_TABLES` publishes it to a public bucket, so review it as a PII
decision.

## Pipeline design

```text
 ┌───────────┐  pg_dump   ┌──────────────────────────┐  pg_dump   ┌────────────────┐
 │  f3data   │ ─────────► │  intermediate instance    │ ─────────► │ f3data-nonprod │
 │  (prod)   │  (export)  │  (locked-down, ephemeral) │  (load)    │   (staging)    │
 └───────────┘            │  obfuscate-db.ts runs     │            └────────────────┘
                          │  HERE, never on prod      │
                          └──────────────────────────┘
```

The job automates exactly this; the notes below are why each step is the way
it is, learned on the hand-run refreshes.

1. **Export**: `pg_dump` the prod database (`f3data`). The dump itself is
   prod-classified data — treat it like production. The job keeps it inside
   its container and deletes it as soon as it is restored.
2. **Obfuscate on an intermediate instance** — never in place on prod, and
   never directly on staging (a failed half-run must not leave un-obfuscated
   PII in a lower environment). The job uses a throwaway Postgres 18 inside
   its own container (citext and the `auth`/`drizzle` schemas created first;
   `already exists` errors from the restore are expected). The copy must not
   be _ahead_ of the code that classifies it: the job compares prod's applied
   migrations with the image's `packages/db/drizzle/meta/_journal.json`.
   Non-object user metadata aborts sanitization and identifies only the user
   row id. Discard any copy from a failed sanitization run; it can still contain
   credentials or PII. Correct the source data through an authorized process
   and start again from a fresh copy before loading or distributing it.
3. **Load** the _obfuscated_ copy into `f3data-nonprod`. Learned on the
   first real run (2026-09-22):
   - **Match staging's migration level**, not the repo's. Staging's
     `drizzle.__drizzle_migrations_<db>` says where it is; obfuscate the copy
     at that level and do not migrate it further.
   - **Dump only the reviewed schemas from prod:** `public`, `auth`,
     `identity`, `drizzle`, `slackbot`, `audit` and `public_history`. Exclude all
     `public_history` table data while retaining audit helpers, history
     definitions and source triggers. Prod also has `codex`, `regionpages`
     and `temp`; their PII is not classified here.
   - **Load data only** from `public`, `auth`, `identity` and `slackbot` into staging's
     existing tables. Its existing audit history stays there; the load runs
     with triggers disabled, so the capture triggers don't record the loaded
     rows (one history row per loaded row took a full load past the job's 3h
     timeout on 2026-10-20). Its schemas belong
     to several roles (`dev_generic`, `tackle`, `app_auth`) whose grants the
     other apps need; a drop-and-restore loses them. Skip any prod table
     staging doesn't have.
   - **Leave staging's OAuth client registrations alone** (`PRESERVED_TABLES`
     in `tooling/scripts/src/staging-refresh.config.ts`). Staging registers
     its own clients (`f3-admin-staging`, `f3-me-staging`); loading the
     copy's revoked rows broke admin login on 2026-09-24. Both generations
     are kept: the legacy `auth.oauth_clients` / `auth.oauth_client`, and
     each Better Auth set as a unit: `auth.better_auth_oauth_client`,
     `auth.better_auth_oauth_resource` and
     `auth.better_auth_oauth_client_resource`, which points at both, and the
     OpenID Connect provider's `identity.oauth_client`,
     `identity.oauth_resource` and `identity.oauth_client_resource`. The
     token, consent and assertion tables that point at clients are loaded
     from the copy, where the obfuscator empties them; the job refuses to
     load if one isn't empty.
   - **Fix kept rows that point at loaded ones.** A staging client's
     `better_auth_oauth_client.user_id` (or `identity.oauth_client.user_id`)
     names a staging user the copy doesn't
     have. After the load the job sets it NULL (what the FK's own `ON DELETE
SET NULL` would do; the summary gives the count) and keeps the old
     value in `refresh_keep_fks` so a rollback can put it back. Kept tables
     are never truncated. An FK from a kept table into a loaded one that
     isn't a single nullable `ON DELETE SET NULL` column is refused at plan
     time, and the verify harness checks the preserve list against the
     schema at head on every PR.
   - **Back up staging's data first** (`pg_dump -Fc -a` of the tables about
     to be loaded): the job restores it automatically if anything fails
     after the truncate.
   - **Stash staging's own API keys and Slack data first**, or every service
     key (the map's `F3_MAP_API_KEY`, the slackbot's, the auth app's) is gone
     and the map serves 401s, and the staging slackbot's workspace (App
     Pioneers) loses its install. Prod's Slack tables are never loaded: the
     obfuscator empties them. `staging-slack` also stashes staging's
     F3versary delivery runs (`slackbot` schema, not their pages); empty the
     runs and pages, `slackbot.backblast_cross_posts` and
     `slackbot.q_lineup_posts` with the Slack tables during the load, since
     their FKs reference `slack_spaces`, `orgs` and `event_instances`. The
     values never leave the database:

     ```bash
     pnpm -F @acme/scripts staging-api-keys -- --allow-db <staging-db-name> --stash
     pnpm -F @acme/scripts staging-slack -- --allow-db <staging-db-name> --stash
     ```

   - **Drop the foreign keys around the load** (`orgs` and `events` have
     circular FKs, and the Cloud SQL roles can't disable FK triggers). Save
     them with `pg_get_constraintdef`, truncate, then `pg_restore` with
     `--data-only`, `--disable-triggers` and
     `PGOPTIONS='-c app.disable_ao_count_trigger=true'`. Disabling triggers
     needs the job's login to own, through a role, every loaded table, and
     with the FKs gone there must be no system triggers left. The job refuses
     before the truncate if either isn't true, or if a trigger isn't in the
     default enabled state (the load re-enables all of them). App writes to
     the loaded tables block until the load commits. A `lock_timeout` can't
     guard that: every pg_restore archive starts with `SET lock_timeout = 0`,
     which overrides `PGOPTIONS`. Then re-add
     the FKs `NOT VALID` and `VALIDATE CONSTRAINT` one at a time. Re-adding
     them validated in one transaction took over an hour and lost its
     connection. (A shell loop around `docker run -i` once validated 1 of 74:
     the container ate the loop's input. The job checks validated == total.)
   - **Reset every serial/identity sequence** to `max(id)` and `ANALYZE`
     only the loaded tables (a bare `ANALYZE` spews permission warnings on
     the system catalogs).
   - After the load, put back **only the service keys**, named with one
     `--keep` each. Every other stashed key (ad-hoc test keys, anything with
     nation admin that nobody owns up to) is dropped, so it doesn't outlive
     the refresh. `--restore` without `--keep` lists the stashed keys (names,
     owners, grant counts, never values) and changes nothing. Names aren't
     unique: a `--keep` name that matches more than one stashed key is
     refused, so pick the right one with `--keep-id <id>` from that list.
     Each kept key keeps its owner id (ids carry over from prod);
     `--owner-email` re-owns them all if an owner is gone:

     ```bash
     pnpm -F @acme/scripts staging-api-keys -- --allow-db <staging-db-name> --restore \
       --keep "<map key name>" --keep "<slackbot key name>" --keep "<auth key name>"
     ```

   - Then put staging's Slack data back. An id only means the same row
     across a refresh if the row behind it is the same, so a workspace's org
     link (and an F3versary run) comes back only when the loaded org with
     that id still has the same name and type; anything else is listed to
     relink by hand. Every Slack member comes back unlinked (`user_id` NULL)
     with the profile the staging slackbot writes (sink email, placeholder
     name, no avatar, no Strava link or metadata): a stashed `user_id` can belong to a different person
     in the loaded copy, and a real profile synced before the slackbot's non-prod privacy
     change must not survive. The slackbot creates a fresh synthetic user for
     each member on their next action. F3versary runs come back without
     their pages, which hold the announcement text and name members (real
     names, if posted before the privacy change); a run that was still
     delivering comes back `abandoned`. The bot only reads a run's pages
     while it is `planned` and skips a day that already has any other run,
     so the restored runs stop it re-announcing those days and nothing
     stashed can be posted. **Restart the staging slackbot afterwards** so
     it drops its cached links:

     ```bash
     pnpm -F @acme/scripts staging-slack -- --allow-db <staging-db-name> --restore
     ```

     The Slack step is its own script so it can be deleted outright when F3
     moves off Slack.

4. **Sign in as anyone.** Every address is rewritten onto one shared
   Google Group, `dev.staging-email-sink@f3nation.com`, plus-addressed
   per row: a user's email is `dev.staging-email-sink+<users.id>@f3nation.com`.
   Sign in to staging with any user's id-based address (e.g. `+4` for user 4) and the code lands in the group. Staging's system email (map change
   requests, region notifications) reaches the group too, so it can be
   audited end to end. No accounts are fabricated, so there is nothing to
   drift when orgs change. `--email-sink` points it at a different group.

5. **Destroy** the intermediate instance and both the raw and intermediate
   dumps. Only the obfuscated dump may outlive the run.

The seed for per-PR preview databases (`.github/workflows/preview-env.yml`)
is the synthetic local seed (`packages/db/src/local-seed.ts`). A PR that also
carries the `preview-snapshot` label gets this pipeline's published snapshot
instead, trimmed by `.github/preview/trim-snapshot.sql`, with the local seed
added on top.

## Running the obfuscator by hand

```bash
# Dry run — reports what would change, writes nothing
OBFUSCATION_SALT=... DATABASE_URL=postgresql://... pnpm -F @acme/scripts obfuscate-db -- \
  --allow-db f3data_copy --i-understand-this-rewrites-data --dry-run

# Real run
OBFUSCATION_SALT=... DATABASE_URL=postgresql://... pnpm -F @acme/scripts obfuscate-db -- \
  --allow-db f3data_copy --i-understand-this-rewrites-data
```

`OBFUSCATION_SALT` is required and must be a long, random secret stored in the
prod secret manager — never committed to source. This repo is public; a
committed salt would let anyone rebuild a rainbow table over candidate
emails/phones/names and reverse a "fake" value back to the real input.

### Double-flag safety design (belt and suspenders)

The script refuses to write anything unless **both** flags are present:

| Guard                                                                                                                                                                                     | What it protects against                                                                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--allow-db <name>` must exactly match the database name in `DATABASE_URL` **and** the server-reported `current_database()`                                                               | Pointing the script at the wrong database (e.g. a stale `DATABASE_URL` in a shell or `.env` aimed at prod). The operator has to name the intended target explicitly. |
| `--i-understand-this-rewrites-data`                                                                                                                                                       | Muscle-memory / copy-paste runs. There is no way to run destructively without typing an explicit acknowledgement.                                                    |
| The exact production database name (`f3data`) or any name with `prod`/`production` as a `-`/`_`-delimited token (e.g. `f3_prod`, `prod-copy`; not `f3data-nonprod`) is **always refused** | Even a fully-flagged run cannot execute against anything named like production. Obfuscate a copy, never the source.                                                  |
| `--dry-run`                                                                                                                                                                               | Full report of tables/columns/row counts with zero writes — run this first, always.                                                                                  |

`--preserve-local-seed` additionally keeps the committed local dev fixtures
(`*@f3local.dev` users, `local-*` API keys, `*-local` OAuth clients) intact so
a sandbox database stays usable for local login after obfuscation. It is
**not** used for the staging refresh — prod has no such rows.

### Determinism

Users are rebuilt from their id; everything else is derived from
`sha256(salt + input)` with the required `OBFUSCATION_SALT` secret, so:

- a user's email maps to the same fake **everywhere**: in `users.email`,
  `update_requests.submitted_by`, and inside a JSON `meta` blob it becomes
  `dev.staging-email-sink+<users.id>@f3nation.com`, preserving
  relational/analytical consistency;
- repeated refreshes are diff-friendly (same prod value → same staging value
  across runs, as long as the salt doesn't change).

Formats (sink = `dev.staging-email-sink@f3nation.com`):

| Value                                                                            | Becomes                                                                 |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `users.f3_name` / `first_name` / `last_name`                                     | `F3 <id>` / `First <id>` / `Last <id>` (nulls stay null)                |
| a user's email, anywhere                                                         | `sink+<users.id>`                                                       |
| a non-user email on a row (org, location, event, event instance, update request) | `sink+<table>-<row id>`, e.g. `+org-12`, `+event-34`, `+request-<uuid>` |
| a non-user email in free text                                                    | `sink+ext-<hash8>`                                                      |
| other names (hospital names)                                                     | `F3 User <hash6>`                                                       |

Phones → `555-<hash3>-<hash4>`, Slack IDs in free text →
`Uf3<hash8>` in lowercase hex (lengthened on collision). Real Slack IDs are
uppercase only, so a fake can never be mistaken for one: the verify suite
counts every uppercase-form mention as a leak. Free-text contact/emergency fields are
nulled. Prose (backblasts, preblasts, descriptions) is replaced with
deterministic lorem ipsum. Other JSON/meta and free-text columns are scrubbed
of email-shaped strings and phone numbers by regex, replaced with the same
deterministic fakes.

## PII inventory

Classification legend — **OBFUSCATE**: deterministic fake; **SCRUB**: regex
replacement of email-shaped strings, phone numbers (a 3-3-4 digit run with
separators, e.g. `(704) 555-1234`; bare digit runs such as Slack timestamps are
left alone) **and Slack mention syntax** with deterministic fakes; **REPLACE (lorem)**: the whole value replaced with
deterministic lorem ipsum (below); **NULL OUT**: set to NULL; **TRUNCATE/DELETE**: rows
removed (secrets don't belong in staging); **REWRITE**: not PII, but a prod
URL repointed at its staging equivalent; **KEEP**: non-PII, left untouched.

> **Why prose is REPLACED, not scrubbed.** SCRUB is regex-based: it removes
> email-shaped strings and Slack mentions (`<@U…>`, the pipe form
> `<@U…|display name>`, enterprise-grid `W…` ids) but not names written as
> plain words. The slackbot writes exactly that: a `backblast` body is
> assembled as `Q: {q_name} … PAX: {pax_names} …` from `users.f3_name`
> (`apps/slackbot/features/backblast.py`), and with `attendance.user_id`
> preserved the fake↔real mapping would be joinable by anyone reading it. So
> the prose columns (`obfuscate-db.lorem.ts`, `PROSE_COLUMNS`) are replaced
> outright with lorem ipsum: about the same length, the same line breaks and
> blank lines, NULL and empty left as they are, and deterministic (seeded from
> the salted hash of table, row and column), so refreshes are stable.
> verify-target fails if any word in those columns is outside the lorem
> vocabulary, or a mention or link element survives in the Block Kit ones.
> SCRUB still covers the other free text (`meta`, websites, instance names,
> position/achievement descriptions), where names aren't expected; read
> those rows as "de-identified for emails, phone numbers and Slack ids".
> verify-target sweeps every text/json column for all three.

### `public` schema

| Table                                                                                                                      | Column(s)                                                                         | Classification             | Notes                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`                                                                                                                    | `email`                                                                           | OBFUSCATE (email)          | Unique; deterministic hash keeps FKs-by-email consistent                                                                                                                                                                                                                                                                                                                    |
| `users`                                                                                                                    | `f3_name`, `first_name`, `last_name`                                              | OBFUSCATE (name)           |                                                                                                                                                                                                                                                                                                                                                                             |
| `users`                                                                                                                    | `phone`                                                                           | OBFUSCATE (phone)          |                                                                                                                                                                                                                                                                                                                                                                             |
| `users`                                                                                                                    | `avatar_url`                                                                      | NULL OUT                   | Personal photo URL                                                                                                                                                                                                                                                                                                                                                          |
| `users`                                                                                                                    | `emergency_contact`, `emergency_phone`, `emergency_notes`                         | NULL OUT                   | Highly sensitive free text                                                                                                                                                                                                                                                                                                                                                  |
| `users`                                                                                                                    | `meta` (json)                                                                     | SCRUB                      | Remove every top-level `strava_*` key, then apply normal text scrubbing; also applies to preserved local fixtures.                                                                                                                                                                                                                                                          |
| `users`                                                                                                                    | `email_verified`, `is_email_verified`, `status`, `home_region_id`, ids/timestamps | KEEP                       |                                                                                                                                                                                                                                                                                                                                                                             |
| `slack_spaces`, `slack_users`, `orgs_x_slack_spaces`                                                                       | all                                                                               | TRUNCATE                   | Not replicated: prod's workspaces are no use on staging, and the staging slackbot acts on what it finds. Staging restores its own rows, including renewal blocks (`bot_refresh_blocked_at` and `bot_refresh_error`), via `staging-slack`.                                                                                                                                   |
| `user_strava_credentials`                                                                                                  | all                                                                               | TRUNCATE                   | Strava connections never cross environment boundaries, including preserved local fixtures.                                                                                                                                                                                                                                                                                  |
| `account_merge_requests`, `account_merge_request_emails`, `retired_emails`                                                 | all                                                                               | TRUNCATE                   | Account merge requests and retired emails hold real addresses and code hashes. Staging starts with none, so no email is retired there.                                                                                                                                                                                                                                      |
| `user_preferences`                                                                                                         | all                                                                               | KEEP                       | User ids and yes/no choices, such as whether to be nudged about a home region. A preference that holds text needs its own rule. Staging loads the same user ids                                                                                                                                                                                                             |
| `reminder_deliveries`                                                                                                      | all                                                                               | KEEP                       | Ids, a reminder's name and when it was claimed or released                                                                                                                                                                                                                                                                                                                  |
| `backblast_dismissals`                                                                                                     | all                                                                               | KEEP                       | Event instance ids, which of two kinds of dismissal it is, and when it was saved                                                                                                                                                                                                                                                                                            |
| `orgs`                                                                                                                     | `email`                                                                           | OBFUSCATE (email)          | Region/AO contact inboxes are often personal                                                                                                                                                                                                                                                                                                                                |
| `orgs`                                                                                                                     | `phone`                                                                           | OBFUSCATE (phone)          |                                                                                                                                                                                                                                                                                                                                                                             |
| `orgs`                                                                                                                     | `description`                                                                     | REPLACE (lorem)            | Free text; names survive any regex. Deterministic lorem ipsum, see below                                                                                                                                                                                                                                                                                                    |
| `orgs`                                                                                                                     | `meta` (json)                                                                     | SCRUB                      |                                                                                                                                                                                                                                                                                                                                                                             |
| `orgs`                                                                                                                     | `website`                                                                         | SCRUB                      | Real-data finding (2026-07-10): "website" fields carry typed-in emails                                                                                                                                                                                                                                                                                                      |
| `orgs`                                                                                                                     | `twitter`, `facebook`, `instagram`, `logo_url`                                    | KEEP                       | Public org presence                                                                                                                                                                                                                                                                                                                                                         |
| `locations`                                                                                                                | `email`                                                                           | OBFUSCATE (email)          |                                                                                                                                                                                                                                                                                                                                                                             |
| `locations`                                                                                                                | `description`                                                                     | REPLACE (lorem)            |                                                                                                                                                                                                                                                                                                                                                                             |
| `locations`                                                                                                                | `meta` (json)                                                                     | SCRUB                      |                                                                                                                                                                                                                                                                                                                                                                             |
| `locations`                                                                                                                | address/lat/lon                                                                   | KEEP                       | Public workout locations                                                                                                                                                                                                                                                                                                                                                    |
| `locations`                                                                                                                | `last_annual_review`                                                              | KEEP                       | Review date, no PII                                                                                                                                                                                                                                                                                                                                                         |
| `locations`                                                                                                                | rows only private events use                                                      | DELETE                     | A location with at least one event (series or instance) where every event is private is likely a private residence. It's deleted and its references (`events`, `event_instances`, `update_requests`, `orgs.default_location_id`, all nullable) are set to NULL, so the private events stay without a location. Locations with no events, or with any public event, are kept |
| `events`                                                                                                                   | `email`                                                                           | OBFUSCATE (email)          | Event contact                                                                                                                                                                                                                                                                                                                                                               |
| `events`                                                                                                                   | `description`                                                                     | REPLACE (lorem)            |                                                                                                                                                                                                                                                                                                                                                                             |
| `events`                                                                                                                   | `meta` (json)                                                                     | SCRUB                      |                                                                                                                                                                                                                                                                                                                                                                             |
| `events`                                                                                                                   | `last_annual_review`                                                              | KEEP                       | Review date, no PII                                                                                                                                                                                                                                                                                                                                                         |
| `event_instances`                                                                                                          | `deactivated_by_series_end`, `series_slot_date`                                   | KEEP                       | Scheduling state for restoring workouts and reserving moved dates.                                                                                                                                                                                                                                                                                                          |
| `event_instances`                                                                                                          | `email`                                                                           | OBFUSCATE (email)          |                                                                                                                                                                                                                                                                                                                                                                             |
| `event_instances`                                                                                                          | `description`, `preblast`, `backblast`                                            | REPLACE (lorem)            | Free text authored by users; a backblast is `Q: {q_name} … PAX: {pax_names}`, so it names people                                                                                                                                                                                                                                                                            |
| `event_instances`                                                                                                          | `preblast_rich`, `backblast_rich`                                                 | REPLACE (lorem, Block Kit) | Slack Block Kit: every `text` / `alt_text` string becomes lorem; `user`, `usergroup`, `channel` and `link` elements become plain lorem text; block types, ids, styles and emoji are kept, then the usual SCRUB runs over the rest                                                                                                                                           |
| `event_instances`                                                                                                          | `meta` (json)                                                                     | SCRUB                      |                                                                                                                                                                                                                                                                                                                                                                             |
| `update_requests`                                                                                                          | `submitted_by`, `reviewed_by`                                                     | OBFUSCATE (email)          | Submitter/reviewer contact                                                                                                                                                                                                                                                                                                                                                  |
| `update_requests`                                                                                                          | `event_contact_email`, `location_contact_email`                                   | OBFUSCATE (email)          |                                                                                                                                                                                                                                                                                                                                                                             |
| `update_requests`                                                                                                          | `event_description`, `location_description`                                       | REPLACE (lorem)            |                                                                                                                                                                                                                                                                                                                                                                             |
| `update_requests`                                                                                                          | `ao_website`                                                                      | SCRUB                      | Website field carries typed-in emails (see `orgs.website`)                                                                                                                                                                                                                                                                                                                  |
| `update_requests`                                                                                                          | `event_meta`, `meta` (json)                                                       | SCRUB                      |                                                                                                                                                                                                                                                                                                                                                                             |
| `update_requests`                                                                                                          | `token`                                                                           | REGENERATE                 | Capability token mailed to submitters — new random UUID                                                                                                                                                                                                                                                                                                                     |
| `expansions`                                                                                                               | `user_lat`, `user_lon`                                                            | OBFUSCATE (coarsen ~11km)  | User-submitted home coordinates                                                                                                                                                                                                                                                                                                                                             |
| `expansions`                                                                                                               | `area`, `pinned_lat`, `pinned_lon`                                                | KEEP                       | Proposed public location                                                                                                                                                                                                                                                                                                                                                    |
| `expansions_x_users`                                                                                                       | `notes`                                                                           | NULL OUT                   | Free text                                                                                                                                                                                                                                                                                                                                                                   |
| `attendance`                                                                                                               | `meta` (json)                                                                     | SCRUB                      |                                                                                                                                                                                                                                                                                                                                                                             |
| `attendance`                                                                                                               | `attendance_type`                                                                 | KEEP                       | Role at the event (PAX, Q, Co-Q), no PII                                                                                                                                                                                                                                                                                                                                    |
| `positions`                                                                                                                | `description`                                                                     | SCRUB                      | Names are role titles (Nant'an, Site Q) — KEEP                                                                                                                                                                                                                                                                                                                              |
| `achievements`                                                                                                             | `description`, `meta` (json)                                                      | SCRUB                      |                                                                                                                                                                                                                                                                                                                                                                             |
| `auth_sessions`                                                                                                            | all                                                                               | TRUNCATE                   | Live session tokens                                                                                                                                                                                                                                                                                                                                                         |
| `auth_verification_tokens`                                                                                                 | all                                                                               | TRUNCATE                   | Magic-link tokens                                                                                                                                                                                                                                                                                                                                                           |
| `auth_verification_sends`                                                                                                  | all                                                                               | TRUNCATE                   | Sign-in email addresses and send times                                                                                                                                                                                                                                                                                                                                      |
| `auth_accounts`                                                                                                            | all                                                                               | TRUNCATE                   | OAuth refresh/access/id tokens per user                                                                                                                                                                                                                                                                                                                                     |
| `api_keys`                                                                                                                 | all                                                                               | DELETE                     | Live API secrets; cascades `roles_x_api_keys_x_org`. Staging gets its own keys. With `--preserve-local-seed`, `local-*` keys survive                                                                                                                                                                                                                                        |
| `permissions`, `roles`, `event_types`, `event_tags`, join tables (`*_x_*` except `orgs_x_slack_spaces`), `alembic_version` | all                                                                               | KEEP                       | Reference data / integer-FK join rows, no PII                                                                                                                                                                                                                                                                                                                               |

### `audit` schema

`review_activity_boundary.singleton` (boolean) and `since` (reload timestamp)
are **KEEP** in the disposable copy. Neither identifies a person or record.
The load excludes this schema: truncating staging orgs sets staging's own
cutoff so retained history cannot count against replacement records.

### `public_history` schema

All eight columns (`id`, `row_id`, `op`, `changed_at`, `changed_by`,
`changed_via`, `old_row`, `new_row`) in every history table that
`audit.enable_tracking` creates (`AUDIT_HISTORY_TABLES` in
`tooling/scripts/src/obfuscate-db.ts`) are classified **TRUNCATE** in disposable refresh copies. JSON snapshots can retain
names, phones, emails and other PII that no longer exists in the source tables.
The dump excludes history data but retains definitions and `audit` helpers.
Obfuscation truncates the explicitly reviewed history tables **after** all source
transforms, because capture triggers record original values in `old_row` while
those transforms run. Dry runs report counts without deleting snapshots.

The intermediate copy must have empty history before loading. History is never
loaded into staging, and staging's existing history is preserved. This policy
does not delete production history or authorize sanitizing an existing deployed
history dataset. New history tables and columns still require review through
both coverage gates.

Even a schema-only dump locks history tables and needs SELECT.
`audit.enable_tracking` can revoke history-reader grants despite defaults,
including when capture options change. [Check effective access](#check-refresh-access)
rather than reapplying provisioning. The refresh needs no audit-helper EXECUTE.

### `slackbot` schema

| Table                                                                   | Column(s) | Classification | Notes                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------- | --------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `slackbot.f3versary_delivery_runs`, `slackbot.f3versary_delivery_pages` | all       | TRUNCATE       | F3versary's delivery state (migration `0028`). Runs reference `slack_spaces`, and pages hold the announcement text, which names members. Emptied with the Slack tables; staging's own runs are carried across by `staging-slack` (step 3), its pages never are                                                                                                                                       |
| `slackbot.backblast_cross_posts`, `slackbot.q_lineup_posts`             | all       | TRUNCATE       | Which Slack messages hold cross-posted backblasts and Q lineups. They reference `slack_spaces`, so they are emptied with the Slack tables. Staging's own rows aren't carried across, because the load replaces the events and orgs they point to, and an id can then belong to a different one. Editing a backblast from before the refresh posts a new copy only if its event is in the loaded data |

The coverage gate covers every table, partitioned table and materialized view
in every non-system schema (not just `public` and `auth`), so a new schema
stops the run until it's classified here. Excluded: `drizzle` (migration
bookkeeping), the `refresh_keep*` holding schemas the staging scripts create,
and `codex` (never copied by staging refresh; drop it before any manual
scrub).

### `auth` schema (OAuth/OIDC provider, apps/auth)

| Table                                                                                                                                                                            | Column(s)                                                              | Classification          | Notes                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth.oauth_authorization_codes`                                                                                                                                                 | all                                                                    | TRUNCATE                | Live auth codes                                                                                                                                                                                                                                                                                                                                                                                      |
| `auth.oauth_access_tokens`                                                                                                                                                       | all                                                                    | TRUNCATE                | Live tokens                                                                                                                                                                                                                                                                                                                                                                                          |
| `auth.oauth_refresh_tokens`                                                                                                                                                      | all                                                                    | TRUNCATE                | Live tokens                                                                                                                                                                                                                                                                                                                                                                                          |
| `auth.email_mfa_codes`                                                                                                                                                           | all                                                                    | TRUNCATE                | `email` column + code hashes                                                                                                                                                                                                                                                                                                                                                                         |
| `auth.oauth_clients`                                                                                                                                                             | `client_secret_hash`                                                   | OBFUSCATE (invalidate)  | Overwritten with `revoked:` + the hash of discarded random input: no secret (prod's or a guessed one) authenticates against staging, and the verify suites check the prefix. `*-local` clients survive only with `--preserve-local-seed`                                                                                                                                                             |
| `auth.oauth_clients`                                                                                                                                                             | `redirect_uris`, `allowed_origin`                                      | REWRITE                 | Repointed at staging: known F3 prod hosts map to their `staging.` twin (`auth`/`auth2` → `staging.auth2`), other non-staging `*.f3nation.com` hosts are dropped, third-party and localhost URIs are left alone. Otherwise a flow started in staging hands its code or backchannel logout to production. An F3 `allowed_origin` with no twin becomes `''`                                             |
| `auth.oauth_clients`                                                                                                                                                             | `id`, `name`, `scopes`                                                 | KEEP                    | Client config, no PII                                                                                                                                                                                                                                                                                                                                                                                |
| `auth.user`                                                                                                                                                                      | `name`, `f3_name`, `hospital_name`                                     | OBFUSCATE (name)        | Real names / hospital                                                                                                                                                                                                                                                                                                                                                                                |
| `auth.user`                                                                                                                                                                      | `email`                                                                | OBFUSCATE (email)       |                                                                                                                                                                                                                                                                                                                                                                                                      |
| `auth.user`                                                                                                                                                                      | `id` (email-as-id)                                                     | OBFUSCATE (email-as-id) | This legacy table keys users by email address, so the PK itself is PII (real-data finding 2026-07-10); rewritten through the same deterministic map as `email`                                                                                                                                                                                                                                       |
| `auth.user`                                                                                                                                                                      | `image`                                                                | NULL OUT                | Avatar URL                                                                                                                                                                                                                                                                                                                                                                                           |
| `auth.user_profiles`                                                                                                                                                             | `hospital_name`                                                        | OBFUSCATE (name)        |                                                                                                                                                                                                                                                                                                                                                                                                      |
| `auth.oauth_client` (singular)                                                                                                                                                   | `client_secret`                                                        | OBFUSCATE (invalidate)  | Legacy plaintext secret; overwritten the same way (`revoked:` + random hash)                                                                                                                                                                                                                                                                                                                         |
| `auth.session`, `auth.verificationToken`, `auth.oauth_authorization_code`, `auth.oauth_access_token`, `auth.oauth_refresh_token`, `auth.email_mfa_code` (singular legacy family) | all                                                                    | TRUNCATE                | Live sessions/tokens/codes; truncated as a group. Absent members are skipped — only one naming generation exists in a given target                                                                                                                                                                                                                                                                   |
| `auth.better_auth_user`                                                                                                                                                          | `name`                                                                 | OBFUSCATE (name)        | Real name on Better Auth's shadow identity row                                                                                                                                                                                                                                                                                                                                                       |
| `auth.better_auth_user`                                                                                                                                                          | `email`                                                                | OBFUSCATE (email)       | Already rewritten in practice by migration 0025's `users_email_sync_better_auth` trigger when `public.users.email` changes. Kept as defence in depth: a restore that replays with `session_replication_role = replica`, a target predating `0025`, or a dropped trigger would all leave the real email here                                                                                          |
| `auth.better_auth_user`                                                                                                                                                          | `image`                                                                | NULL OUT                | Avatar URL                                                                                                                                                                                                                                                                                                                                                                                           |
| `auth.better_auth_user`                                                                                                                                                          | `id`, `f3_user_id`, `email_verified`                                   | KEEP                    | `id` is `String(public.users.id)`, NOT an email (unlike legacy `auth.user`) — it is the join key every other better_auth table FKs to. `f3_user_id` is `GENERATED ALWAYS AS ((id)::integer) STORED` with an FK to `users.id`, a UNIQUE constraint, and a CHECK that `id ~ '^[1-9][0-9]*$'` (migration `0024`) — rewriting `id` would break all four, and an unlinked shadow row is not constructible |
| `auth.better_auth_session`                                                                                                                                                       | all                                                                    | TRUNCATE                | Session `token` plus `ip_address` / `user_agent`                                                                                                                                                                                                                                                                                                                                                     |
| `auth.better_auth_account`                                                                                                                                                       | all                                                                    | TRUNCATE                | `access_token`, `refresh_token`, `id_token` **and** a `password` column                                                                                                                                                                                                                                                                                                                              |
| `auth.better_auth_verification`                                                                                                                                                  | all                                                                    | TRUNCATE                | `identifier` is the email, `value` the OTP/verification token                                                                                                                                                                                                                                                                                                                                        |
| `auth.better_auth_jwks`                                                                                                                                                          | all                                                                    | TRUNCATE                | `private_key` — the signing keys for every token the auth app issues. Must never exist outside prod; Better Auth mints a fresh keypair when the table is empty (both `signJWT` and the `/jwks` endpoint call `createJwk` on an empty set, checked against `better-auth@1.7.4`)                                                                                                                       |
| `auth.better_auth_oauth_access_token`, `auth.better_auth_oauth_refresh_token`                                                                                                    | all                                                                    | TRUNCATE                | Live bearer/refresh tokens; truncated as a group with the rows below (mutual FKs to each other and to `better_auth_session`)                                                                                                                                                                                                                                                                         |
| `auth.better_auth_oauth_consent`                                                                                                                                                 | all                                                                    | TRUNCATE                | Per-user grant state, meaningless once the tokens it authorised are gone                                                                                                                                                                                                                                                                                                                             |
| `auth.better_auth_oauth_client_assertion`                                                                                                                                        | all                                                                    | TRUNCATE                | JTI replay guard, ephemeral by design                                                                                                                                                                                                                                                                                                                                                                |
| `auth.better_auth_oauth_client`                                                                                                                                                  | `client_secret`                                                        | OBFUSCATE (invalidate)  | Same treatment as `auth.oauth_clients` (`revoked:` + random hash). Rows are KEPT so staging still has its client registrations                                                                                                                                                                                                                                                                       |
| `auth.better_auth_oauth_client`                                                                                                                                                  | `contacts`                                                             | SCRUB                   | RFC 7591 administrative contacts — real email addresses, and a `text[]`, so scrubbed element-wise                                                                                                                                                                                                                                                                                                    |
| `auth.better_auth_oauth_client`                                                                                                                                                  | `metadata`                                                             | SCRUB                   | Free-form jsonb                                                                                                                                                                                                                                                                                                                                                                                      |
| `auth.better_auth_oauth_client`                                                                                                                                                  | `redirect_uris`, `post_logout_redirect_uris`, `backchannel_logout_uri` | REWRITE                 | Repointed at staging: known F3 prod hosts map to their `staging.` twin (`auth`/`auth2` → `staging.auth2`), other non-staging `*.f3nation.com` hosts are dropped, third-party and localhost URIs are left alone. Otherwise a flow started in staging hands its code or backchannel logout to production                                                                                               |
| `auth.better_auth_oauth_client`                                                                                                                                                  | `jwks`, `jwks_uri`, `name`, `uri`, …                                   | KEEP                    | The CLIENT's public key set and its registration config — public by definition, no PII                                                                                                                                                                                                                                                                                                               |
| `auth.better_auth_oauth_resource`                                                                                                                                                | `custom_claims`, `metadata`                                            | SCRUB                   | Free-form jsonb an operator can put anything into                                                                                                                                                                                                                                                                                                                                                    |
| `auth.better_auth_oauth_client_resource`                                                                                                                                         | `metadata`                                                             | SCRUB                   | Free-form jsonb                                                                                                                                                                                                                                                                                                                                                                                      |
| `identity.session`                                                                                                                                                               | all                                                                    | TRUNCATE                | Session `token` plus `ip_address` / `user_agent`                                                                                                                                                                                                                                                                                                                                                     |
| `identity.account`                                                                                                                                                               | all                                                                    | TRUNCATE                | `access_token`, `refresh_token`, `id_token` **and** a `password` column                                                                                                                                                                                                                                                                                                                              |
| `identity.verification`                                                                                                                                                          | all                                                                    | TRUNCATE                | `identifier` is the email, `value` the emailed sign-in code                                                                                                                                                                                                                                                                                                                                          |
| `identity.jwks`                                                                                                                                                                  | all                                                                    | TRUNCATE                | `private_key`, the signing keys for every token the provider issues. Must never exist outside prod; Better Auth mints a fresh keypair when the table is empty                                                                                                                                                                                                                                        |
| `identity.oauth_access_token`, `identity.oauth_refresh_token`                                                                                                                    | all                                                                    | TRUNCATE                | Live bearer/refresh tokens; truncated as a group with the rows below (both have an FK to `identity.session`, and access tokens have one to refresh tokens)                                                                                                                                                                                                                                           |
| `identity.oauth_consent`                                                                                                                                                         | all                                                                    | TRUNCATE                | Per-user grant state, meaningless once the tokens it authorised are gone                                                                                                                                                                                                                                                                                                                             |
| `identity.oauth_client_assertion`                                                                                                                                                | all                                                                    | TRUNCATE                | JTI replay guard, ephemeral by design                                                                                                                                                                                                                                                                                                                                                                |
| `identity.rate_limit`                                                                                                                                                            | all                                                                    | TRUNCATE                | Rate-limit counters keyed by client IP address and path                                                                                                                                                                                                                                                                                                                                              |
| `identity.oauth_client`                                                                                                                                                          | `client_secret`                                                        | OBFUSCATE (invalidate)  | Same treatment as `auth.oauth_clients` (`revoked:` + random hash). Rows are KEPT so staging still has its client registrations                                                                                                                                                                                                                                                                       |
| `identity.oauth_client`                                                                                                                                                          | `contacts`                                                             | SCRUB                   | RFC 7591 administrative contacts — real email addresses, and a `text[]`, so scrubbed element-wise                                                                                                                                                                                                                                                                                                    |
| `identity.oauth_client`                                                                                                                                                          | `metadata`                                                             | SCRUB                   | Free-form jsonb                                                                                                                                                                                                                                                                                                                                                                                      |
| `identity.oauth_client`                                                                                                                                                          | `redirect_uris`, `post_logout_redirect_uris`, `backchannel_logout_uri` | REWRITE                 | Repointed at staging: known F3 prod hosts map to their `staging.` twin (`auth`/`auth2` → `staging.auth2`), other non-staging `*.f3nation.com` hosts are dropped, third-party and localhost URIs are left alone. Otherwise a flow started in staging hands its code or backchannel logout to production                                                                                               |
| `identity.oauth_client`                                                                                                                                                          | `jwks`, `jwks_uri`, `name`, `uri`, …                                   | KEEP                    | The CLIENT's public key set and its registration config — public by definition, no PII                                                                                                                                                                                                                                                                                                               |
| `identity.oauth_resource`                                                                                                                                                        | `custom_claims`, `metadata`                                            | SCRUB                   | Free-form jsonb an operator can put anything into                                                                                                                                                                                                                                                                                                                                                    |
| `identity.oauth_client_resource`                                                                                                                                                 | `metadata`                                                             | SCRUB                   | Free-form jsonb                                                                                                                                                                                                                                                                                                                                                                                      |

`auth.user`, `auth.user_profiles`, `auth.oauth_client` (singular), and the
singular session/token family above are **not** written to by any active code
path — they pre-date the repo's current NextAuth adapter
(`packages/auth/src/lib/md-pg-drizzzle-adapter.ts`'s `MDPGDrizzleAdapter`,
which reads/writes the plural tables above instead: `public.users` plus
`auth_accounts`/`auth_sessions`/`auth_verification_tokens`/
`auth_verification_sends`). They're still
physically present on prod (2026-07-10 real-data finding), so the script must
still classify and obfuscate them, but they're frozen/orphaned data, not an
actively-growing table.

Truncating `identity.session`, `identity.account` and `identity.verification` signs everyone
out of the OpenID Connect provider. Sign back in as any user through the shared
sink (step 4 of the pipeline).

The 12 `auth.better_auth_*` tables arrived with the Better Auth migration
(`0022`-`0025`, issue #876 phase 3) and are the **active** auth path, not
legacy. Two things are specific to them:

- **A trigger does part of the work.** Migration `0025` installs
  `users_email_sync_better_auth`, an `AFTER UPDATE OF email` trigger on
  `public.users` that rewrites `auth.better_auth_user.email` for the matching
  `f3_user_id`. Since `f3_user_id` is generated from `id` and FK-enforced,
  every shadow row is reachable by it. The obfuscator transforms
  `public.users` before it reaches this table, so those emails are already
  fake by then and the script's own pass is a no-op (the allowlist guard stops
  it faking a fake). **Do not reorder those two jobs** — and do not delete the
  email pass either: it is the only thing standing behind the trigger if the
  target was restored in a way that skipped it.
- **Sessions don't survive a refresh.** Truncating `better_auth_session` /
  `_account` / `_verification` logs everyone out.

## Verification

`tooling/scripts/src/obfuscate-db.verify.ts`
(`pnpm -F @acme/scripts obfuscate-db:verify`) proves the script against the
**sandbox seed only**:

1. Spins up a throwaway dockerized Postgres (`postgres:18`, port 5434) — or,
   when no docker daemon is available, an ephemeral local cluster via
   `initdb`/`pg_ctl` on the same port — and runs drizzle migrations +
   `db:seed:local` (the same recipe as `preview-env.yml`'s "Build seeded
   database dump" step).
2. Plants synthetic PII: a user with real-looking email/phone/emergency data,
   sessions, verification tokens, OAuth tokens, an API key, an update request
   and a backblast with embedded emails, a Slack user with Strava tokens,
   and a Slack workspace with a bot token linked to a region.
3. Runs the obfuscator (without `--preserve-local-seed`), then asserts:
   - **zero** email-shaped strings in any text/json column of the `public`
     and `auth` schemas except `dev.staging-email-sink+<tag>@f3nation.com`;
   - every user is renamed to `F3/First/Last <id>` and emailed at `sink+<id>`;
   - sessions/tokens/api-key tables and the Slack tables are empty;
   - all history tables are empty, including historical-only PII and OLD
     values generated during obfuscation; audit helpers and capture triggers
     remain present;
   - row counts of all kept tables are unchanged (referential integrity);
   - the same source email maps to the same fake across tables;
   - prose (backblast, preblast, descriptions, Block Kit) is lorem ipsum,
     with the planted names, mentions and links gone, about the same length
     and line breaks, the Block Kit structure and emoji kept; verify-target
     fails, naming the column only, when a real name is put back;
   - attendance FKs still resolve;
   - `staging-api-keys --restore` refuses without `--keep` and then restores
     only the named keys and their grants;
   - `staging-slack` carries a staging workspace, its members and its org
     link across an emptied load, unlinks what no longer resolves, and warns
     about a member that isn't on the sink.
4. Runs `obfuscate-db:verify-target` (below) against the obfuscated sandbox,
   so the real-copy suite is exercised on every PR too.
5. Checks the developer snapshot on a clone of the planted sandbox,
   obfuscated with the `@f3nation.local` sink: the trim keeps exactly the
   `SNAPSHOT_WINDOW` window (with link rows, counts and attendance), nulls
   every blast and the `meta` of users, attendance and awards; it empties
   every other table; the leak scan passes; the manifest lists attendance,
   its types and awards with rows; the published file, restored the way
   `pnpm db:load:snapshot` restores it (before the loader seeds dev logins),
   matches the manifest's row counts and every foreign key resolves; an unreviewed column on a kept table is
   refused; and a planted address stops the run before the file is built or
   delivered. It then runs `staging-refresh --snapshot-only`
   itself, with `STAGING_DATABASE_URL` pointing at a listener that counts
   connections: preflight completes, and staging gets no connection.
6. Tears the container down.

CI runs it on every PR (`obfuscate-db-verify` in `.github/workflows/ci.yml`),
so a migration that adds an unclassified table or column fails on its own PR
rather than at the next refresh. The harness also checks, before anything
else, that every column at head is in `obfuscate-db.columns.txt`, and proves
both gates fire (an unclassified table and an unreviewed column each abort the
run with `users` unchanged).

### Verifying an obfuscated copy

`tooling/scripts/src/obfuscate-db.verify-target.ts`
(`DATABASE_URL=… pnpm -F @acme/scripts obfuscate-db:verify-target`) is a
read-only assertion suite for a database the obfuscator has already run
against. Run it on the intermediate instance after step 2 and before the
load in step 3. It requires every `public_history` table to be empty and sweeps
every text/json column of `public` and `auth` for
non-obfuscated emails, asserts the secret/session/token tables are empty,
checks the deterministic cross-table mapping, confirms OAuth client secrets
are invalidated, and checks attendance FK integrity. It refuses any database
whose name is (or looks like) production.

## Review gate

No refresh runs on PII nobody has classified. That used to mean a human
reviewing the inventory before every run; it is now enforced by code, and the
human review happens on the pull request that changes the schema:

1. **Tables.** `assertFullCoverage` refuses any table (in any non-system
   schema) that isn't in `TOUCHED_TABLES` or `KEPT_TABLES`.
2. **Columns.** `tooling/scripts/src/obfuscate-db.columns.txt` lists every
   `schema.table.column:data_type` the script has been reviewed against
   (seeded 2026-10-07 from prod's real columns plus everything the migrations
   create at head). The obfuscator refuses, before it writes anything, when
   the target has a column, or a column type, that isn't listed. Before this,
   a new column on a known table was copied to staging as-is.
3. **CI.** `obfuscate-db-verify` migrates a sandbox to head on every PR and
   fails if a column is missing from the snapshot, so a migration that adds a
   column fails on its own PR. To fix it, classify the column in
   `obfuscate-db.ts` and the [PII inventory](#pii-inventory), then add its
   line (`DATABASE_URL=<db migrated to head> pnpm -F @acme/scripts
obfuscate-db -- --update-column-snapshot`). **Reviewers:** a new line in
   the snapshot is a PII decision; check the column's handling, not just the
   line.
4. **The run** refuses unless prod's migrations are all in the image's
   journal (rebuild the image after each Production migration),
   then refuses unless the verify-target suite passes 100% on the copy.

What this does not cover: the gate checks that a column was _reviewed_, not
that the review was right, and SCRUB is regex-based (names in the
non-prose free text it covers would survive; prose itself is replaced, see
above). Legacy `auth.user` /
`auth.user_profiles` exist only on prod, outside the repo's migrations; the
2026-07-10 and 2026-09-22 runs checked their constraints by hand, and their
columns are in the snapshot as they were on 2026-10-07.

The preview-environment seed uses the synthetic local seed unless the PR
carries the `preview-snapshot` label (see `docs/CI_PIPELINE.md`).
