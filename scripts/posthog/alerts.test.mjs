// Tests for scripts/posthog/alerts.mjs: config validation, the spike
// simulation that backtests thresholds, and the plan that decides what
// `apply` writes to PostHog. Run: node --test scripts/posthog/alerts.test.mjs
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  createApi,
  desiredAlerts,
  desiredSettings,
  diffObject,
  ingestionOverflow,
  parseFlags,
  plan,
  planAlerts,
  postedSpikes,
  sampleSpikeEvent,
  run,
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

  const spikingLibFilter = clone();
  spikingLibFilter.alerts.spiking.where = { $lib: ["posthog-node"] };
  assert.match(
    validateConfig(spikingLibFilter).join(),
    /alerts\.spiking\.where can only filter environment/,
  );

  const injected = clone();
  injected.alerts.created.where = { "x) OR 1=1 --": ["a"] };
  assert.match(validateConfig(injected).join(), /invalid property name/);

  const missing = clone();
  delete missing.alerts.reopened;
  assert.match(validateConfig(missing).join(), /alerts\.reopened is missing/);

  const stringEnabled = clone();
  stringEnabled.alerts.created.enabled = "false";
  assert.match(
    validateConfig(stringEnabled).join(),
    /alerts\.created\.enabled must be true or false/,
  );

  const emptyWhere = clone();
  emptyWhere.alerts.reopened.where.environment = [];
  assert.match(validateConfig(emptyWhere).join(), /must be a non-empty list/);
});

test("settings map each config value to its PostHog field", () => {
  // Five different numbers, so swapping any two fields fails.
  const config = clone();
  config.spikeDetection = { threshold: 11, multiplier: 3, snoozeMinutes: 45 };
  config.perIssueIngestionLimit = { events: 700, windowMinutes: 30 };
  assert.deepEqual(desiredSettings(config), {
    spike: { threshold: 11, multiplier: 3, snooze_duration_minutes: 45 },
    ingestion: {
      per_issue_rate_limit_value: 700,
      per_issue_rate_limit_bucket_size_minutes: 30,
    },
  });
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
  assert.deepEqual(alerts.spiking.filters.properties, [
    { key: "environment", value: ["prod"], operator: "exact", type: "event" },
  ]);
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

test("limiting spiking to prod updates only the spiking alert", () => {
  const before = clone();
  delete before.alerts.spiking.where;
  const live = desiredAlerts(before, 42).map((d, i) => ({
    id: `id${i}`,
    ...structuredClone(d.body),
  }));
  const actions = Object.fromEntries(
    planAlerts(desiredAlerts(committed, 42), live).map((a) => [
      a.trigger,
      a.action,
    ]),
  );
  assert.deepEqual(actions, {
    spiking: "update",
    reopened: "none",
    created: "none",
  });
});

test("a backtest posts only the spikes the spiking filter lets through", () => {
  const fired = [
    { issue: "a", env: "prod" },
    { issue: "b", env: "staging" },
    { issue: "c", env: "branch" },
  ];
  const prodOnly = { enabled: true, where: { environment: ["prod"] } };
  assert.deepEqual(
    postedSpikes(fired, prodOnly).map((f) => f.issue),
    ["a"],
  );
  assert.equal(postedSpikes(fired, { enabled: true }).length, 3);
});

test("a disabled spiking alert posts nothing in a backtest", () => {
  const fired = [{ issue: "a", env: "prod" }];
  assert.deepEqual(
    postedSpikes(fired, { enabled: false, where: { environment: ["prod"] } }),
    [],
  );
  assert.deepEqual(postedSpikes(fired, { enabled: false }), []);
});

test("a staging spike snoozes the issue for production too", () => {
  // PostHog snoozes per issue, not per environment (docs/ALERTING.md,
  // "Environments"), so the production burst inside the snooze posts nothing.
  // 400 is well over 5 x the staging bucket, so it spikes without the snooze.
  const rows = [row("shared", 0, 40, "staging"), row("shared", 4, 400)];
  const envs = (snoozeMinutes) =>
    simulateSpikes(rows, { ...spike, snoozeMinutes }).map((f) => f.env);
  assert.deepEqual(envs(0), ["staging", "prod"]);
  assert.deepEqual(envs(60), ["staging"]);
  const fired = simulateSpikes(rows, spike);
  assert.deepEqual(
    postedSpikes(fired, { enabled: true, where: { environment: ["prod"] } }),
    [],
  );
});

test("the test message matches the spiking alert's environment filter", () => {
  const event = sampleSpikeEvent(clone(), new Date("2026-12-18T19:00:00Z"));
  assert.equal(event.properties.environment, "prod");
  const unfiltered = clone();
  delete unfiltered.alerts.spiking.where;
  assert.equal(
    "environment" in sampleSpikeEvent(unfiltered, new Date()).properties,
    false,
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
    assert.equal(header.text.type, "plain_text");
    assert.match(
      header.text.text,
      /substring\(event\.properties\.name, 1, 140\)/,
    );
  }
});

test("exception text is never read as Slack formatting", () => {
  // Anyone can send a browser exception, so its name and description must not
  // be able to add links or @channel pings.
  const texts = (block) =>
    [block.text, ...(block.elements ?? [])].filter(
      (t) => t && typeof t === "object" && "type" in t,
    );
  for (const { trigger, body } of desiredAlerts(committed, 42)) {
    const shown = body.inputs.blocks.value
      .flatMap(texts)
      .filter((t) => /event\.properties\.(name|description)/.test(t.text));
    assert.ok(shown.length > 0, trigger);
    for (const t of shown) {
      assert.equal(t.type, "plain_text", `${trigger}: ${t.text}`);
      assert.doesNotMatch(t.text, /```/);
    }
    const description = shown.find((t) =>
      t.text.includes("event.properties.description"),
    );
    assert.match(
      description.text,
      /substring\(event\.properties\.description, 1, \d+\)/,
    );
    // The notification fallback is mrkdwn, so the name is escaped there.
    const fallback = body.inputs.text.value;
    assert.ok(
      fallback.includes(
        "{replaceAll(replaceAll(replaceAll(event.properties.name, '&', '&amp;'), '<', '&lt;'), '>', '&gt;')}",
      ),
      fallback,
    );
    assert.doesNotMatch(fallback, /\{event\.properties\.name\}/);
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

test("every field the script owns counts as drift", () => {
  const desired = desiredAlerts(committed, 42);
  const fresh = () =>
    desired.map((d, i) => ({ id: `id${i}`, ...structuredClone(d.body) }));
  // Index 1 is the reopened alert, enabled and with a where filter.
  const edits = [
    (l) => (l[1].name = "renamed"),
    (l) => (l[1].description = l[1].description + " edited"),
    (l) => (l[1].enabled = false),
    (l) => (l[1].filters.events[0].id = "$pageview"),
    (l) => (l[1].filters.properties[0].key = "$lib"),
    (l) => (l[1].filters.properties[0].value = ["staging"]),
    (l) => (l[1].filters.properties[0].operator = "icontains"),
    (l) => (l[1].filters.properties[0].type = "person"),
    (l) => (l[1].inputs.slack_workspace.value = 7),
    (l) => (l[1].inputs.channel.value = "C999"),
    (l) => (l[1].inputs.text.value = "edited"),
    (l) => (l[1].inputs.blocks.value[0].text.text = "edited"),
    (l) => l[1].inputs.blocks.value.reverse(),
  ];
  for (const edit of edits) {
    const live = fresh();
    edit(live);
    assert.equal(planAlerts(desired, live)[1].action, "update", String(edit));
  }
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
  const server = createHttpServer((_req, res) => {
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

// An in-memory PostHog for plan/apply. Settings PATCHes store only the keys
// listed in `keep`, to imitate an endpoint that ignores a field.
function fakePostHog({ keep, failOn } = {}) {
  const spike = {};
  const settings = {};
  const fns = new Map();
  const calls = [];
  const store = (target, body) => {
    for (const [k, v] of Object.entries(body))
      if (!keep || keep.includes(k)) target[k] = v;
  };
  const api = async (method, path, body) => {
    calls.push(`${method} ${path}`);
    if (failOn === `${method} ${path}`) throw new Error("PostHog said no");
    if (path === "/integrations/")
      return { results: [{ id: 42, kind: "slack" }] };
    if (path === "/integrations/42/channels/")
      return { channels: [{ id: committed.slackChannel.id }] };
    if (path === "/error_tracking/spike_detection_config/") return spike;
    if (path === "/error_tracking/settings/retrieve_settings/") return settings;
    if (path.endsWith("/update_config/")) return store(spike, body);
    if (path.endsWith("/update_settings/")) return store(settings, body);
    if (method === "GET" && path.startsWith("/hog_functions/?"))
      return { results: [...fns.values()], next: null };
    if (method === "POST" && path === "/hog_functions/") {
      const id = `fn${fns.size}`;
      fns.set(id, { id, ...structuredClone(body) });
      return fns.get(id);
    }
    const id = path.split("/")[2];
    if (method === "GET") return structuredClone(fns.get(id));
    if (method === "PATCH") return Object.assign(fns.get(id), body);
    throw new Error(`unexpected ${method} ${path}`);
  };
  return { api, calls };
}

async function quietly(fn) {
  const log = console.log;
  const lines = [];
  console.log = (...args) => lines.push(args.join(" "));
  try {
    await fn();
  } finally {
    console.log = log;
  }
  return lines;
}

test("apply reads PostHog back and ends with Done when it matches", async () => {
  const { api } = fakePostHog();
  const lines = await quietly(() =>
    plan(committed, { write: true, settingsOnly: false, api }),
  );
  assert.equal(lines.at(-1), "Done.");
  const again = await quietly(() =>
    plan(committed, { write: false, settingsOnly: false, api }),
  );
  assert.ok(again.includes("PostHog already matches the config."), again);
});

test("apply fails when PostHog accepts a write but doesn't store it", async () => {
  // The spike endpoint drops `multiplier`, so it still differs afterwards.
  const { api } = fakePostHog({
    keep: [
      "threshold",
      "snooze_duration_minutes",
      "per_issue_rate_limit_value",
      "per_issue_rate_limit_bucket_size_minutes",
    ],
  });
  await assert.rejects(
    quietly(() => plan(committed, { write: true, settingsOnly: true, api })),
    new RegExp(
      `still differs from the config:\\n {2}spike detection multiplier: null -> ${committed.spikeDetection.multiplier}\\b`,
    ),
  );
});

test("a failed write says earlier changes may already be applied", async () => {
  const { api, calls } = fakePostHog({
    failOn: "PATCH /error_tracking/settings/update_settings/",
  });
  await assert.rejects(
    quietly(() => plan(committed, { write: true, settingsOnly: true, api })),
    /PostHog said no\nSome changes may already be applied; run plan/,
  );
  assert.ok(
    calls.includes(
      "PATCH /error_tracking/spike_detection_config/update_config/",
    ),
  );
});

test("plan --check exits 2 when PostHog differs from the config", async () => {
  const { api } = fakePostHog();
  let code = 0;
  const lines = await quietly(async () => {
    code = await run(["plan", "--check"], { api });
  });
  assert.equal(code, 2);
  assert.match(lines.join("\n"), /Would apply:/);
});

test("plan without --check exits 0 even when PostHog differs", async () => {
  const { api } = fakePostHog();
  let code = 1;
  const lines = await quietly(async () => {
    code = await run(["plan"], { api });
  });
  assert.equal(code, 0);
  assert.match(lines.join("\n"), /Would apply:/);
});

test("plan --check exits 0 when PostHog matches the config", async () => {
  const { api } = fakePostHog();
  await quietly(() =>
    plan(committed, { write: true, settingsOnly: false, api }),
  );
  let code = 1;
  const lines = await quietly(async () => {
    code = await run(["plan", "--check"], { api });
  });
  assert.equal(code, 0);
  assert.ok(lines.includes("PostHog already matches the config."), lines);
});

test("--check is rejected on commands other than plan", () => {
  assert.deepEqual(parseFlags("plan", ["--check"]), { check: true });
  for (const command of ["backtest", "apply", "test"]) {
    assert.throws(
      () => parseFlags(command, ["--check"]),
      /doesn't take --check/,
    );
  }
});

test("plan --check still throws when reading PostHog fails", async () => {
  const api = async () => {
    throw new Error("PostHog said no");
  };
  await assert.rejects(
    () => run(["plan", "--check"], { api }),
    /PostHog said no/,
  );
});

const cli = fileURLToPath(new URL("./alerts.mjs", import.meta.url));

test("the CLI process exits 1 when the API key is missing", () => {
  const result = spawnSync(process.execPath, [cli, "plan", "--check"], {
    env: { ...process.env, POSTHOG_CLI_API_KEY: "" },
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /POSTHOG_CLI_API_KEY is not set/);
});

test("the CLI process exits 2 when plan --check finds a difference", async () => {
  const dir = mkdtempSync(join(tmpdir(), "posthog-cli-"));
  const preload = join(dir, "fetch-stub.mjs");
  // Loaded before the CLI. PostHog answers {} for every request, so the
  // settings differ from the config and plan --check exits 2. Nothing is
  // contacted, and the test does not need openssl.
  writeFileSync(
    preload,
    'globalThis.fetch = async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } });\n',
  );
  const child = spawn(
    process.execPath,
    [
      "--import",
      pathToFileURL(preload).href,
      cli,
      "plan",
      "--check",
      "--settings-only",
    ],
    {
      env: {
        PATH: process.env.PATH,
        POSTHOG_CLI_API_KEY: "test-key",
        POSTHOG_CLI_HOST: "https://alerts.test.invalid",
      },
    },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const status = await new Promise((resolve) => {
    child.on("close", resolve);
  });
  assert.equal(status, 2, `${stdout}\n${stderr}`);
});
