# Production alerting

Production errors post to the **`#prod-alerts`** Slack channel when they need
someone to look. The channel is not a log of every error: each alert should be
worth stopping for. Every error is still in PostHog error tracking and Cloud
Logging.

## When an alert fires

1. **Acknowledge it** with a reply in the alert's Slack thread ("looking"), so
   two people don't chase the same thing.
2. Open the issue from the alert's **View Issue** button and decide:
   - **Real and new:** open a GitHub issue (or fix it) and link it in the thread.
   - **Already known:** link the existing issue in the thread.
   - **Noise:** say why in the thread, then change PostHog so it stops (for
     example, a suppression rule for an error we can't fix) or raise the
     threshold, as described below.
3. Mark the PostHog issue **Resolved** once a fix ships. If it comes back, the
   reopened alert fires.

## PostHog alerts

Configured in the PostHog project **F3 Monorepo**, from
[`scripts/posthog/alerts.config.json`](../scripts/posthog/alerts.config.json).
That file is the source of truth: changes made by hand in PostHog are
overwritten the next time the config is applied.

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

These settings apply to the whole project, not per alert. The committed
values are threshold 20, multiplier 5×, snooze 60 minutes. Why:

- Map's browser errors arrive in small bursts all the time. At a threshold of
  10, the spiking alert would have fired on about half of all days. At 20 it
  fires on a few days a month, which still catches real incidents such as a
  burst of failing database queries.
- The multiplier rarely decides the outcome: most issues have a baseline near
  zero, so the threshold does the filtering.
- One hour of snooze keeps a long incident to one alert per issue per hour.

Run the backtest (below) before changing them.

### Environments

Staging and preview (`branch`) environments report to the same PostHog
project. Reopened and new-issue alerts filter on `environment = prod`.
**Spiking alerts can't**: PostHog's spike event carries no exception
properties. In practice non-production environments almost never cross the
threshold, because previews and staging see little traffic. If that changes,
add a PostHog suppression rule that drops `environment = branch` exceptions.

### Why not every new issue

The new-issue alert is off: map's browser errors create new issues often
enough to drown the channel. Server errors are less frequent, so it's
configured for server libraries in production only, but even that is about
one a day. Turn it on if the team wants that level of detail; the backtest
prints how many it would have sent.

### Per-issue ingestion limit

PostHog keeps at most **1,000 exceptions per issue per hour**; it drops the
rest. This stops one runaway loop from using up the free-tier exception quota
and hiding every other error for the rest of the month. A large incident still
alerts (the spike fires well below the limit), and the issue still shows that
it hit the limit.

## Changing the settings

You need a PostHog **personal API key** with access to F3 Monorepo (Settings →
Personal API keys; scopes: error tracking, hog functions, integrations,
project and query, with write access to error tracking and hog functions).
Export it as `POSTHOG_CLI_API_KEY`, the variable `posthog-cli` also uses.

```bash
# How often a setting would have alerted over the last 30 days. Flags try
# values without editing the config; omit them to test the committed values.
node scripts/posthog/alerts.mjs backtest --threshold 15 --multiplier 5 --snooze 60
node scripts/posthog/alerts.mjs backtest --days 14

# Edit scripts/posthog/alerts.config.json, then:
node scripts/posthog/alerts.mjs plan    # shows what would change; changes nothing
node scripts/posthog/alerts.mjs apply   # writes it to PostHog
node scripts/posthog/alerts.mjs test    # posts a sample spiking alert to the channel
```

Commit the config change in a PR with the backtest output, so the reason for
the new value is recorded.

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
