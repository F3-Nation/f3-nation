# Analytics ETL operations

## Product and deployment contract

Both Cloud Run Jobs are in project `f3data`, region `us-central1`:

| Environment | Job                     | Database                         | Bucket                      |
| ----------- | ----------------------- | -------------------------------- | --------------------------- |
| Nonprod     | `analytics-etl-nonprod` | `f3_staging` on `f3data-nonprod` | `gs://f3-analytics-nonprod` |
| Production  | `analytics-etl`         | `f3_prod` on `f3data`            | `gs://f3-analytics`         |

| Product     | Exact publication set                                                                                                                                      | Immutable layout                               | Sole mutable pointer              |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | --------------------------------- |
| `pax-vault` | `pv_regions`, `pv_pax`, `pv_kotter`, `pv_upcoming`, `pv_sectors`, `pv_territories`, `pv_areas`, `pv_aos`, `pv_events`, `pv_event_details`, `pv_attendance` | `<bucket>/pax-vault/releases/<release-id>/...` | `<bucket>/pax-vault/current.json` |
| `analytics` | `event_info`, `future_event_info`, `attendance_info`, `missing_backblasts`                                                                                 | `<bucket>/analytics/releases/<release-id>/...` | `<bucket>/analytics/current.json` |

Every release has per-dataset manifests/objects and a final `release.json`.
`current.json` is the only mutable selection object for that product. The roots,
contracts, source-order state, release sequences, and rollback state are
independent; there is no shared catalog and no `parquets/` release root. The
producer never dual-publishes a legacy pointer. Preserve the old serving path
and data until the consumer owner signs off on cutover; after cutover, do not
continue publishing to both paths.

The CLI `run` command with no `--product` runs both products sequentially as two
independent complete releases, each with its own run ID and pointer. Use
`--product=pax-vault` or `--product=analytics` to run only one product. A
publication run cannot select a subset of that product's approved set. Local
exports/diagnostics may have different selection rules; they do not publish.
Nonprod is manual. Production scheduling is daily. Jobs use one task,
parallelism one, no task retries, and a 60-minute timeout. Deployment does not
create IAM grants or schedules. `ANALYTICS_PRODUCER_REVISION` is a validated
safe slug recorded in release/pointer metadata; production requires it.

### Deploy approvals

An `analytics@*` tag deploys through the `analytics-nonprod` and
`analytics-production` GitHub environments, and both require an approval from
the `deployment-reviewers-analytics` team. The release plans leave Analytics
out, so whoever releases it approves each job on the run's Actions page, in
the order the run reaches them:

1. `deploy / deploy-staging` (`analytics-nonprod`): builds the image and
   deploys `analytics-etl-nonprod`.
2. `deploy / deploy-prod` (`analytics-production`), after the gates in
   [Release gates and current status](#release-gates-and-current-status).
3. `deploy-release-gc-nonprod` (`analytics-nonprod`).
4. `deploy-release-gc-prod` (`analytics-production`).

A run left waiting at any of them stays in `waiting` with no error until
GitHub fails the job after 30 days.

Dataset reads are sequential with independent read boundaries. They are not one
PostgreSQL snapshot. `sourceOrder` is an ordering value, not a shared-snapshot
claim. Candidate count goldens validate candidate Parquet transport/staging;
they are not independent SQL parity evidence.

## Local tests and approved live runs

The ordinary test path is offline and safe. From the repository root:

```bash
uv --directory apps/analytics sync --group dev
uv --directory apps/analytics run pytest
uv --directory apps/analytics run ruff check .
```

Tests use synthetic DuckDB data and fake GCS clients; they do not contact a
database or GCS. `tests/test_product_release_integration.py` exercises the full
synthetic data-to-pointer chain for both products. It is not production SQL,
IAM, Cloud Run, or real-GCS validation.

A live local `run` is a publication operation, not a sandbox. It requires
explicit security/platform and analytics-operator approval, real read-only
database credentials and approved connectivity, a valid DuckDB 2.0.0 signed
PostgreSQL extension at the configured absolute path, and ADC with reviewed
least-privilege permissions. Do not use production targets for local testing.
Follow [`apps/analytics/README.md`](../apps/analytics/README.md) for safe local
extension setup and export handling. Cloud Run uses the approved Cloud SQL Unix
socket; never commit credentials or place them in logs.

Before a manually approved deployed nonprod run, inspect the target and image,
record the approver/reason/revision/start time, and then execute:

```bash
gcloud run jobs execute analytics-etl-nonprod \
  --project f3data --region us-central1 --wait
```

This uses the deployed image and runtime identity, not the local checkout.
Nonprod has no standing scheduler.

## IAM and access requirements — human approval required

The following are requirements to review, not verified grants. No IAM changes
have been executed or asserted as configured here.

| Identity                  | Required access, limited by product/environment                                                                                                                                                                        | Must not receive                                                                                  |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Product runtime           | Read-only database and matching secrets; `storage.objects.get` and `storage.objects.create` on only its immutable release prefix; read/create/content-replacement permissions needed for only its exact `current.json` | Database write/DDL/admin; release delete/overwrite; other product root; broad bucket admin        |
| Consumer for one product  | `storage.objects.get` on that product's exact pointer and release prefix                                                                                                                                               | Pointer/release mutation, other product unless separately approved, end-user/direct source access |
| Scheduler identity        | `roles/run.invoker` on production job only                                                                                                                                                                             | Storage, secrets, database, deploy, scheduler administration                                      |
| GitHub deploy identity    | Reviewed deploy/build permissions and runtime service-account use                                                                                                                                                      | Runtime data access, database access, scheduler administration, Owner/Editor                      |
| Pointer rollback operator | Separately approved read and exact-pointer update/content replacement permissions                                                                                                                                      | Release-object mutation/deletion, broad bucket update/delete                                      |

GCS content replacement is not a metadata patch. `storage.objects.update` alone
does not authorize replacing `current.json`. Depending on effective GCS
semantics and bucket configuration, pointer replacement may require
`storage.objects.create` plus `storage.objects.delete` on the exact pointer
object. Security/platform owners must verify the minimum effective permissions
and conditional binding against the actual bucket before granting them. If
delete is required for pointer replacement, scope it to the one product pointer
only; never grant it on release prefixes. An exact-name IAM condition cannot
require the client-side `if_generation_match` CAS precondition, and the pointer
delete grant still permits unconditional deletion of that key. Security owners
must explicitly assess/accept that risk and verify/audit effective access. Do not
infer a deployed role or binding from this document. Release objects remain
create-only and immutable.

Consumers follow the pointer and manifests and do not need bucket listing for
the documented chain. Confirm whether the concrete client path needs any
additional permissions before approval; do not grant broad object viewer roles
by default. Keep nonprod and production runtime identities, secrets, databases,
and buckets separate.

## Retention and cleanup

- Keep the current and retained previous valid release for at least one day.
- Retain ordinary completed releases for at least 14 days.
- Keep abandoned/incomplete release prefixes for at least 14 days before they
  can be considered for cleanup.
- Never delete the current release or a rollback-eligible release.

Do **not** configure a naive bucket lifecycle age rule that can delete
`current.json`, a selected release, or a retained previous release. Age alone
cannot tell which release the pointer uses: if publishing stops for longer than
the rule's age, the live release is deleted and consumers follow the pointer to
missing objects. Publisher and rollback code do not delete objects; failed runs
leave unreachable immutable prefixes.

### Generation-aware release cleanup

`analytics-etl gc-releases` deletes old release prefixes that the product
pointer no longer references. It is a dry run unless `--apply` is passed, and
it logs the plan as `analytics.etl.release_gc_planned` either way. A prefix is
deleted only when all of these hold:

- `current.json` exists and passes the publisher's pointer validation, and the
  release manifests it references (current and `retainedPrevious`) still
  exist. Otherwise the command refuses, because the bucket needs a human.
- The release is neither the pointer's current release nor its
  `retainedPrevious` rollback target.
- The release is not among the `--keep-latest` newest complete releases (those
  with a `release.json`) older than `--min-age-days`, not counting the current
  and `retainedPrevious` releases.
- Every object in the prefix is older than `--min-age-days`. This assumes a
  publication finishes, objects written and pointer swapped, within that age;
  a publication stalled for longer can lose its objects. The command rejects
  values below one day.

A refusal logs `analytics.etl.release_gc_refused` with a fixed `reason`
(`pointer_absent` or `referenced_manifest_missing`, with its `release_id`) and
exits 1.

Before each release is deleted the command re-reads the pointer generation and
stops if it moved; re-run it to plan against the new pointer. A run that stops
partway (the pointer moved or disappeared, or a storage error) logs
`analytics.etl.release_gc_stopped` with what it already deleted and the
`in_progress_release_id` that may be partially deleted, and exits 1. Each delete is
pinned to the planned object generation, and `release.json` goes first, so a
partially deleted prefix can never validate as a release. `--max-releases`
caps one run, oldest first. The defaults for `--min-age-days`,
`--keep-latest`, and `--max-releases` live in
[`release_gc.py`](../apps/analytics/analytics/release_gc.py); the age default
matches the 14-day minimum above, and shortening it is a retention-policy
decision for the release owners.

In production it runs weekly from Cloud Scheduler as the `analytics-release-gc`
Cloud Run job, which cleans every product with `--apply`; its schedule and
grants are in
[`ANALYTICS_GCP_PROVISIONING.md`](ANALYTICS_GCP_PROVISIONING.md#5-scheduler).
Without `--product` the command cleans each product in turn, and a refusal or
stop in one product does not prevent cleanup of the others; the command exits 1
if any product failed. Read a scheduled run's outcome from its
`analytics.etl.release_gc_*` events in the job's logs. To preview a run, use the
dry run below; executing the job deletes.

Run it as an operator identity, never the product runtime, which must not hold
release delete. That identity needs `storage.objects.list` on the bucket,
`storage.objects.get` on the product's `current.json` and release prefix, and
`storage.objects.delete` on only that release prefix. It reads the same
environment as `rollback-pointer` (`ANALYTICS_ENVIRONMENT`,
`ANALYTICS_CATALOG_BUCKET`, and in production `ANALYTICS_PRODUCER_REVISION`).
Cleanup writes nothing, so in production any safe slug satisfies the revision
check. The identities and their grants are in
[`ANALYTICS_GCP_PROVISIONING.md`](ANALYTICS_GCP_PROVISIONING.md#release-cleanup-operator).

Point Application Default Credentials at the environment's identity and dry-run
both products. Unset `GOOGLE_APPLICATION_CREDENTIALS` first: the storage client
reads that file before the ADC file, so leaving it set runs cleanup under a
different identity. The `&&` chain stops if the login fails, so a dry run
never runs under your previous credentials.

```bash
unset GOOGLE_APPLICATION_CREDENTIALS
gcloud auth application-default login --impersonate-service-account=analytics-release-gc@f3data.iam.gserviceaccount.com &&
  export ANALYTICS_ENVIRONMENT=production ANALYTICS_CATALOG_BUCKET=f3-analytics ANALYTICS_PRODUCER_REVISION=release-gc-operator &&
  uv --directory apps/analytics run analytics-etl gc-releases --product analytics &&
  uv --directory apps/analytics run analytics-etl gc-releases --product pax-vault
```

For nonprod, impersonate `analytics-release-gc-nonprod@f3data.iam.gserviceaccount.com`
and set `ANALYTICS_ENVIRONMENT=nonprod ANALYTICS_CATALOG_BUCKET=f3-analytics-nonprod`.

Before applying, confirm the environment and bucket, and review each dry-run
plan's `protected_release_ids` and `candidate_release_ids`. Then apply:

```bash
uv --directory apps/analytics run analytics-etl gc-releases --product analytics --apply &&
  uv --directory apps/analytics run analytics-etl gc-releases --product pax-vault --apply
```

`--apply` plans again with the same checks rather than replaying the dry run,
so the dry run is a preview, not a binding list. The `&&` stops the sequence
when a command exits non-zero; investigate that failure before re-running. Then,
whether or not the apply succeeded, restore your own credentials so later local
tools don't act as the cleanup identity, and re-export
`GOOGLE_APPLICATION_CREDENTIALS` if you use one:

```bash
gcloud auth application-default login
```

If an object's generation changed after planning, the apply stops on that
prefix, lists it under `skipped_release_ids` in
`analytics.etl.release_gc_applied`, and exits 1. With bucket Object Versioning
on, deleted objects become noncurrent versions that still cost storage until a
noncurrent-version lifecycle rule removes them; soft delete likewise keeps them recoverable, and
billed, for the bucket's soft-delete window.

## Award automatic achievements

`analytics-etl award-achievements` works out who met each nation-wide automatic
achievement from the current Analytics release and saves the awards through the
F3 API. What it counts is in the
[achievement awards spec](specs/achievement-awards.md#how-the-award-job-counts).
It reads `current.json` and the current release, writes nothing to the bucket, and
never connects to the database.

It needs `ANALYTICS_ENVIRONMENT`, Application Default Credentials with
`storage.objects.get` on the `analytics/` product root, and `F3_API_KEY`: an API
key whose only role is `achievement_awards`. The bucket and the API address follow
from the environment, so awards worked out from nonprod data can't be saved in
production. `F3_API_BASE_URL` is only for `local`, where it must be a localhost
address.

Start with a dry run, which logs how many users met each rule and saves nothing. Even
a dry run refuses a release that is
[too old](specs/achievement-awards.md#how-the-award-job-counts), and nothing publishes
nonprod on a schedule, so publish a nonprod Analytics release first if needed:

```bash
ANALYTICS_ENVIRONMENT=nonprod \
  uv --directory apps/analytics run analytics-etl award-achievements --dry-run
```

- `--achievement-id ID` runs one achievement.
- `--from YYYY-MM-DD` reaches back to every period that ended on or after the date.
  Without `--dry-run` it also needs `--source`: use `backfill` for past periods, so
  that whatever announces awards can leave them out. The run also covers current periods
  and lifetime, and saves those with the same source. Run the command without `--from`
  first, so awards that are new today are already saved as `auto`.

Running it again is safe: an award that already exists is left unchanged. It exits
non-zero when it can't start, or when any achievement fails; the others are still
awarded. Fix the cause and run it again:

- A refused release, unreadable rules or a failed achievement logs a `reason`.
  `release_unavailable` means the bucket refused or lacked a file: check access to it.
  `release_invalid` means a file isn't what was published.
- `analytics.achievements.achievement_not_listed` means the id given isn't an active,
  nation-wide, automatic achievement.
- `analytics.etl.cli_failed` logs only the error's type and where it was raised. Check
  the settings and the credentials.

## Publication, CAS, and rollback

The publication order is: create-only Parquet and golden objects; validate
generation-pinned size, CRC32C, schema, counts and candidate golden; create-only
dataset manifests; create-only `release.json`; validate the exact product
release; then CAS the product's `current.json` using its observed object
generation (`if_generation_match=0` for first creation). The producer reads back
and confirms the pointer generation/content. Metageneration is metadata state;
it is not the pointer CAS token. A CAS conflict rereads the pointer and
recalculates sequence; a stale source order is rejected. A successful rollback
advances sequence and preserves the source high-water order. Release objects are
immutable; only the selected product's `current.json` is replaced by pointer CAS.

Rollback is an operator-only selection of the pointer's **retained previous**
release. The publisher downloads and validates the retained release and pinned
objects before CAS. Arbitrary release IDs, guessed generations, and caller
chosen source order are not rollback inputs. Obtain the current pointer object's
generation from an approved read before invoking:

```bash
ANALYTICS_ENVIRONMENT=nonprod \
ANALYTICS_CATALOG_BUCKET=f3-analytics-nonprod \
ANALYTICS_PRODUCER_REVISION=approved-operator-revision \
  uv --directory apps/analytics run analytics-etl rollback-pointer \
  --product pax-vault \
  --expected-generation '<current-pointer-object-generation>' \
  --release-id '<retained-previous-release-id>'
```

Use `--product analytics` and the production bucket/environment only after the
corresponding human gates. The existing validated pointer settings still name
the bucket variable `ANALYTICS_CATALOG_BUCKET`; set it to the approved
environment bucket. Record approval, product, release ID, observed/returned
pointer generations, outcome, and verification. Re-read the pointer after
rollback. Do not retry a conflict with guessed values. Rollback uses
`rollback-pointer` and the pointer's retained previous release only.

## Release gates and current status

Production release gates remain required and are not asserted as complete. The
focused Phase 2 review passed for controlled nonprod testing only; it is not a
production review or signoff. The tagged workflow is configured with
`deploy_prod=true`, but that configuration does not establish that a production
deployment occurred, that the job executed, or that data was published. Before
each production job deployment, owners must complete and record the applicable
gates:

1. Verify that no enabled Cloud Scheduler job or other unattended invocation
   can trigger the updated production `analytics-etl` job. If an enabled path
   exists, either obtain human approval to suspend it and confirm suspension, or
   complete all production release gates before deployment so an immediate run
   is allowed. Tie production GitHub environment reviewer approval to this
   evidence and disposition; do not assume reviewers are currently configured.
2. Production deployment is enabled in the Analytics tagged workflow
   (`deploy_prod=true`). Image/job deployment is distinct from execution and
   publication; an enabled unattended invoker could execute the updated job.
3. External consumer compatibility against every serving and
   rollback-eligible consumer revision, including staged generation-race and
   pointer-replacement tests.
4. Security signoff for dataset sensitivity, consumer access, pointer
   replacement/delete semantics, rollback operator access, secrets, and
   end-user denial.
5. Source-query plan/read-volume/load review for all 14 datasets, sequential
   source semantics, runtime and freshness/SLO approval.
6. Human-reviewed nonprod and production IAM, plus staging validations of
   separate product roots/pointers, create-only releases, generation-pinned
   reads, CAS races, and retained-release rollback.
7. Consumer-owned cutover approval. Preserve the prior serving path/data until
   signoff; do not run ongoing dual-pointer publishing after cutover.
8. Retention and cleanup plan meeting the time minima above without an unsafe
   lifecycle deletion rule.

Green synthetic tests are not evidence that these gates have passed. Record
live validation and approvals separately before unblocking production.

## Production Scheduler and operational checks

Production uses the existing daily Scheduler design; nonprod remains manual.
Scheduler provisioning is a separately approved human operation, not part of
application deployment. The repository script requires the approved cron,
timezone, project, region, job and invoker service account; do not invent a
schedule or run it as part of ETL deployment. After approved deployment, review
the jobs and execution logs:

```bash
gcloud run jobs describe analytics-etl-nonprod --region us-central1 --project f3data
gcloud run jobs describe analytics-etl --region us-central1 --project f3data
gcloud logging read 'resource.type="cloud_run_job"' --project f3data --limit=20
```

Record job image digest/revision, source order, pointer generation/sequence,
release IDs, product outcomes, and any abandoned prefixes. These commands do
not prove live permissions, source correctness, or consumer compatibility.
