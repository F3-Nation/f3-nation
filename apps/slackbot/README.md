# F3 Nation Slack Bot

[![Ruff](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/astral-sh/ruff/main/assets/badge/v2.json)](https://github.com/astral-sh/ruff)

F3 Nation Slack Bot runs inside the monorepo and now follows the same local workflow as the the other apps.

## Local development (monorepo)

### One-time setup

From the repo root:

```bash
pnpm local:setup
```

This creates `apps/slackbot/.env` from [`.env.example`](.env.example), then starts shared Docker services and runs DB migration/seed steps.

### Local email

Shared notification emails use `EMAIL_SERVER` and `EMAIL_FROM` from the Slackbot
env file. The local defaults send to Mailpit at `smtp://localhost:1025`, with
fallback sender `F3 Nation <no-reply@f3local.dev>` when the caller does not supply
its own sender. `pnpm local:setup --slot N` rewrites
the SMTP port for that checkout. Open Mailpit at `http://localhost:8025`, or at
the checkout's `F3_MAILPIT_UI_PORT` from the root `.env`, to inspect captured
messages. Existing checkouts can add these two variables to their local env
file; slotted checkouts must use their root `.env` value of
`F3_MAILPIT_SMTP_PORT` in the SMTP URL instead of 1025. Setup backs up existing
env files to `.env.bak.<timestamp>` before recreating them; restore any custom
settings from that backup when running setup again.

The compatibility helper `send_via_sendgrid` now sends through SMTP and does not
use `SENDGRID_API_KEY`. An explicit `from_email` argument overrides `EMAIL_FROM`;
without either, the historical sender `noreply@f3nation.com` remains the fallback.
Both current feature callers, the `/fng` welcome email in
[`features/fng.py`](features/fng.py) and the emergency-access notification in
[`features/emergency.py`](features/emergency.py), explicitly supply
`F3 Nation Slackbot Support <support.slackbot@f3nation.com>`. Expect that sender
for both flows in Mailpit; changing `EMAIL_FROM` does not override it.
Region-configured backblast email keeps its separate SMTP settings.

Synthetic delivery through this helper can be tested without a Slack app, but
that does not verify either Slack flow. With the local Slack app linked to a
synthetic region and SMTP pointed at Mailpit, test both flows separately using
only synthetic names, contact details, and emergency information:

- For emergency access, give a synthetic local member an email address, open
  `/f3-nation-settings`, choose **Emergency Info Access**, select that member,
  and inspect the access notification in Mailpit.
- For `/fng`, first set the region's **Slack invite link** under
  `/f3-nation-settings` → **Downrange** admin settings. Submit the `/fng` form
  with synthetic details and inspect the welcome email in Mailpit. Local mode
  replaces the recipient with a generated
  `dev.staging-email-sink+fng-<random>@f3nation.com` address; it does not use the
  submitted email address. Without an invite link, no welcome email is sent.

### Create Slack app and configure Slack credentials

1. **Initialize and install your local Slack app**: I recommend you use your own private Slack workspace for this.
2. Open [Slack's app console](https://api.slack.com/apps), click Create New App->from manifest, then paste in the contents from `app_manifest.json`. Hit Save Changes at the top. You'll get a warning at the top asking you to verify the URL. Ignore it.
3. After you install to your workspace, gather the Signing Secret from the Basic Information tab and the Bot User OAuth Token from the OAuth & Permissions tab. For the app-level token, you will need to generate this from the Basic Information tab (when asked, assign it the `connections:write` scope).
4. **Copy to `.env`**: edit `apps/slackbot/.env` and set:

- `SLACK_SIGNING_SECRET`
- `SLACK_BOT_TOKEN`
- `SLACK_APP_TOKEN`

### Start the local apps with Slackbot

In the app manifest, there is a setting called socket_mode_enabled that is set to true. The bot connects out to Slack over a websocket, so Slack never needs to reach your machine.

From the repo root:

```bash
pnpm dev --include-py
```

Slackbot is opt-in for root dev startup because it needs the Python environment and Slack credentials. At the very least, you will need to also run the API app.

- Slackbot health check: http://localhost:3007 (`F3_SLACKBOT_PORT`, which follows the checkout's slot like the other apps)

### Uploading Files

Photo, avatar and logo uploads and calendar images are stored in the local GCS emulator when `GCS_EMULATOR_HOST` is set (the `.env.example` default; run `pnpm docker:up` first). Slack can't download images from `localhost`, so locally the bot posts a link to each image instead of embedding it. See [GCS emulator § Slackbot](../../docs/LOCAL_DEV_DOCKER.md#slackbot).

### First steps

Once the app is running, you will want to take some admin actions to make it useful.

1. Use the `/f3-nation-settings` slash command
2. You should see a button for `Migration Settings` which is present for Slack spaces that haven't yet been connected to a region
3. Open the menu, then search for a seeded region (F3 Charlotte is one that is seeded by default). You will be automatically "approved" when in local development.
4. I would recommend that you set channels for preblasts and backblasts. You can do that by either:
   1. Going to `/f3-nation-settings` -> `Backblast & Preblast Settings` and setting for your whole space
   2. Setting them individually by AO by going to `/f3-nation-settings` -> `Calendar Management` -> `Manage AOs` -> `Edit` and setting the channel for each

### Calendar special-event window

`/f3-nation-settings` → **Calendar Management** → **General Calendar Settings** →
**Special Days Out** controls the upcoming highlighted events included in calendar
posts. A positive value includes events through that many days ahead, an empty
value applies no date cutoff, and `0` hides special events. Posts include the
earliest upcoming highlighted events, capped by `create_special_events_blocks`
in [`scripts/calendar_images.py`](scripts/calendar_images.py).

When no events remain in the display window, the post omits the Special Events
header and section, because Slack rejects a section with empty text. If the
calendar post fails, that region's update rolls back and the new calendar image
references and post timestamp are not saved. The rollback does not undo settings
already saved from the form.

## Previewing views

[`tools/preview_view.py`](tools/preview_view.py) renders a view from the working-tree
code with sample data and prints a [Block Kit Builder](https://app.slack.com/block-kit-builder)
link that opens with the view loaded. It mocks the database and the Slack client,
so it needs no database, Slack app or credentials. Run it from `apps/slackbot`:

```bash
uv run python -m tools.preview_view --list
```

```bash
uv run python -m tools.preview_view calendar-home filters --team T0123456789
```

Open the link in a browser signed in to Slack. Pass the team id of a workspace
you're signed in to: Slack's sign-in redirect drops the view from a link without
one. `--out FILE` also writes the payload as JSON. The Builder adds a Submit
button to every modal preview, whether or not the real view has one, and its
buttons and menus don't call the app.

Each view's sample-data scenarios live in a module in
[`tools/previews/`](tools/previews/), registered in `_previews` in
`tools/preview_view.py`. [`tests/tools/test_preview_view.py`](tests/tools/test_preview_view.py)
renders every scenario, so a preview that stops matching its view builder fails
the test suite.

## Step debugging

1. Set `ENABLE_DEBUGGING=true` in `apps/slackbot/.env`.
2. Start dev with `pnpm dev --include-py`.
3. Attach VS Code debugger to `debugpy` on port `5678`.

## Scripts

Run from `apps/slackbot`:

```bash
pnpm dev
pnpm test
pnpm lint
```

## Testing

After installing the repository's Python dependencies, run the checked test task
from the repository root:

```bash
pnpm --filter f3-slackbot test
```

Pytest discovers tests under `tests/` and rejects unknown configuration settings
and unregistered markers. The default suite uses mocked services and needs no
database. The existing PostgreSQL integration tests remain opt-in through
`SLACKBOT_POSTGRES_TESTS=1` and require their documented disposable database.

The task reports statement coverage for `application/`, `infrastructure/`,
`utilities/`, and `features/`, including modules the tests never execute. Tests,
deployment scripts, and the app entrypoint are outside that coverage scope.
The fixed minimum is configured in `pyproject.toml`; it does not update itself.
Raise it deliberately when the full suite establishes a higher baseline.

Coverage is printed in the terminal and saved to `coverage/coverage.json`, with
its measurement database at `coverage/.coverage`. These generated files are
ignored by Git and included in Turbo's existing test outputs.

For a focused test run without collecting coverage, run `uv run --group charts pytest` with a
test path from this directory. Use the `pnpm` test task above to verify the
coverage gate used by CI.

## Codebase notes

- `main.py`: app entrypoint and Slack event handling
- `utilities/routing.py`: request/action routing map
- `utilities/slack/actions.py`: shared action/callback constants
- `features/`: feature handlers and UI building logic
- `utilities/slack/orm.py`: legacy custom Slack UI helper layer
- `features/achievements.py` and `scripts/award_achievements.py`: achievements, which are not live. The
  Slack screens open only for regions listed in `ACHIEVEMENTS_ALPHA_TESTING_ORG_IDS`, and the hourly runner
  doesn't run the award job. Achievement settings and management require an active region admin linked
  to the workspace, even with `ALL_USERS_ARE_ADMINS`. Reopen settings after a workspace reassignment;
  an open form cannot be used for another region.

Data access currently uses SQLAlchemy/f3-data-models (`packages/db-python`) while API migration work continues.

## Deployment

Slackbot deploys via tag-based GitHub Actions, similar to the other monorepo apps.

### Release trigger

- Tag format: `slackbot@MAJOR.MINOR.PATCH` (example: `slackbot@1.14.0`)
- Trigger workflow: `.github/workflows/deploy-slackbot.yml`

### What deploys

One tag deploys two runtimes:

1. Main app as Cloud Run service
2. Scripts workload as Cloud Run Job (for scheduler-driven runs)

### Environments and runtime targets

- GitHub environments: `slackbot-staging`, `slackbot-production`
- GCP projects: `f3-slackbot-staging` and `f3-slackbot`
- Region: `us-central1`
- Main service (both stages via reusable workflow): `f3-slackbot`
- Scripts job (both stages via reusable workflow): `f3-slackbot-scripts`

Strava connect uses `STRAVA_CLIENT_ID` on the bot to build the authorize URL.
Exchange and refresh run on the API, which holds `STRAVA_CLIENT_SECRET`. The
bot's API key needs `strava_credentials` on F3 Nation, and those calls send no
acting user. See `docs/API_REFERENCE.md`.

### Flow

1. Push `slackbot@X.Y.Z` tag
2. Workflow waits for CI checks on that commit (`build`, `lint`, `typecheck`, `format-check`, `test-coverage`)
3. Waits for a `deployment-reviewers-slackbot` approval of `slackbot-staging` for the main service and the scripts job (one approval covers both when they wait at the same time)
4. Builds and pushes each staging image and deploys the staging main service and staging scripts job
5. Waits for a `deployment-reviewers-slackbot` approval of `slackbot-production`
6. Promotes images and deploys production service and production job

### SMTP configuration and rollout prerequisite

Before deploying an image that uses the shared SMTP helper, a release operator
must provision the complete `EMAIL_SERVER` URL as the `email-server` secret in
both `f3-slackbot-staging` and `f3-slackbot`. Grant the service and scripts-job
runtime accounts access, bind that secret as `EMAIL_SERVER`, and set the plain
`EMAIL_FROM` variable to a provider-approved sender for both runtimes. The tag
release workflow deploys images; it does not provision these SMTP settings.
Both current shared-helper flows, `/fng` welcome emails and emergency-access
notifications, override `EMAIL_FROM` with
`F3 Nation Slackbot Support <support.slackbot@f3nation.com>`; that sender must
also be approved by the configured provider. `EMAIL_FROM` is only the fallback
for helper calls without an explicit sender; changing it does not change the
sender of either current flow.

Use [`.env.cloud-run.example`](.env.cloud-run.example) for the per-environment
configuration. The operator-run [`scripts/cloud-run-env.sh`](scripts/cloud-run-env.sh)
maps `EMAIL_SERVER` to Secret Manager and applies `EMAIL_FROM` as a plain env
variable to both the service and job. Keep SMTP URLs out of logs and command
arguments: they can contain credentials. Percent-encode reserved characters in
the URL username and password. For SendGrid SMTP, use `smtp.sendgrid.net:587`,
the literal username `apikey`, and the SendGrid API key as the percent-encoded
password, as shown in the cloud env example.

`smtp://` defaults to port 587 and uses verified STARTTLS for remote servers;
`smtps://` defaults to port 465 and uses implicit TLS with certificate verification.
Explicit ports, including port 25, are respected. Plain SMTP is allowed only for unauthenticated
endpoints with host exactly `localhost`, `127.0.0.1` or `::1`, such as local
Mailpit. Other host spellings and authenticated endpoints require TLS. The
10-second socket timeout applies per blocking operation; it does not bound DNS
resolution or the whole helper call. Missing configuration or a transport error
returns `False`; there is no SendGrid API fallback. `True` means SMTP acceptance
and clean connection shutdown, not final inbox delivery. `False` can also follow
acceptance if shutdown fails, so it does not prove no message was sent; blind
retries can duplicate messages.

Apply the SMTP settings before deploying the new image, retaining the existing
`SENDGRID_API_KEY` binding so the old image can continue sending during the
transition. The env script retains that old binding and Secret Manager secret,
and grants both current runtime accounts access when that secret exists, without
reading or updating its value. Projects without the legacy secret skip those
grants; other metadata lookup errors or grant failures abort before runtime
updates. After deployment, verify delivery
through the configured provider in Staging and Production, then retire the old
binding separately when rollback requirements allow. Local Mailpit delivery and
stubbed deployment tests do not verify provider authentication, sender approval,
or Cloud Run egress. These configuration and delivery checks are separate release
actions; changing the example files does not configure live resources.

### Production profile-privacy rollout

The regular release workflow passes `SLACKBOT_ENV=staging` and
`SLACKBOT_ENV=production` in the deploy flags for the matching staging and
production service and job. For production, the classification is applied
with the image deployment, so the privacy image is not deployed unclassified.
For a manual or other out-of-workflow deployment, first backfill the current
production service and job with `SLACKBOT_ENV=production`, then explicitly
include that variable on the deployment of the privacy image. Editing an env
file does not update existing Cloud Run resources or revisions.

Use these commands to backfill both current production resources before a
manual/out-of-workflow privacy deployment or rollback deployment:

```bash
gcloud run services update f3-slackbot --project=f3-slackbot --region=us-central1 \
  --update-env-vars=SLACKBOT_ENV=production
gcloud run jobs update f3-slackbot-scripts --project=f3-slackbot --region=us-central1 \
  --update-env-vars=SLACKBOT_ENV=production
```

After a manual deployment or backfill, inspect the service with
`gcloud run services describe f3-slackbot --project=f3-slackbot --region=us-central1`
and confirm the revision receiving traffic has
`SLACKBOT_ENV=production`; inspect `gcloud run jobs describe
f3-slackbot-scripts --project=f3-slackbot --region=us-central1` and confirm its
job template has the same value. Include `SLACKBOT_ENV=production` explicitly
in the rollback deployment when redeploying an older image. Do not route traffic
to an older immutable service revision or run an older job template unless it
has been confirmed to already contain the production classification; updating
the current service or job does not retrofit older revisions/templates. These
are operator-run commands for manual changes/rollback, not an automated
cleanup. The app does not automatically delete synthetic users or clean up
historical profile data.

### Scheduled-job logging

The hourly entrypoint uses Cloud Logging JSON records in deployment and a stream
handler in local development, with `LOG_LEVEL=DEBUG` selecting DEBUG and other
values selecting INFO. Slack member synchronization records one summary per
completed workspace-region pass, including the
number of identities created or linked, without member profile fields. Cached
identity-link failures retain the cached row and report bounded SQLSTATE and
allowlisted constraint diagnostics for database errors.

### PostHog error tracking

The service and the scripts job send log records at ERROR or above that reach
the root logger to PostHog error tracking (`infrastructure/error_tracking.py`),
with `app` (`slackbot` or `slackbot-scripts`) and `environment` (`prod` or
`staging`). The service also sends `gunicorn.error` records from both the
gunicorn worker and the master, such as a worker that times out, exits with an
error or is killed. Reporting is on only when `POSTHOG_KEY` is set and
`SLACKBOT_ENV` is `staging` or `production`; local and test runs never send.
Only the exception type and its causes' and implicit context's type names, the
stack trace (code locations, no variable values), the dot-namespaced event
name (or logger name), and short identifiers already on the record (`job`,
`error_type`, `error_module`, `handler`, `error`, `status`) are sent, never the log
message or exception text, and no person profile is created.

Turn it on by putting the project key (the JS apps' `NEXT_PUBLIC_POSTHOG_KEY`)
in `.env.cloud-run.<env>` as `POSTHOG_KEY` and running
`bash scripts/cloud-run-env.sh --env <staging|prod>`, which updates the service
and the scripts job. To turn reporting off, empty `POSTHOG_KEY` there and run
the script again: it removes the variable from both.

### Unlinked workspace identities

In production, an identity without a usable member email or established F3 link
stays unlinked. Calendar browsing, help and downrange remain available.
Account-dependent writes require a verified link and report when the app needs
access to a member's email. Sync refreshes unlinked display profiles and retries
linking when email becomes available; it does not create placeholder F3 accounts.
Direct-email Downrange invitations require a usable email address. FNG creation
can proceed without linking its optional battle buddy when the actor is unlinked.

The disposable PostgreSQL tests carry the `postgres` marker, which
`requires_postgres` in [`tests/postgres_fixture.py`](tests/postgres_fixture.py)
applies. With Docker running, run them all with
`SLACKBOT_POSTGRES_TESTS=1 uv run pytest -m postgres`. CI does the same in its
`test-slackbot-postgres` job, independently of affected-workspace selection. The
F3versary suite checks attendance eligibility and settings persistence against
PostgreSQL.
`SLACKBOT_POSTGRES_IMAGE` optionally overrides their pinned local PostgreSQL
image; CI sets it to the same mirrored image the `test-suites` job uses for its
database service. The fixture starts one container per pytest session, gives
each test its own database, drops that database and any roles the test created
after the test, and removes the container when the session ends.
