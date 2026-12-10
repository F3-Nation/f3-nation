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
| Issue spiking  | One issue logs at least `threshold` exceptions in 5 minutes, and more than `multiplier`× its normal rate | All environments (see below)                               | Yes |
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
project. Reopened and new-issue alerts filter on `environment = prod`.
**Spiking alerts aren't filtered**: PostHog documents its spike event as not
filterable on exception properties such as `environment` (at most it carries
one sample exception's), and a filter there could drop real spikes. In practice non-production environments almost never cross the
threshold, because previews and staging see little traffic. If that changes,
don't add a suppression rule for `environment = branch`: those rules match
only exception type and message, so they can't select an environment. Noise
that is accepted anyway is recorded in
[`ACCEPTED_ERRORS.md`](ACCEPTED_ERRORS.md).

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
tracking and hog functions). Export it as `POSTHOG_CLI_API_KEY`, the variable
`posthog-cli` also uses.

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
