import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";

const MIGRATION = readFileSync(
  new URL("../drizzle/0051_user_reminder_state.sql", import.meta.url),
  "utf8",
);

const PROFILES: Record<number, string | null> = {
  1: '{"home_region_nudge_opt_out": true, "my_f3_why": "kept"}',
  2: '{"battle_buddy": 7, "brought_by": 9, "fng_reminders_sent": {"7": 3, "9": 1}}',
  3: '{"home_region_nudge_opt_out": true, "fng_reminders_sent": {"7": 2}}',
  // Nothing worth a row: no keys, a declined opt-out, or a null or empty profile.
  4: '{"my_f3_why": "no bot state"}',
  5: '{"home_region_nudge_opt_out": false}',
  6: null,
  7: "null",
  8: '{"fng_reminders_sent": {}}',
  // Members can write any JSON here. It must not stop the migration, and only real counts may be copied.
  9: '["home_region_nudge_opt_out", "fng_reminders_sent"]',
  10: '{"home_region_nudge_opt_out": "true", "fng_reminders_sent": [1]}',
  11: '{"home_region_nudge_opt_out": true, "fng_reminders_sent": null}',
  12: '{"fng_reminders_sent": {"7": 2, "8": "pax@example.test", "9": "3", "10": {"a": 1}, "11": 1.5, "12": -1, "13": 99999999999, "pax@example.test": 1}}',
  13: '{"fng_reminders_sent": {"7": "pax@example.test"}}',
};

let db: PGlite;

const states = async () =>
  (
    await db.query<{ user_id: number; opt_out: boolean; sent: unknown }>(`
      SELECT user_id, home_region_nudge_opt_out AS opt_out, fng_reminders_sent AS sent
      FROM slackbot.user_reminder_state ORDER BY user_id`)
  ).rows;

const profiles = async () =>
  (await db.query("SELECT id, meta::text FROM users ORDER BY id")).rows;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE SCHEMA slackbot;
    CREATE TABLE users (id integer PRIMARY KEY, meta jsonb);
  `);
  for (const [id, meta] of Object.entries(PROFILES)) {
    await db.query("INSERT INTO users VALUES ($1, $2::text::jsonb)", [
      Number(id),
      meta,
    ]);
  }
}, 60_000);

afterAll(async () => {
  await db.close();
});

it("copies opt-outs and reminder counts out of the profile, and leaves the profile as it was", async () => {
  const before = await profiles();

  await db.transaction(async (tx) => {
    for (const statement of MIGRATION.split("--> statement-breakpoint")) {
      await tx.exec(statement);
    }
  });

  expect(await states()).toEqual([
    { user_id: 1, opt_out: true, sent: {} },
    { user_id: 2, opt_out: false, sent: { "7": 3, "9": 1 } },
    { user_id: 3, opt_out: true, sent: { "7": 2 } },
    { user_id: 11, opt_out: true, sent: {} },
    { user_id: 12, opt_out: false, sent: { "7": 2 } },
  ]);
  expect(await profiles()).toEqual(before);

  // The bot inserts only the user id, so the table must supply the rest.
  await db.exec(
    "INSERT INTO slackbot.user_reminder_state (user_id) VALUES (4)",
  );
  expect(await states()).toContainEqual({
    user_id: 4,
    opt_out: false,
    sent: {},
  });

  // Deleting a person takes the bot's notes about them along instead of being blocked by them.
  await db.exec("DELETE FROM users WHERE id = 3");
  expect((await states()).map((state) => state.user_id)).toEqual([
    1, 2, 4, 11, 12,
  ]);
});
