# Production alerting

Production errors post to the **`#prod-alerts`** Slack channel when they need
someone to look. The channel is not a log of every error: each alert should be
worth stopping for. Captured errors stay in PostHog error tracking, up to the
per-issue ingestion limit below. Server errors are also in Cloud Logging;
browser errors are not.

## When an alert fires

1. **Acknowledge it** with a reply in the alert's Slack thread ("looking"), so
   two people don't chase the same thing.
2. Open the issue from the alert's **View Issue** button and decide:
   - **Real and new:** open a GitHub issue (or fix it) and link it in the thread.
   - **Already known:** link the existing issue in the thread.
   - **Noise:** say why in the thread. Accepting it means an entry in
     [`ACCEPTED_ERRORS.md`](ACCEPTED_ERRORS.md), approved in a PR, before any
     suppression rule or suppressed status is applied. Raising a spike
     threshold is described below.
3. Mark the PostHog issue **Resolved** once a fix ships. If it comes back, the
   reopened alert fires.
4. Cloud Monitoring alerts (titles start with "Production …") have no PostHog
   issue. Use the link in the alert to open the logs of the service or job it
   names, which shows the last day. A platform
   or pipeline incident stays open until 30 minutes after the series stops
   reporting. A repeated-error incident closes when its 10-minute count falls
   back to the threshold or below, which can be up to 10 minutes after the
   last matching line.

Alert text comes from the exception, and anyone who can send a browser error
can write it, so don't follow links in it. Use the **View Issue** button.

## PostHog alerts

Configured in the PostHog project **F3 Monorepo**, from
[`scripts/posthog/alerts.config.json`](../scripts/posthog/alerts.config.json).
That file is the source of truth for what it lists: `apply` overwrites hand
edits to the spike and ingestion settings and to the alerts it manages (their
descriptions start with "Managed by scripts/posthog/alerts.mjs"). Other
PostHog settings, such as suppression rules, are left alone.

| Alert          | Fires when                                                                                               | Scope                                                      | On  |
| -------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | --- |
| Issue spiking  | One issue logs at least `threshold` exceptions in 5 minutes, and more than `multiplier`× its normal rate | `environment = prod` (see below)                           | Yes |
| Issue reopened | An issue marked Resolved happens again                                                                   | `environment = prod`                                       | Yes |
| New issue      | An error PostHog hasn't seen before appears                                                              | Server errors (`posthog-node`, `posthog-python`) in `prod` | No  |

### Spike detection

PostHog compares each issue's exceptions in the current 5-minute window with
its average over the previous 55 minutes. A window with none of that issue's
exceptions counts as zero if the issue already existed and the project logged
other exceptions then. An
issue with no recent history is compared with the project's average per
issue. An issue spikes when its count is at least the **threshold** and more
than **multiplier** times that baseline. After a spike, that issue stays
quiet for the **snooze** period.

These settings apply to the whole project, not per alert; their values are in
the config file. How to choose them:

- **Threshold:** map's browser errors arrive in small bursts all the time, so
  a low threshold fires most days. Set it high enough to skip those routine
  bursts while still catching incidents, such as a run of failing database
  queries.
- **Multiplier:** it rarely decides the outcome. Most issues have a baseline
  near zero, so the threshold does the filtering.
- **Snooze:** keeps a long incident to one alert per issue per snooze period.

Run the backtest (below) before changing any of them, and put its output in
the PR.

### Environments

Staging and preview (`branch`) environments report to the same PostHog
project. All three alerts filter on `environment = prod`.

A spike event has no exception of its own. PostHog attaches the properties of
one sample exception, taken from the batch that pushed the issue over the
threshold, and spreads them onto the event before alert filters run
([`nodejs/src/cdp/utils.ts`](https://github.com/PostHog/posthog/blob/master/nodejs/src/cdp/utils.ts),
`exception_props`). So the spiking filter sees that sample's `environment`.
Two cases can still drop a production spike, both rare:

- An issue spiking in production while staging logs the same issue in the
  same batch, and PostHog samples the staging exception.
- An exception too large for PostHog to attach (it then sends the event
  without `exception_props`). The reopened alert has the same limit.

A third case is less rare. Spike detection and its snooze are per issue, not
per environment, and PostHog has no setting to change that. When staging
spikes on an issue production shares, the filter drops that notice and the
issue is then snoozed for every environment, so a production spike on it in
the snooze period (`spikeDetection.snoozeMinutes`) posts nothing. Without the
filter, the staging notice would post instead; the production spike is snoozed
either way. The backtest models this: its estimated "Posted to Slack" count
leaves those out. That count is an estimate because it labels each spike with
the environment that logged the most events in its 5-minute bucket, while
PostHog checks one sample exception, so a mixed bucket can go either way. A
spike that reaches `#prod-alerts` therefore isn't proof that production
traffic alone crossed the threshold. Separate
PostHog projects for production and the rest would remove it; until then,
Cloud Monitoring still alerts on the API's labeled errors and Cloud Run
platform failures ([below](#google-cloud-monitoring)).

The filter keeps staging and preview spikes out of `#prod-alerts`, which is
for production. `alerts.mjs` allows only `environment` in the spiking filter,
because the backtest can check nothing else. Don't add a
suppression rule for `environment = branch` instead: those rules match only
exception type and message, so they can't select an environment. Noise that
is accepted anyway is recorded in
[`ACCEPTED_ERRORS.md`](ACCEPTED_ERRORS.md).

### Map network errors

The map sends "Could not reach the F3 Nation API" at most once a minute per
cause from each open page, and not while the page is hidden or offline
(`apps/map/src/lib/api-unavailable-reports.ts`), so one page with a failing
connection sends at most five per cause in a 5-minute window, under
`spikeDetection.threshold`. Each cause (`TypeError: Load failed`,
`TimeoutError`, ...) has its own allowance, so a page that hits several
causes sends more, and if PostHog groups them into one issue, enough causes
from one page could still reach the threshold. The cost: an outage only
browsers see (requests never reach the API) alerts only once enough visible,
online pages report in the window. That counts pages, not people: each tab
and each reload gets its own allowance. Each report sent
carries `api_unavailable_suppressed`, the number of repeats of its cause that
page dropped since its last report. Over a page's lifetime, its reports plus
these counts are a lower bound on the failures it saw: a page sends its pending
count only with its next report of the same cause, so repeats just before the
page closes are never sent, a report can carry repeats from an earlier outage,
and hidden or offline drops aren't counted. Only captured exceptions count: a
query failure that is only logged to the console, and not captured by an error
boundary or another reporter, sends nothing to PostHog. Cloud Monitoring also alerts on the API's labeled application
errors and Cloud Run platform failures ([below](#google-cloud-monitoring)), but
not on every failure the API sees: HTTP 5xx request logs with no event id
don't page.

### Why not every new issue

The new-issue alert is off: map's browser errors create new issues often
enough to drown the channel. Server errors are less frequent, so it's
configured for server libraries in production only, but even that can be
about one a day. Turn it on if the team wants that level of detail; the backtest
prints how many it would have sent.

### Per-issue ingestion limit

PostHog keeps at most the configured number of exceptions per issue in each
window and drops the rest. This stops one runaway loop from using up the free-tier exception quota
and hiding every other error for the rest of the month. A large incident still
alerts (the spike fires well below the limit), and the issue still shows that
it hit the limit.

## Changing the settings

Merging a change to
[`scripts/posthog/alerts.config.json`](../scripts/posthog/alerts.config.json) or
[`scripts/posthog/alerts.mjs`](../scripts/posthog/alerts.mjs) into `main` applies
the config.
[`.github/workflows/posthog-alerts.yml`](../.github/workflows/posthog-alerts.yml)
runs `plan`, then `apply`, on that push. A run skips `plan` and `apply` only
when `main` has a newer `alerts.config.json` or `alerts.mjs` than that
commit, and the log carries a warning saying which file changed. This also
happens when two alert changes merge close together: the earlier change's
run is skipped and the later one applies. The same check runs
again immediately before `apply` writes, so a newer alert file that lands
during `plan` is not overwritten. If `main` moved for another reason, the run
still applies, so an unrelated merge cannot leave the config unapplied. A change to the workflow file itself does not match the path
filter; after one of those merges, run the workflow once with `workflow_dispatch`
on `main`. Once a day the same workflow runs
`plan --check` on its own concurrency group. When PostHog no longer matches
the file, the run fails and opens or updates a GitHub issue
(`PostHog alerts: live settings differ from scripts/posthog/`). A later clean
run closes that issue.

Running `apply` by hand is for emergencies only. It writes the config to
production PostHog, so follow it with a PR the same day. Before a PR, run
`backtest`, `plan`, and `plan --check`. `plan` shows what would change and
writes nothing. You need a PostHog **personal API key** with
access to F3 Monorepo (Settings → Personal API keys; scopes: error tracking,
hog functions, integrations, project and query, with write access to error
tracking and hog functions). Export it as `HOG_PERSONAL_API_KEY`, the variable
`hog`, the PostHog CLI, also uses.

```bash
# How often a setting would have alerted over the last 30 days. Flags try
# values without editing the config; omit them to test the committed values.
node scripts/posthog/alerts.mjs backtest --threshold 15 --multiplier 5 --snooze 60
node scripts/posthog/alerts.mjs backtest --days 14

# Edit scripts/posthog/alerts.config.json, then check before the PR.
# `plan` and `plan --check` write nothing. That is the pre-PR check.
node scripts/posthog/alerts.mjs plan          # shows what would change; changes nothing
node scripts/posthog/alerts.mjs plan --check  # exits 2 when PostHog differs

# Emergency only. This writes the config to production PostHog.
# Follow it with a PR the same day. Merging to main is how a change
# normally goes live.
node scripts/posthog/alerts.mjs apply
node scripts/posthog/alerts.mjs test          # posts a sample spiking alert to the channel
```

Commit the config change in a PR with the backtest output, so the reason for
the new value is recorded. The workflow never runs `test` or `backtest`.

The backtest imitates PostHog's spike detector from exception history. It
groups events by when they happened, while PostHog groups them by when they
arrive, so its counts are close rather than exact. It can't backtest the
reopened alert, which depends on which issues people mark Resolved.

## Slack connection

PostHog posts through the PostHog Slack app, connected once under the
project's Settings → Integrations → Slack by someone who is both a PostHog
member and a Slack workspace admin. `#prod-alerts` is public, so the app needs
no invite. A private channel would need `/invite @PostHog`. Until Slack is
connected, `apply --settings-only` applies the spike and ingestion settings
without the alerts.

## Google Cloud Monitoring

Cloud Monitoring is the backstop for production failures that never reach
PostHog. Cloud Run writes some of them itself (the process ran out of memory,
or a request was dropped because no instance was free). The same alerts also
fire when one application event is logged many times in a few minutes, which
is the signal that something is looping. Both post to **`#prod-alerts`**, the
same channel as the PostHog alerts.

The policies live in **`f3nation-monitoring`**, a project that holds nothing
but alerting. Its metrics scope reads the metrics of every production
project, so one Slack connection and one set of policies cover them all. The
projects are:

| Project               | What runs there           |
| --------------------- | ------------------------- |
| `f3-slackbot`         | Slackbot service and jobs |
| `f3-api-app`          | API                       |
| `f3-map-app`          | Map                       |
| `f3-admin-portal`     | Admin                     |
| `f3-authentication`   | Auth                      |
| `f3-me-app`           | Me                        |
| `f3-region-pages-app` | Region pages              |
| `f3data`              | Analytics jobs            |

The list is `slackbot_project` and `other_production_projects` in
[`infra/monitoring/main.tf`](../infra/monitoring/main.tf). Staging, preview,
and sandbox projects are not members. Adding a project to the scope lets
anyone who can read Monitoring data in `f3nation-monitoring` (the viewers in
that file, and anyone with an inherited organization role) read that
project's metrics, including log-metric event labels.

`f3data`'s own metrics scope also holds these projects, for `f3data`'s own
alert policies, so anyone who can read Monitoring data in `f3data` can read
their metrics too. Check who holds monitoring roles on `f3data` before
granting one.

### Metrics

Each production project has four counters. They count log lines; they are
not log-match alerts. A log-match alert only sees logs that originate in its
own project, and a Slack notification channel belongs to one project, so a
log-match alert in `f3nation-monitoring` would see none of the apps.

| Metric                            | Counts                                                                            |
| --------------------------------- | --------------------------------------------------------------------------------- |
| `app_error_count`                 | `severity>=ERROR` on a Cloud Run service or job                                   |
| `cloudrun_failure_reason_count`   | Cloud Run's own out-of-memory, no-instance, non-zero exit, and failed-start lines |
| `cloudrun_platform_failure_count` | The same lines, without the reason. No alert reads it                             |
| `error_pipeline_failure_count`    | `observability.capture_exception_failed` and `posthog.capture_exception_failed`   |

`app_error_count` keeps two labels, because the Logging API reads one field
per label. `event` is `jsonPayload.event` when that value is an event id
(`api.rpc.handler_error`). `message_event` is the leading event id on
`jsonPayload.message`, which is where the Slackbot logger puts it. A line
that matches neither stays unlabeled. The alert ignores unlabeled series, so
request logs (HTTP 5xx with no event id) and a pile of unrelated errors cannot
add up into one page. Most Slackbot error lines are free text with no leading
event id, so this alert only sees the Slackbot paths that log one (for example
`slack.api.handler_failed`). An alert on the total would fire constantly.

`cloudrun_platform_failure_count` stays declared because a release's apply
refuses to delete a resource. Adding a label to a counter replaces it, so a
counter that needs one is added under a new name.

Every counter skips a Cloud Run job whose name ends in `-nonprod`.
`f3data` also runs `analytics-etl-nonprod`, and a nonprod failure must not
page `#prod-alerts`.

The definitions are
[`infra/modules/log-metrics/metrics/*.json`](../infra/modules/log-metrics/metrics/).
A production project whose OpenTofu stack sets `alert_metrics` declares them
through that module, and its release applies them; see
[`infra/README.md`](../infra/README.md#production-alerts). For every other
production project,
[`scripts/monitoring/setup-prod-alerts.sh`](../scripts/monitoring/setup-prod-alerts.sh)
creates them from the same files. It refuses a project id that contains
`staging`, `preview`, `nonprod`, or `sandbox`, and it refuses
`f3-nation-dev`.

### Policies

Each kind of failure has one policy for Cloud Run services and one for jobs.
All are in `f3nation-monitoring`, declared in
[`infra/modules/prod-alerts`](../infra/modules/prod-alerts/main.tf). Change
them there; an owner applies [`infra/monitoring`](../infra/monitoring/) once
the change merges.

| Policy                                | Fires when                                                                                                           | Window     |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------- |
| Production repeated app errors        | The same event on one service or job reaches 30 lines in `f3-slackbot`, or 5 lines in any other project in the scope | 10 minutes |
| Production Cloud Run platform failure | One matching platform line                                                                                           | 30 minutes |
| Production error pipeline down        | One `console.error` from `@acme/observability` when a PostHog export fails                                           | 30 minutes |

Monitoring accepts only greater-than and less-than comparisons. The module uses
`COMPARISON_GT` with 29, 4, and 0. For these integer counters that is 30 lines,
5 lines, and one line.

Services and jobs have separate policies because a policy's subject and text
are one template. It can't choose between a service name and a job name, and a
label the resource lacks renders as `null`. The higher threshold is the project
`f3-slackbot` exactly, not every project whose id starts with that prefix.

Platform failures are also grouped by `reason`, the words of Cloud Run's line
that name the failure, so the alert can say it. Each reason opens its own
incident, and one crash can log more than one.

Each alert names the service or job and links its logs. The link goes in the
text, since Slack notifications don't show a policy's documentation links.

The platform and pipeline policies sum matches over 30 minutes
(`alignment_period` 1800s, `ALIGN_SUM`). They notify only when an incident
opens (`notification_prompts` is `OPENED`) and do not send a close message.
Missing data does not close the incident (`evaluation_missing_data` is
`EVALUATION_MISSING_DATA_NO_OP`). `auto_close` of 1800s closes it 30 minutes
after the series stops reporting. The 30-minute sum can keep that series
non-empty for up to another 30 minutes after the last matching line, so an
incident can stay open longer than 30 minutes. The repeated-error policy
stays on `EVALUATION_MISSING_DATA_INACTIVE`: its 10-minute window is the
rule, and treating missing data as a no-op would hold those incidents for
the extra 30-minute `auto_close`. Every condition has a `duration` of 60s,
because Cloud Monitoring applies `evaluation_missing_data` only when the
duration is at least 60 seconds. An incident therefore opens about a minute
after the count first crosses its threshold. This is not a notification cooldown: after
the incident closes, a new match opens a new incident and pages again. A
log-match alert's "time between notifications" cannot be used here, because
those alerts cannot see the other projects.

### Run the script

A GCP owner runs this from a machine that is already logged in to gcloud,
after changing a counter or adding a production project not yet in OpenTofu.
It creates or updates the counters in each project it lists. Running it again
updates the same counters. A new production project also goes into
`other_production_projects` in
[`infra/monitoring/main.tf`](../infra/monitoring/main.tf), and, until it has
its own OpenTofu stack, into `tofu_plan_watched_project` in
[`infra/bootstrap/main.tf`](../infra/bootstrap/main.tf). The alerts see it
once an owner applies bootstrap and then the monitoring stack.

```bash
scripts/monitoring/setup-prod-alerts.sh --dry-run
scripts/monitoring/setup-prod-alerts.sh
```

`--dry-run` prints each create or update and does not change Google Cloud.

### Slack, once

The Slack channel can only be connected in the console, since connecting it
runs Slack's OAuth. A Slack workspace admin does this once:

1. Open Cloud Monitoring for project `f3nation-monitoring`.
2. Go to Alerting → Edit notification channels → Slack.
3. Approve the Google Cloud Monitoring Slack app and choose `#prod-alerts`.

Then set the new channel's id in the `import` block in
[`infra/monitoring/imports.tf`](../infra/monitoring/imports.tf), so the stack
adopts it and tracks its settings like the rest. OpenTofu ignores an `import`
block while its resource is already in state, so when replacing a channel, an
owner first runs
`tofu state rm module.alerts.google_monitoring_notification_channel.prod_alerts`
in `infra/monitoring`.

Set `display_name`, `labels.channel_name` and `labels.team` in the
[alerts module](../infra/modules/prod-alerts/main.tf) to the channel's
values in Cloud Monitoring, and update the matching assertion in
`infra/modules/prod-alerts/tests/prod_alerts.tftest.hcl`. Before applying,
verify that the plan imports the channel **without updating it** and points
every policy at it. Even a rename can resend the masked token that the
API returns instead of the real Slack token.

Do not point a webhook notification channel at a Slack incoming webhook.
Slack rejects the payload Cloud Monitoring sends.

After connecting the channel, and after any apply that changes it, send a test notification from that channel's page
in the console and confirm it arrives in `#prod-alerts`.

Cloud Monitoring charges for alert conditions. The current rates are on
Google's [Observability pricing](https://cloud.google.com/stackdriver/pricing)
page. Keeping to these three kinds of failure is what holds that cost down.
