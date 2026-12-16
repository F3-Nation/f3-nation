// node --test scripts/posthog/apply-gate.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

import { decideApply, skipWarning } from "./apply-gate.mjs";

const same = {
  "scripts/posthog/alerts.config.json": { run: "aaa", tip: "aaa" },
  "scripts/posthog/alerts.mjs": { run: "bbb", tip: "bbb" },
};

test("an unrelated commit on main still applies", () => {
  const decision = decideApply({
    runSha: "1111111",
    tipSha: "2222222",
    blobsByPath: same,
  });
  assert.deepEqual(decision, { apply: true, changed: [] });
});

test("a newer alert config on main skips this run", () => {
  const decision = decideApply({
    runSha: "1111111",
    tipSha: "2222222",
    blobsByPath: {
      ...same,
      "scripts/posthog/alerts.config.json": { run: "old", tip: "new" },
    },
  });
  assert.equal(decision.apply, false);
  assert.deepEqual(decision.changed, ["scripts/posthog/alerts.config.json"]);
  assert.match(
    skipWarning({
      runSha: "1111111",
      tipSha: "2222222",
      changed: decision.changed,
    }),
    /alerts\.config\.json changed since 1111111/,
  );
});

test("a newer alerts.mjs on main skips this run", () => {
  const decision = decideApply({
    runSha: "1111111",
    tipSha: "2222222",
    blobsByPath: {
      ...same,
      "scripts/posthog/alerts.mjs": { run: "old", tip: "new" },
    },
  });
  assert.equal(decision.apply, false);
  assert.deepEqual(decision.changed, ["scripts/posthog/alerts.mjs"]);
});

test("the same commit applies without looking at blobs", () => {
  const decision = decideApply({
    runSha: "abc",
    tipSha: "abc",
    blobsByPath: {},
  });
  assert.deepEqual(decision, { apply: true, changed: [] });
});
