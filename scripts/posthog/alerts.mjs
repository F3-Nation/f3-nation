#!/usr/bin/env node
// Keeps PostHog's error-tracking alert settings in step with
// scripts/posthog/alerts.config.json, and backtests a threshold against real
// exception history before anyone changes it. docs/ALERTING.md explains every
// setting and what to do when an alert fires.
//
// Usage: node scripts/posthog/alerts.mjs <command> [flags]
//   backtest [--days N] [--threshold N] [--multiplier N] [--snooze MINUTES]
//            How often the config (or the overrides) would have alerted.
//   plan     What `apply` would change in PostHog. Read-only.
//            [--check] exits 2 when PostHog differs and 0 when it matches.
//   apply    Write the config to PostHog. [--settings-only] skips the Slack
//            alerts, for use before the Slack app is connected.
//   test     Post a sample "issue spiking" message to the alert channel.
//
// Needs POSTHOG_CLI_API_KEY: a PostHog personal API key with error_tracking,
// hog_function, integration, project and query access to the project. The
// same variable configures posthog-cli. POSTHOG_CLI_HOST overrides the host.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const BUCKET_SECONDS = 5 * 60;
// PostHog's detector compares the current 5-minute bucket with the 11 before
// it (it keeps 12 buckets in Redis, the current one included).
const HISTORY_BUCKETS = 11;
const MANAGED_MARKER = "Managed by scripts/posthog/alerts.mjs";
const HOGQL_ROW_LIMIT = 50000;

const TRIGGERS = {
  spiking: { event: "$error_tracking_issue_spiking", label: "Issue spiking" },
  reopened: {
    event: "$error_tracking_issue_reopened",
    label: "Issue reopened",
  },
  created: { event: "$error_tracking_issue_created", label: "New issue" },
};

// ---------------------------------------------------------------- config

export function validateConfig(config) {
  const errors = [];
  const posInt = (value, path) => {
    if (!Number.isInteger(value) || value < 1)
      errors.push(`${path} must be a whole number of at least 1`);
  };
  if (typeof config.host !== "string" || !config.host.startsWith("https://"))
    errors.push("host must be an https:// URL");
  posInt(config.projectId, "projectId");
  if (!/^[CG][A-Z0-9]+$/.test(config.slackChannel?.id ?? ""))
    errors.push("slackChannel.id must be a Slack channel id such as C0123ABC");
  if (!String(config.slackChannel?.name ?? "").startsWith("#"))
    errors.push("slackChannel.name must start with #");
  posInt(config.spikeDetection?.threshold, "spikeDetection.threshold");
  posInt(config.spikeDetection?.multiplier, "spikeDetection.multiplier");
  posInt(config.spikeDetection?.snoozeMinutes, "spikeDetection.snoozeMinutes");
  if (config.perIssueIngestionLimit !== null) {
    posInt(
      config.perIssueIngestionLimit?.events,
      "perIssueIngestionLimit.events",
    );
    posInt(
      config.perIssueIngestionLimit?.windowMinutes,
      "perIssueIngestionLimit.windowMinutes",
    );
  }
  for (const key of Object.keys(config.alerts ?? {})) {
    if (!TRIGGERS[key]) errors.push(`alerts.${key} is not a known trigger`);
  }
  for (const key of Object.keys(TRIGGERS)) {
    const alert = config.alerts?.[key];
    if (!alert) {
      errors.push(`alerts.${key} is missing`);
      continue;
    }
    if (typeof alert.enabled !== "boolean")
      errors.push(`alerts.${key}.enabled must be true or false`);
    for (const [prop, values] of Object.entries(alert.where ?? {})) {
      // Property names are spliced into the backtest query, so keep them to
      // plain identifiers.
      if (!/^\$?[A-Za-z_][A-Za-z0-9_]*$/.test(prop))
        errors.push(
          `alerts.${key}.where has an invalid property name: ${prop}`,
        );
      if (!Array.isArray(values) || values.length === 0)
        errors.push(`alerts.${key}.where.${prop} must be a non-empty list`);
    }
  }
  // A spike event carries the properties of one sample exception from the
  // batch that crossed the threshold (docs/ALERTING.md, "Environments").
  // `environment` is the only filter the backtest can check against that, so
  // it's the only one allowed.
  for (const prop of Object.keys(config.alerts?.spiking?.where ?? {})) {
    if (prop !== "environment")
      errors.push(
        `alerts.spiking.where can only filter environment, not ${prop}`,
      );
  }
  return errors;
}

function loadConfig(path) {
  const config = JSON.parse(readFileSync(path, "utf8"));
  const errors = validateConfig(config);
  if (errors.length) {
    throw new Error(`Invalid ${path}:\n  ${errors.join("\n  ")}`);
  }
  return config;
}

// ---------------------------------------------------------------- desired state

export function desiredSettings(config) {
  const limit = config.perIssueIngestionLimit;
  return {
    spike: {
      threshold: config.spikeDetection.threshold,
      multiplier: config.spikeDetection.multiplier,
      snooze_duration_minutes: config.spikeDetection.snoozeMinutes,
    },
    ingestion: {
      per_issue_rate_limit_value: limit ? limit.events : null,
      per_issue_rate_limit_bucket_size_minutes: limit
        ? limit.windowMinutes
        : null,
    },
  };
}

const ISSUE_LINK =
  "{project.url}/error-tracking/fingerprint/{encodeURLComponent(event.properties.fingerprint)}?timestamp={event.properties.exception_timestamp}&utm_source=alert&utm_campaign=error_tracking_alert&utm_medium=slack";

const footer = [
  { type: "mrkdwn", text: "Project: <{project.url}|{project.name}>" },
  { type: "mrkdwn", text: "Alert: <{source.url}|{source.name}>" },
];
const viewButton = {
  type: "actions",
  elements: [
    {
      type: "button",
      text: { type: "plain_text", text: "View Issue" },
      url: ISSUE_LINK,
    },
  ],
};

// Exception names and descriptions can be written by anyone who can send a
// browser error to this project, so they're never read as Slack formatting:
// sections that show them are plain_text, and the notification fallback
// escapes the three characters Slack treats as markup (& first).
const SAFE_NAME =
  "{replaceAll(replaceAll(replaceAll(event.properties.name, '&', '&amp;'), '<', '&lt;'), '>', '&gt;')}";

// Message bodies follow PostHog's own alert wizard so these alerts look the
// same as ones made in the UI. Spiking events have no `status` property.
function messageFor(trigger) {
  if (trigger === "spiking") {
    return {
      text: `Issue spiking: ${SAFE_NAME}`,
      blocks: [
        {
          type: "header",
          text: { type: "plain_text", text: "📈 Issue spiking" },
        },
        {
          type: "section",
          // Slack caps a section at 3000 characters.
          text: {
            type: "plain_text",
            text: "{substring(event.properties.name, 1, 140)}: {substring(event.properties.description, 1, 1000)}",
          },
        },
        {
          type: "context",
          elements: [
            {
              type: "plain_text",
              text: "Exceptions in last 5 minutes: {event.properties.current_bucket_value} ({event.properties.computed_baseline > 0 ? concat(round(event.properties.current_bucket_value / event.properties.computed_baseline), 'x over baseline') : 'no baseline yet'})",
            },
            ...footer,
          ],
        },
        { type: "divider" },
        viewButton,
      ],
    };
  }
  const [icon, verb] =
    trigger === "reopened"
      ? ["🔄", "Issue reopened"]
      : ["🔴", "New issue created"];
  return {
    text: `${verb}: ${SAFE_NAME}`,
    blocks: [
      {
        type: "header",
        // Slack rejects a header over 150 characters, which would drop the
        // whole alert.
        text: {
          type: "plain_text",
          text: `${icon} {substring(event.properties.name, 1, 140)}`,
        },
      },
      { type: "section", text: { type: "plain_text", text: verb } },
      {
        type: "section",
        text: {
          type: "plain_text",
          text: "{substring(event.properties.description, 1, 150)}",
        },
      },
      {
        type: "context",
        elements: [
          {
            type: "plain_text",
            text: "Environment: {event.properties.environment}",
          },
          ...footer,
        ],
      },
      { type: "divider" },
      viewButton,
    ],
  };
}

export function desiredAlerts(config, slackIntegrationId) {
  return Object.keys(TRIGGERS).map((trigger) => {
    const alert = config.alerts[trigger];
    const message = messageFor(trigger);
    const properties = Object.entries(alert.where ?? {}).map(
      ([key, value]) => ({
        key,
        value,
        operator: "exact",
        type: "event",
      }),
    );
    return {
      trigger,
      body: {
        type: "internal_destination",
        template_id: "template-slack",
        name: `${TRIGGERS[trigger].label} · ${config.slackChannel.name}`,
        description: `${MANAGED_MARKER} [${trigger}]: change scripts/posthog/alerts.config.json and run apply. Edits made here are overwritten.`,
        enabled: alert.enabled,
        filters: {
          events: [{ id: TRIGGERS[trigger].event, type: "events" }],
          ...(properties.length ? { properties } : {}),
        },
        inputs: {
          slack_workspace: { value: slackIntegrationId },
          channel: { value: config.slackChannel.id },
          text: { value: message.text },
          blocks: { value: message.blocks },
        },
      },
    };
  });
}

// ---------------------------------------------------------------- diffing

// A field PostHog leaves out counts as null, so an unset limit matches a
// config value of null instead of showing as drift on every run.
export function diffObject(live, desired, prefix = "") {
  return Object.entries(desired)
    .filter(([key, value]) => ((live ?? {})[key] ?? null) !== value)
    .map(
      ([key, value]) =>
        `${prefix}${key}: ${JSON.stringify((live ?? {})[key] ?? null)} -> ${JSON.stringify(value)}`,
    );
}

// Sorts object keys, keeping array order. PostHog doesn't promise to return
// stored JSON with its keys in the order they were sent, so a block that only
// comes back reordered must still compare equal.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  }
  return value;
}

// Only the fields this script owns are compared; PostHog adds bytecode and
// other derived fields to `filters` and `inputs` that must not count as drift.
function comparableAlert(fn) {
  const inputs = fn.inputs ?? {};
  return JSON.stringify({
    name: fn.name,
    description: fn.description,
    enabled: fn.enabled,
    events: (fn.filters?.events ?? []).map((e) => e.id),
    properties: (fn.filters?.properties ?? []).map((p) => [
      p.key,
      p.value,
      p.operator,
      p.type,
    ]),
    slack: inputs.slack_workspace?.value ?? null,
    channel: inputs.channel?.value ?? null,
    text: canonical(inputs.text?.value ?? null),
    blocks: canonical(inputs.blocks?.value ?? null),
  });
}

// Managed alerts are matched by the trigger tag in their description, not by
// their event filter, so an alert whose filter was edited in PostHog is still
// found and put back rather than left firing beside a new copy.
function managedTrigger(fn) {
  const match = (fn.description ?? "").match(
    /^Managed by scripts\/posthog\/alerts\.mjs \[(\w+)\]/,
  );
  return match ? match[1] : null;
}

export function planAlerts(desired, liveManaged) {
  const unknown = liveManaged.filter((fn) => !TRIGGERS[managedTrigger(fn)]);
  if (unknown.length) {
    throw new Error(
      `PostHog has managed alerts this script can't place (ids ${unknown.map((fn) => fn.id).join(", ")}). Delete them in PostHog, then run this again.`,
    );
  }
  return desired.map(({ trigger, body }) => {
    const matches = liveManaged.filter((fn) => managedTrigger(fn) === trigger);
    // Updating one copy would leave the other posting with old settings, so
    // stop and let a person delete the extra one.
    if (matches.length > 1) {
      throw new Error(
        `PostHog has ${matches.length} managed "${TRIGGERS[trigger].label}" alerts (ids ${matches.map((m) => m.id).join(", ")}). Delete all but one in PostHog, then run this again.`,
      );
    }
    const live = matches[0];
    if (!live) {
      return body.enabled
        ? { trigger, action: "create", body }
        : { trigger, action: "none", reason: "disabled and not created" };
    }
    return comparableAlert(live) === comparableAlert(body)
      ? { trigger, action: "none", id: live.id, reason: "up to date" }
      : { trigger, action: "update", id: live.id, body };
  });
}

// ---------------------------------------------------------------- backtest

// Rows are [issueId, environment, lib, bucketStartSeconds, count]. Mirrors
// PostHog's detector (rust/cymbal spike_detection.rs): an issue spikes when
// its count in a 5-minute bucket reaches `threshold` AND is more than
// `multiplier` times its baseline. The baseline is the issue's mean over the
// previous 11 buckets, counting a bucket as zero only when the issue already
// existed and the project logged some exception in it; an issue with no
// history uses the project's mean exceptions per issue per bucket. After a
// spike the issue is snoozed. PostHog buckets by arrival time rather than
// event time, so results are close, not exact. Rows before `countFrom` (unix
// seconds) only warm up baselines and snoozes: their spikes aren't returned,
// so the first buckets of a backtest aren't compared with an empty history.
export function simulateSpikes(
  rows,
  { threshold, multiplier, snoozeMinutes, countFrom = -Infinity },
) {
  const issues = new Map();
  const team = new Map(); // bucket -> { exceptions, issues: Set }
  for (const [issue, env, , bucket, count] of rows) {
    if (!issues.has(issue))
      issues.set(issue, { buckets: new Map(), envs: new Map() });
    const entry = issues.get(issue);
    entry.buckets.set(bucket, (entry.buckets.get(bucket) ?? 0) + count);
    const envKey = `${bucket}`;
    const envCounts = entry.envs.get(envKey) ?? new Map();
    envCounts.set(env, (envCounts.get(env) ?? 0) + count);
    entry.envs.set(envKey, envCounts);
    const t = team.get(bucket) ?? { exceptions: 0, issues: new Set() };
    t.exceptions += count;
    t.issues.add(issue);
    team.set(bucket, t);
  }

  const teamBaseline = (bucket) => {
    const rates = [];
    for (let i = 1; i <= HISTORY_BUCKETS; i++) {
      const t = team.get(bucket - i * BUCKET_SECONDS);
      if (t) rates.push(t.exceptions / t.issues.size);
    }
    return rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : 0;
  };

  const fired = [];
  for (const [issue, { buckets, envs }] of issues) {
    const sorted = [...buckets.keys()].sort((a, b) => a - b);
    const firstBucket = sorted[0];
    let snoozedUntil = -Infinity;
    for (const bucket of sorted) {
      const count = buckets.get(bucket);
      if (count < threshold || bucket < snoozedUntil) continue;
      let sum = 0;
      let nonEmpty = 0;
      let quiet = 0;
      for (let i = 1; i <= HISTORY_BUCKETS; i++) {
        const past = bucket - i * BUCKET_SECONDS;
        const value = buckets.get(past);
        if (value !== undefined) {
          sum += value;
          nonEmpty += 1;
        } else if (past >= firstBucket && team.has(past)) {
          quiet += 1;
        }
      }
      const baseline =
        nonEmpty > 0 ? sum / (nonEmpty + quiet) : teamBaseline(bucket);
      if (count > baseline * multiplier) {
        const envCounts = envs.get(`${bucket}`);
        const env = [...envCounts.entries()].sort((a, b) => b[1] - a[1])[0][0];
        if (bucket >= countFrom)
          fired.push({ issue, bucket, count, baseline, env });
        snoozedUntil = bucket + snoozeMinutes * 60;
      }
    }
  }
  return fired.sort((a, b) => a.bucket - b.bucket);
}

// An estimate of the simulated spikes the spiking alert (`{ enabled, where }`)
// posts to Slack: none while it's disabled, otherwise those its `where` lets
// through. Each spike's `env` is the environment with the most events in its
// bucket, which stands in for PostHog's one sample exception, so a bucket that
// mixes environments can go either way.
export function postedSpikes(fired, spiking) {
  if (!spiking.enabled) return [];
  const environments = spiking.where?.environment;
  return environments
    ? fired.filter((f) => environments.includes(f.env))
    : fired;
}

// Roughly how many events a per-issue limit of `events` per `windowMinutes`
// would have dropped, using fixed clock-aligned windows. It can only count
// stored events: anything PostHog already dropped under an earlier limit is
// missing from the data, so the estimate can only be too low.
export function ingestionOverflow(rows, limit) {
  if (!limit) return { dropped: 0, issues: 0 };
  const windows = new Map();
  for (const [issue, , , bucket, count] of rows) {
    const window = Math.floor(bucket / (limit.windowMinutes * 60));
    const key = `${issue}|${window}`;
    windows.set(key, (windows.get(key) ?? 0) + count);
  }
  let dropped = 0;
  const issues = new Set();
  for (const [key, total] of windows) {
    if (total > limit.events) {
      dropped += total - limit.events;
      issues.add(key.split("|")[0]);
    }
  }
  return { dropped, issues: issues.size };
}

// ---------------------------------------------------------------- PostHog API

function client(config) {
  const key = process.env.POSTHOG_CLI_API_KEY;
  if (!key) {
    throw new Error(
      "POSTHOG_CLI_API_KEY is not set. Create a personal API key in PostHog (Settings -> Personal API keys) and export it.",
    );
  }
  const host = (process.env.POSTHOG_CLI_HOST || config.host).replace(/\/$/, "");
  // The key can change alert settings, so never send it unencrypted.
  if (!host.startsWith("https://"))
    throw new Error("POSTHOG_CLI_HOST must be an https:// URL");
  return createApi({ base: `${host}/api/projects/${config.projectId}`, key });
}

// Backtest queries scan a month of events, so the deadline is generous; it
// exists so a stalled connection fails instead of hanging an operator.
const REQUEST_TIMEOUT_MS = 120_000;

export function createApi({ base, key, timeoutMs = REQUEST_TIMEOUT_MS }) {
  return async (method, path, body) => {
    // One signal covers the request and reading the body, which can stall too.
    const signal = AbortSignal.timeout(timeoutMs);
    let res;
    let text;
    try {
      res = await fetch(`${base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      });
      text = await res.text();
    } catch (err) {
      if (err?.name === "TimeoutError" || err?.name === "AbortError") {
        throw new Error(
          `PostHog ${method} ${path} timed out after ${timeoutMs / 1000}s. If this was apply, run plan to see what was written.`,
        );
      }
      throw err;
    }
    if (!res.ok) {
      let detail = text.slice(0, 300);
      try {
        detail = JSON.parse(text).detail ?? detail;
      } catch {
        // Non-JSON error body: keep the raw prefix.
      }
      throw new Error(
        `PostHog ${method} ${path} failed (${res.status}): ${detail}`,
      );
    }
    return text ? JSON.parse(text) : null;
  };
}

function hogqlString(value) {
  return `'${String(value).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

async function hogql(api, query) {
  const res = await api("POST", "/query/", {
    query: { kind: "HogQLQuery", query },
  });
  return res.results;
}

async function listManagedAlerts(api) {
  const out = [];
  let path = "/hog_functions/?type=internal_destination&limit=200";
  while (path) {
    const page = await api("GET", path);
    out.push(
      ...page.results.filter((fn) =>
        (fn.description ?? "").startsWith(MANAGED_MARKER),
      ),
    );
    path = page.next
      ? page.next.slice(page.next.indexOf("/hog_functions/"))
      : null;
  }
  // The list leaves out `inputs`, which the diff needs.
  return Promise.all(out.map((fn) => api("GET", `/hog_functions/${fn.id}/`)));
}

async function slackIntegration(api, config) {
  const { results } = await api("GET", "/integrations/");
  const slack = results.filter((i) => i.kind === "slack");
  if (slack.length === 0) return null;
  if (slack.length > 1) {
    throw new Error(
      `PostHog has ${slack.length} Slack connections; remove the extra ones so it's clear which workspace alerts use.`,
    );
  }
  // The channel list can be partial in a large workspace, so a missing
  // channel is a warning; `test` proves delivery.
  const channels = await api("GET", `/integrations/${slack[0].id}/channels/`);
  const list = channels.channels ?? channels.results ?? [];
  if (!list.some((c) => c.id === config.slackChannel.id)) {
    console.warn(
      `warning: ${config.slackChannel.name} (${config.slackChannel.id}) isn't in the channel list PostHog returned. Check the id, invite the app if the channel is private, and run \`test\` after applying.`,
    );
  }
  return slack[0].id;
}

// ---------------------------------------------------------------- commands

// Flags each command accepts. Anything else is an error, so a typo or an
// override passed to `apply` can't be silently ignored.
const COMMAND_FLAGS = {
  backtest: ["days", "threshold", "multiplier", "snooze"],
  plan: ["check", "settings-only"],
  apply: ["settings-only"],
  test: [],
};
const BOOLEAN_FLAGS = new Set(["check", "settings-only"]);

export function parseFlags(command, argv) {
  const allowed = COMMAND_FLAGS[command] ?? [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) throw new Error(`Unexpected argument: ${arg}`);
    const name = arg.slice(2);
    if (!allowed.includes(name)) {
      throw new Error(
        `${command} doesn't take --${name}${allowed.length ? ` (it takes ${allowed.map((f) => `--${f}`).join(", ")})` : ""}`,
      );
    }
    if (BOOLEAN_FLAGS.has(name)) {
      flags[name] = true;
      continue;
    }
    const value = argv[i + 1];
    if (!/^[1-9]\d*$/.test(value ?? ""))
      throw new Error(`--${name} needs a whole number of at least 1`);
    flags[name] = Number(value);
    i += 1;
  }
  return flags;
}

async function backtest(config, flags) {
  const api = client(config);
  const days = flags.days ?? 30;
  const spike = {
    threshold: flags.threshold ?? config.spikeDetection.threshold,
    multiplier: flags.multiplier ?? config.spikeDetection.multiplier,
    snoozeMinutes: flags.snooze ?? config.spikeDetection.snoozeMinutes,
  };
  // Fetch enough history before the window to fill a baseline, plus one
  // snooze: a spike judged on incomplete history can only happen in the first
  // part, so any snooze it starts ends before the counted window.
  const warmupMinutes =
    (HISTORY_BUCKETS + 1) * (BUCKET_SECONDS / 60) + spike.snoozeMinutes;
  const countFrom = Math.floor(Date.now() / 1000) - days * 86400;
  const allRows = await hogql(
    api,
    `SELECT toString(properties.$exception_issue_id), coalesce(toString(properties.environment), '(none)'),
            coalesce(toString(properties.$lib), '(none)'),
            toUnixTimestamp(toStartOfFiveMinutes(timestamp)), count()
     FROM events
     WHERE event = '$exception' AND timestamp > now() - INTERVAL ${days * 1440 + warmupMinutes} MINUTE
       AND properties.$exception_issue_id IS NOT NULL
     GROUP BY 1, 2, 3, 4
     LIMIT ${HOGQL_ROW_LIMIT}`,
  );
  // A truncated result drops arbitrary buckets, which skews every baseline,
  // so refuse to report rather than print numbers that look complete.
  if (allRows.length >= HOGQL_ROW_LIMIT) {
    throw new Error(
      `The query hit its ${HOGQL_ROW_LIMIT}-row limit, so the result would be incomplete. Use fewer --days.`,
    );
  }
  const rows = allRows.filter((r) => r[3] >= countFrom);
  const total = rows.reduce((n, r) => n + r[4], 0);
  const fired = simulateSpikes(allRows, { ...spike, countFrom });
  const byEnv = {};
  for (const f of fired) byEnv[f.env] = (byEnv[f.env] ?? 0) + 1;
  const daysWithAlerts = new Set(
    fired.map((f) => new Date(f.bucket * 1000).toISOString().slice(0, 10)),
  );

  // PostHog filters a new-issue alert on the properties of the issue's first
  // exception, so match them the same way.
  const where = Object.entries(config.alerts.created.where ?? {});
  const firstProps = where
    .map(
      ([key], i) => `, argMin(toString(properties.${key}), timestamp) AS p${i}`,
    )
    .join("");
  const conditions = where
    .map(
      ([, values], i) =>
        ` AND p${i} IN (${values.map(hogqlString).join(", ")})`,
    )
    .join("");
  const created = await hogql(
    api,
    `SELECT count() FROM (
       SELECT properties.$exception_issue_id AS issue, min(timestamp) AS first_seen${firstProps}
       FROM events
       WHERE event = '$exception' AND properties.$exception_issue_id IS NOT NULL
       GROUP BY issue)
     WHERE first_seen > now() - INTERVAL ${days} DAY${conditions}`,
  );
  const overflow = ingestionOverflow(rows, config.perIssueIngestionLimit);

  console.log(
    `Last ${days} days: ${total} exceptions in ${new Set(rows.map((r) => r[0])).size} issues.`,
  );
  console.log(
    `\nSpiking (threshold ${spike.threshold}, ${spike.multiplier}x baseline, snooze ${spike.snoozeMinutes} min): ` +
      `${fired.length} alerts on ${daysWithAlerts.size} days. By environment: ${JSON.stringify(byEnv)}`,
  );
  const spiking = config.alerts.spiking;
  if (spiking.where || !spiking.enabled) {
    console.log(
      `  Posted to Slack, estimated (${spiking.enabled ? `where ${JSON.stringify(spiking.where)}` : "alert off"}): ${postedSpikes(fired, spiking).length}. ` +
        "Each spike counts as its bucket's most common environment; PostHog checks one sample exception, so mixed buckets can differ.",
    );
  }
  for (const f of fired) {
    console.log(
      `  ${new Date(f.bucket * 1000).toISOString().slice(0, 16)}Z  ${f.env.padEnd(8)} ${String(f.count).padStart(5)} in 5 min (baseline ${f.baseline.toFixed(1)})  issue ${f.issue}`,
    );
  }
  console.log(
    `\nNew-issue alert (${config.alerts.created.enabled ? "on" : "off"}, where ${JSON.stringify(where)}): ` +
      `${created[0][0]} alerts.`,
  );
  console.log(
    "Reopened alert: depends on which issues people mark resolved, so it can't be backtested.",
  );
  const limit = config.perIssueIngestionLimit;
  console.log(
    limit
      ? `\nIngestion limit (${limit.events} per issue per ${limit.windowMinutes} min): would have dropped about ${overflow.dropped} events from ${overflow.issues} issues. ` +
          "This is an estimate from stored events; anything PostHog already dropped under the limit isn't counted."
      : "\nIngestion limit: off.",
  );
}

// Reads PostHog and lists what differs from the config. `integrationId` is
// looked up once per run and passed back in when re-reading after a write.
async function readState(api, config, { settingsOnly, integrationId }) {
  const desired = desiredSettings(config);
  const [liveSpike, liveSettings] = await Promise.all([
    api("GET", "/error_tracking/spike_detection_config/"),
    api("GET", "/error_tracking/settings/retrieve_settings/"),
  ]);
  const spikeChanges = diffObject(liveSpike, desired.spike, "spike detection ");
  const ingestionChanges = diffObject(
    liveSettings,
    desired.ingestion,
    "ingestion ",
  );

  let alertPlan = [];
  if (!settingsOnly) {
    alertPlan = planAlerts(
      desiredAlerts(config, integrationId),
      await listManagedAlerts(api),
    );
  }

  const changes = [
    ...spikeChanges,
    ...ingestionChanges,
    ...alertPlan
      .filter((a) => a.action !== "none")
      .map(
        (a) =>
          `${a.action} alert "${a.body.name}" (${a.body.enabled ? "enabled" : "disabled"})`,
      ),
  ];
  return { desired, spikeChanges, ingestionChanges, alertPlan, changes };
}

export async function plan(
  config,
  { write, settingsOnly, api = client(config) },
) {
  let integrationId = null;
  if (!settingsOnly) {
    integrationId = await slackIntegration(api, config);
    if (integrationId === null) {
      throw new Error(
        "PostHog isn't connected to Slack yet (docs/ALERTING.md says how). Use --settings-only to apply the spike and ingestion settings without the alerts.",
      );
    }
  }
  const state = await readState(api, config, { settingsOnly, integrationId });
  const { desired, spikeChanges, ingestionChanges, alertPlan, changes } = state;
  for (const a of alertPlan.filter((a) => a.action === "none")) {
    console.log(`alert ${a.trigger}: ${a.reason}`);
  }
  if (changes.length === 0) {
    console.log("PostHog already matches the config.");
    return false;
  }
  console.log(
    `${write ? "Applying" : "Would apply"}:\n  ${changes.join("\n  ")}`,
  );
  // True means the read found drift. Callers that pass --check exit 2;
  // `plan` without --check still exits 0, because a difference is what
  // `apply` is about to write.
  if (!write) return true;

  try {
    // PATCH only the fields this config owns, so other settings stay as they are.
    if (spikeChanges.length)
      await api(
        "PATCH",
        "/error_tracking/spike_detection_config/update_config/",
        desired.spike,
      );
    if (ingestionChanges.length)
      await api(
        "PATCH",
        "/error_tracking/settings/update_settings/",
        desired.ingestion,
      );
    for (const a of alertPlan) {
      if (a.action === "create") await api("POST", "/hog_functions/", a.body);
      if (a.action === "update")
        await api("PATCH", `/hog_functions/${a.id}/`, a.body);
    }
  } catch (err) {
    throw new Error(
      `${err.message}\nSome changes may already be applied; run plan to see what's left.`,
      { cause: err },
    );
  }

  // A 2xx doesn't prove PostHog stored every field (it could ignore a renamed
  // key), so read it back and fail if anything still differs.
  const after = await readState(api, config, { settingsOnly, integrationId });
  if (after.changes.length) {
    throw new Error(
      `PostHog accepted the changes but still differs from the config:\n  ${after.changes.join("\n  ")}`,
    );
  }
  console.log("Done.");
  return false;
}

// The spike event `test` sends. It carries the first environment the spiking
// alert filters on, so the alert's own filter lets it through to Slack.
export function sampleSpikeEvent(config, now) {
  const environment = config.alerts.spiking.where?.environment?.[0];
  return {
    uuid: "00000000-0000-0000-0000-000000000000",
    event: TRIGGERS.spiking.event,
    distinct_id: "alerts-test",
    timestamp: now.toISOString(),
    properties: {
      name: "Test alert",
      description: "Sent by scripts/posthog/alerts.mjs test. No action needed.",
      fingerprint: "alerts-test",
      exception_timestamp: now.toISOString(),
      current_bucket_value: 42,
      computed_baseline: 2,
      ...(environment === undefined ? {} : { environment }),
    },
  };
}

async function sendTest(config) {
  if (!config.alerts.spiking.enabled)
    throw new Error(
      "alerts.spiking is disabled in alerts.config.json, so there's no alert to test.",
    );
  const api = client(config);
  // Only test an alert that matches the config, so a pass means the
  // configured channel works, not some older copy of the alert.
  const integrationId = await slackIntegration(api, config);
  if (integrationId === null)
    throw new Error("PostHog isn't connected to Slack yet.");
  const spiking = planAlerts(
    desiredAlerts(config, integrationId),
    await listManagedAlerts(api),
  ).find((a) => a.trigger === "spiking");
  if (spiking.action !== "none" || !spiking.id)
    throw new Error(
      "The spiking alert in PostHog doesn't match the config; run apply first.",
    );
  const res = await api("POST", `/hog_functions/${spiking.id}/invocations/`, {
    mock_async_functions: false,
    globals: { event: sampleSpikeEvent(config, new Date()) },
  });
  const failed = res.status !== "success";
  for (const log of res.logs ?? [])
    console.log(`  ${log.level}: ${log.message}`);
  if (failed) throw new Error(`Test message failed (status ${res.status}).`);
  console.log(`Test message sent to ${config.slackChannel.name}.`);
}

// Returns a process exit code. 2 is reserved for `plan --check` finding
// drift; a thrown error is a failure and the caller exits 1.
export async function run(argv, { api } = {}) {
  const [command, ...rest] = argv;
  const configPath = join(
    dirname(fileURLToPath(import.meta.url)),
    "alerts.config.json",
  );
  const config = loadConfig(configPath);
  const flags = parseFlags(command, rest);
  switch (command) {
    case "backtest":
      await backtest(config, flags);
      return 0;
    case "plan": {
      const drifted = await plan(config, {
        write: false,
        settingsOnly: flags["settings-only"],
        ...(api ? { api } : {}),
      });
      return flags.check && drifted ? 2 : 0;
    }
    case "apply":
      await plan(config, {
        write: true,
        settingsOnly: flags["settings-only"],
        ...(api ? { api } : {}),
      });
      return 0;
    case "test":
      await sendTest(config);
      return 0;
    default:
      throw new Error(
        "Usage: node scripts/posthog/alerts.mjs <backtest|plan|apply|test> [flags]",
      );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  run(process.argv.slice(2))
    .then((code) => {
      if (code) process.exit(code);
    })
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
