import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it } from "vitest";

const migration = (name: string) =>
  readFileSync(new URL(`../drizzle/${name}.sql`, import.meta.url), "utf8");
const TABLES = migration("0051_user_preferences_and_reminder_deliveries");
const COPY = migration("0052_copy_slackbot_reminder_state");

const PROFILES: Record<number, string | null> = {
  1: '{"home_region_nudge_opt_out": true, "my_f3_why": "kept"}',
  2: '{"battle_buddy": 7, "brought_by": 9, "fng_reminders_sent": {"7": 3, "9": 1}}',
  3: '{"home_region_nudge_opt_out": true, "fng_reminders_sent": {"7": 2}}',
  // Nothing to copy.
  4: '{"my_f3_why": "no bot state"}',
  5: '{"home_region_nudge_opt_out": false, "fng_reminders_sent": {}}',
  6: null,
  7: "null",
  // Members can write any JSON here. It must not stop the copy, and only a real count for a real person is copied.
  8: '["home_region_nudge_opt_out", "fng_reminders_sent"]',
  9: '{"home_region_nudge_opt_out": "true", "fng_reminders_sent": [1]}',
  10: '{"home_region_nudge_opt_out": true, "fng_reminders_sent": null}',
  11: `{"fng_reminders_sent": {"7": 2, "8": "2", "9": 0, "1": 4, "2": 1.5, "3": -1, "4": {"a": 1}, "5": null,
        "10": 1.0, "999": 1, "99999999999": 1, "07": 1, "pax@example.test": 1}}`,
};

let db: PGlite;

const copy = () =>
  db.transaction(async (tx) => {
    for (const statement of COPY.split("--> statement-breakpoint")) {
      await tx.exec(statement);
    }
  });

const preferences = async () =>
  (
    await db.query(
      "SELECT user_id, key, value FROM user_preferences ORDER BY user_id",
    )
  ).rows;

/** Reminders that count as sent, as [FNG, contact, step]. */
const deliveries = async () =>
  (
    await db.query<{ row: number[] }>(`
      SELECT json_build_array(subject_id, recipient_user_id, step) AS row FROM reminder_deliveries
      WHERE reminder_key = 'fng_followup' AND released_at IS NULL
      ORDER BY subject_id, recipient_user_id, step`)
  ).rows.map(({ row }) => row);

const profiles = async () =>
  (await db.query("SELECT id, meta::text FROM users ORDER BY id")).rows;

beforeEach(async () => {
  db = new PGlite();
  await db.exec("CREATE TABLE users (id integer PRIMARY KEY, meta jsonb)");
  for (const [id, meta] of Object.entries(PROFILES)) {
    await db.query("INSERT INTO users VALUES ($1, $2::text::jsonb)", [
      Number(id),
      meta,
    ]);
  }
  await db.exec(TABLES);
}, 60_000);

afterEach(async () => {
  await db.close();
});

it("copies opt-outs and reminder counts out of the profile, and leaves the profile as it was", async () => {
  const before = await profiles();

  await copy();

  expect(await preferences()).toEqual(
    [1, 3, 10].map((user_id) => ({
      user_id,
      key: "home_region_nudge",
      value: false,
    })),
  );
  expect(await deliveries()).toEqual([
    [2, 7, 3],
    [2, 9, 1],
    [3, 7, 2],
    [11, 7, 2],
    [11, 10, 1],
  ]);
  expect(await profiles()).toEqual(before);
});

it("adds only what the old bot saved since the last copy when it runs again", async () => {
  await copy();
  await db.exec(`
    -- Saved by the old bot after the first copy.
    UPDATE users SET meta = '{"home_region_nudge_opt_out": true}' WHERE id = 4;
    UPDATE users SET meta = '{"fng_reminders_sent": {"7": 3, "9": 2}}' WHERE id = 2;
    -- Saved through the API since: member 1 turned the nudge back on, and FNG 3's contact got the last reminder.
    UPDATE user_preferences SET value = 'true' WHERE user_id = 1;
    INSERT INTO reminder_deliveries (reminder_key, subject_id, recipient_user_id, step)
      VALUES ('fng_followup', 3, 7, 3)`);

  await copy();

  expect(await preferences()).toEqual(
    [
      [1, true],
      [3, false],
      [4, false],
      [10, false],
    ].map(([user_id, value]) => ({ user_id, key: "home_region_nudge", value })),
  );
  expect(await deliveries()).toEqual([
    [2, 7, 3],
    [2, 9, 1],
    [2, 9, 2],
    [3, 7, 2],
    [3, 7, 3],
    [11, 7, 2],
    [11, 10, 1],
  ]);

  const settled = [await preferences(), await deliveries()];
  await copy();
  expect([await preferences(), await deliveries()]).toEqual(settled);
});
