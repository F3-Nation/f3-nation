// Tests for scripts/posthog/alerts.mjs: config validation, the spike
// simulation that backtests thresholds, and the plan that decides what
// `apply` writes to PostHog. Run: node --test scripts/posthog/alerts.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";

import {
  createApi,
  desiredAlerts,
  desiredSettings,
  diffObject,
  ingestionOverflow,
  parseFlags,
  planAlerts,
  simulateSpikes,
  validateConfig,
} from "./alerts.mjs";

const committed = JSON.parse(
  readFileSync(new URL("./alerts.config.json", import.meta.url), "utf8"),
);
const clone = () => structuredClone(committed);
const B = 300; // one 5-minute bucket, in seconds
const spike = { threshold: 10, multiplier: 5, snoozeMinutes: 60 };
const row = (issue, bucket, count, env = "prod") => [
  issue,
  env,
  "web",
  bucket * B,
  count,
];

test("the committed config is valid", () => {
  assert.deepEqual(validateConfig(committed), []);
});

test("config validation rejects bad values", () => {
  const badChannel = clone();
  badChannel.slackChannel.id = "#prod-alerts";
  assert.match(validateConfig(badChannel).join(), /slackChannel\.id/);

  const zeroThreshold = clone();
  zeroThreshold.spikeDetection.threshold = 0;
  assert.match(
    validateConfig(zeroThreshold).join(),
    /spikeDetection\.threshold/,
  );

  const spikingFilter = clone();
  spikingFilter.alerts.spiking.where = { environment: ["prod"] };
  assert.match(
    validateConfig(spikingFilter).join(),
    /spiking can't have a where/,
  );

  const injected = clone();
  injected.alerts.created.where = { "x) OR 1=1 --": ["a"] };
  assert.match(validateConfig(injected).join(), /invalid property name/);

  const missing = clone();
  delete missing.alerts.reopened;
  assert.match(validateConfig(missing).join(), /alerts\.reopened is missing/);
});

test("a null ingestion limit is valid and clears the limit", () => {
  const config = clone();
  config.perIssueIngestionLimit = null;
  assert.deepEqual(validateConfig(config), []);
  assert.deepEqual(desiredSettings(config).ingestion, {
    per_issue_rate_limit_value: null,
    per_issue_rate_limit_bucket_size_minutes: null,
  });
});

test("no spike below the threshold, even far above baseline", () => {
  const rows = [row("a", 0, 1), row("a", 5, 9)];
  assert.deepEqual(simulateSpikes(rows, spike), []);
});

test("no spike when the count doesn't beat the multiplier", () => {
  // Steady 4 per bucket, then 20: baseline 4, and 20 is not more than 5 x 4.
  const rows = [
    ...Array.from({ length: 11 }, (_, i) => row("a", i, 4)),
    row("a", 11, 20),
  ];
  assert.deepEqual(simulateSpikes(rows, spike), []);
});

test("quiet buckets count as zero once the issue exists", () => {
  // The issue has 2 events, then 6 quiet buckets in which the project logged
  // other exceptions, then 12. Baseline = 2 / (1 + 6) ≈ 0.29, so 12 spikes.
  // Without the quiet buckets the baseline would be 2 and 12 wouldn't spike.
  const rows = [
    row("a", 0, 2),
    ...[1, 2, 3, 4, 5, 6].map((b) => row("other", b, 1)),
    row("a", 7, 12),
  ];
  const fired = simulateSpikes(rows, spike);
  assert.equal(fired.length, 1);
  assert.equal(fired[0].issue, "a");
  assert.ok(Math.abs(fired[0].baseline - 2 / 7) < 1e-9);
});

test("buckets from before the issue existed don't count as quiet", () => {
  // The project was busy in buckets 0-4, but issue "a" first appears in
  // bucket 5 with 3. Its baseline is 3, so 12 in bucket 6 is not a spike.
  // Counting buckets 0-4 as quiet would drop the baseline to 0.5 and fire.
  const rows = [
    ...[0, 1, 2, 3, 4].map((b) => row("other", b, 1)),
    row("a", 5, 3),
    row("a", 6, 12),
  ];
  assert.deepEqual(simulateSpikes(rows, spike), []);
});

test("a new issue with no history uses the project baseline", () => {
  // Another issue logs 3 per bucket, so the project baseline is 3 and a new
  // issue needs more than 15 to spike.
  const background = Array.from({ length: 11 }, (_, i) => row("other", i, 3));
  assert.equal(
    simulateSpikes([...background, row("new", 11, 15)], spike).length,
    0,
  );
  const fired = simulateSpikes([...background, row("new", 11, 16)], spike);
  assert.deepEqual(
    fired.map((f) => [f.issue, f.baseline]),
    [["new", 3]],
  );
});

test("snooze suppresses repeats for the same issue until it ends", () => {
  // Spikes at buckets 0, 6 (30 min later, snoozed) and 12 (60 min, allowed).
  const rows = [row("a", 0, 50), row("a", 6, 500), row("a", 12, 5000)];
  assert.deepEqual(
    simulateSpikes(rows, spike).map((f) => f.bucket / B),
    [0, 12],
  );
});

test("a spike reports the environment with the most events", () => {
  const rows = [row("a", 0, 4, "branch"), row("a", 0, 30, "prod")];
  assert.equal(simulateSpikes(rows, spike)[0].env, "prod");
});

test("ingestion overflow counts events over the per-issue window limit", () => {
  const limit = { events: 100, windowMinutes: 60 };
  // Buckets 0-11 are one hour: 60 + 70 = 130, so 30 dropped. Bucket 12 starts
  // the next hour.
  const rows = [
    row("a", 0, 60),
    row("a", 11, 70),
    row("a", 12, 100),
    row("b", 0, 99),
  ];
  assert.deepEqual(ingestionOverflow(rows, limit), { dropped: 30, issues: 1 });
  assert.deepEqual(ingestionOverflow(rows, null), { dropped: 0, issues: 0 });
});

test("alerts post to the configured channel and filter only where allowed", () => {
  const alerts = Object.fromEntries(
    desiredAlerts(committed, 42).map((a) => [a.trigger, a.body]),
  );
  assert.equal(alerts.spiking.inputs.slack_workspace.value, 42);
  assert.equal(alerts.spiking.inputs.channel.value, committed.slackChannel.id);
  assert.equal(alerts.spiking.filters.properties, undefined);
  assert.deepEqual(alerts.reopened.filters.properties, [
    { key: "environment", value: ["prod"], operator: "exact", type: "event" },
  ]);
  assert.equal(
    alerts.reopened.filters.events[0].id,
    "$error_tracking_issue_reopened",
  );
  assert.equal(alerts.created.enabled, committed.alerts.created.enabled);
  assert.match(
    alerts.spiking.description,
    /^Managed by scripts\/posthog\/alerts\.mjs/,
  );
});

test("the plan creates, updates or leaves each alert", () => {
  const config = clone();
  config.alerts.created.enabled = false;
  const desired = desiredAlerts(config, 42);
  const byTrigger = (plan) =>
    Object.fromEntries(plan.map((p) => [p.trigger, p.action]));

  assert.deepEqual(byTrigger(planAlerts(desired, [])), {
    spiking: "create",
    reopened: "create",
    created: "none",
  });

  const live = desired.map((d, i) => ({
    id: `id${i}`,
    ...structuredClone(d.body),
  }));
  assert.deepEqual(byTrigger(planAlerts(desired, live)), {
    spiking: "none",
    reopened: "none",
    created: "none",
  });

  live[0].inputs.channel.value = "C999";
  live[2].enabled = true;
  const changed = planAlerts(desired, live);
  assert.deepEqual(byTrigger(changed), {
    spiking: "update",
    reopened: "none",
    created: "update",
  });
  assert.equal(changed[0].id, "id0");
});

test("settings diff lists only fields that differ", () => {
  assert.deepEqual(
    diffObject(
      { threshold: 20, multiplier: 10 },
      { threshold: 20, multiplier: 5 },
    ),
    ["multiplier: 10 -> 5"],
  );
  assert.deepEqual(diffObject(null, { a: 1 }), ["a: null -> 1"]);
});

test("a field PostHog leaves out matches a config value of null", () => {
  assert.deepEqual(diffObject({}, { per_issue_rate_limit_value: null }), []);
});

test("two managed alerts for one trigger stop the plan", () => {
  const desired = desiredAlerts(committed, 42);
  const spiking = desired[0].body;
  assert.throws(
    () =>
      planAlerts(desired, [
        { id: "x", ...structuredClone(spiking) },
        { id: "y", ...structuredClone(spiking) },
      ]),
    /2 managed "Issue spiking" alerts \(ids x, y\)/,
  );
});

test("headers built from issue names stay under Slack's 150-character limit", () => {
  for (const { trigger, body } of desiredAlerts(committed, 42)) {
    const header = body.inputs.blocks.value.find((b) => b.type === "header");
    if (trigger === "spiking") continue; // a fixed header, no issue name
    assert.match(
      header.text.text,
      /substring\(event\.properties\.name, 1, 140\)/,
    );
  }
});

test("flags are checked against the command", () => {
  assert.deepEqual(
    parseFlags("backtest", ["--days", "7", "--threshold", "15"]),
    {
      days: 7,
      threshold: 15,
    },
  );
  assert.deepEqual(parseFlags("apply", ["--settings-only"]), {
    "settings-only": true,
  });
  assert.throws(
    () => parseFlags("backtest", ["--day", "7"]),
    /doesn't take --day/,
  );
  assert.throws(
    () => parseFlags("apply", ["--threshold", "15"]),
    /doesn't take --threshold/,
  );
  assert.throws(() => parseFlags("backtest", ["--days", "0"]), /at least 1/);
  assert.throws(() => parseFlags("backtest", ["--days"]), /at least 1/);
});

test("rows before countFrom warm up baselines but report no spikes", () => {
  // A steady 20 per bucket: the first bucket spikes against an empty history,
  // but with warm-up rows the counted window sees a baseline of 20 and no spike.
  const rows = Array.from({ length: 24 }, (_, i) => row("a", i, 20));
  assert.equal(simulateSpikes(rows, spike).length, 1);
  assert.deepEqual(simulateSpikes(rows, { ...spike, countFrom: 12 * B }), []);
});

test("a snooze that starts in the warm-up carries into the counted window", () => {
  // Spike at bucket 10 (warm-up) snoozes until bucket 22; bucket 14 is quiet.
  const rows = [row("a", 10, 50), row("a", 14, 5000), row("a", 22, 50000)];
  assert.deepEqual(
    simulateSpikes(rows, { ...spike, countFrom: 12 * B }).map(
      (f) => f.bucket / B,
    ),
    [22],
  );
});

test("a changed property type counts as drift", () => {
  const desired = desiredAlerts(committed, 42);
  const live = desired.map((d, i) => ({
    id: `id${i}`,
    ...structuredClone(d.body),
  }));
  live[1].filters.properties[0].type = "person";
  assert.equal(planAlerts(desired, live)[1].action, "update");
});

test("managed alerts are matched by their tag, not their event filter", () => {
  const desired = desiredAlerts(committed, 42);
  const live = desired.map((d, i) => ({
    id: `id${i}`,
    ...structuredClone(d.body),
  }));
  live[0].filters.events = [{ id: "$pageview", type: "events" }];
  const plan = planAlerts(desired, live);
  assert.equal(plan[0].action, "update");
  assert.equal(plan[0].id, "id0");
});

test("a managed alert without a known tag stops the plan", () => {
  const desired = desiredAlerts(committed, 42);
  const orphan = {
    id: "old",
    ...structuredClone(desired[0].body),
    description: "Managed by scripts/posthog/alerts.mjs: old format",
  };
  assert.throws(() => planAlerts(desired, [orphan]), /can't place \(ids old\)/);
});

test("a PostHog response that stalls mid-body times out", async () => {
  const server = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.write("{");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const api = createApi({
      base: `http://127.0.0.1:${server.address().port}`,
      key: "test",
      timeoutMs: 200,
    });
    await assert.rejects(api("GET", "/x/"), /timed out after 0\.2s/);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("blocks that come back with reordered keys aren't drift", () => {
  const desired = desiredAlerts(committed, 42);
  const reorder = (value) =>
    Array.isArray(value)
      ? value.map(reorder)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.keys(value)
              .reverse()
              .map((k) => [k, reorder(value[k])]),
          )
        : value;
  const live = desired.map((d, i) => {
    const body = structuredClone(d.body);
    body.inputs.blocks.value = reorder(body.inputs.blocks.value);
    return { id: `id${i}`, ...body };
  });
  assert.deepEqual(
    planAlerts(desired, live).map((p) => p.action),
    ["none", "none", "none"],
  );
});
