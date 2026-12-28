import { vi } from "vitest";

const mockLimit = vi.hoisted(() => vi.fn());

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: mockLimit };
  }),
}));

vi.mock("../logger", { spy: true });

import type { Session } from "@acme/auth";
import { asc, eq, schema, sql } from "@acme/db";
import { reminderDeliveries, userPreferences } from "@acme/db/schema/schema";
import { F3_NATION_ORG_ID } from "@acme/shared/app/constants";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  cleanup,
  createTestClient,
  createUserSession,
  db,
  getOrCreateF3NationOrg,
  getOrCreateRoles,
  mockAuthWithSession,
  uniqueId,
} from "../__tests__/test-utils";
import { logError, logWarn } from "../logger";

const createdUserIds: number[] = [];
const createdOrgIds: number[] = [];
let regionId: number;
let otherRegionId: number;
let buddy: number;
let bringer: number;

const createRegion = async () => {
  const [org] = await db
    .insert(schema.orgs)
    .values({
      name: `Reminder region ${uniqueId()}`,
      orgType: "region",
      parentId: F3_NATION_ORG_ID,
      isActive: true,
    })
    .returning({ id: schema.orgs.id });
  createdOrgIds.push(org!.id);
  return org!.id;
};

const createUser = async (
  values: Partial<typeof schema.users.$inferInsert> = {},
) => {
  const [user] = await db
    .insert(schema.users)
    .values({
      email: `reminder-${uniqueId()}@example.com`,
      homeRegionId: regionId,
      ...values,
    })
    .returning({ id: schema.users.id });
  createdUserIds.push(user!.id);
  return user!.id;
};

/** An FNG added `days` Central days ago, at noon so the time of day can't shift the count. */
const createFng = async (days: number, meta: Record<string, unknown>) => {
  const id = await createUser({ meta });
  await db.execute(sql`
    UPDATE users SET created = timezone('UTC', timezone('America/Chicago',
      timezone('America/Chicago', now())::date - ${days}::int + time '12:00'))
    WHERE id = ${id}`);
  return id;
};

const keySession = (
  orgId: number,
  roleName: "admin" | "editor" | "user" = "editor",
): Session => {
  const roles = [{ orgId, orgName: "Org", roleName }];
  return {
    id: -1,
    devMode: false,
    apiKey: { id: 1 },
    roles,
    user: { id: "-1", roles },
    expires: new Date(Date.now() + 60_000).toISOString(),
  } as Session;
};

/** Every delivery about a person as [recipient, step], released ones marked. */
const deliveriesAbout = async (subjectId: number) =>
  (
    await db
      .select()
      .from(reminderDeliveries)
      .where(eq(reminderDeliveries.subjectId, subjectId))
      .orderBy(asc(reminderDeliveries.id))
  ).map(({ recipientUserId, step, releasedAt }) =>
    releasedAt === null
      ? [recipientUserId, step]
      : [recipientUserId, step, "released"],
  );

const deliver = async (
  subjectId: number,
  recipientUserId: number,
  step: number,
  values: Partial<typeof reminderDeliveries.$inferInsert> = {},
  on: Pick<typeof db, "insert"> = db,
) => {
  const [row] = await on
    .insert(reminderDeliveries)
    .values({
      reminderKey: "fng_followup",
      subjectId,
      recipientUserId,
      step,
      ...values,
    })
    .returning({ id: reminderDeliveries.id });
  return row!.id;
};

const claim = (subjectId: number, intervalDays = 3) =>
  createTestClient().reminder.claim({
    reminder: "fng_followup",
    subjectId,
    intervalDays,
  });
const release = (subjectId: number, claimIds: number[]) =>
  createTestClient().reminder.release({
    reminder: "fng_followup",
    subjectId,
    claimIds,
  });
const claimedBy = async (subjectId: number, intervalDays?: number) =>
  (await claim(subjectId, intervalDays)).reminder?.claims.map(
    ({ userId }) => userId,
  ) ?? null;

const signInAs = (userId: number) =>
  mockAuthWithSession(
    createUserSession({ userId, email: "member@example.com" }),
  );

/** Waits until another connection is waiting for a lock that `tx` holds. */
const waitUntilBlockedBy = async (tx: Pick<typeof db, "execute">) => {
  const [self] = await tx.execute<{ pid: number }>(
    sql`SELECT pg_backend_pid() AS pid`,
  );
  await vi.waitFor(
    async () => {
      const waiting = await db.execute(sql`
        SELECT 1 FROM pg_stat_activity
        WHERE ${self!.pid} = ANY(pg_blocking_pids(pid))`);
      expect([...waiting]).toHaveLength(1);
    },
    { timeout: 4_000 },
  );
};

beforeAll(async () => {
  await getOrCreateF3NationOrg();
  await getOrCreateRoles();
  regionId = await createRegion();
  otherRegionId = await createRegion();
  buddy = await createUser();
  bringer = await createUser();
});

beforeEach(async () => {
  mockLimit.mockResolvedValue({
    success: true,
    limit: 10,
    remaining: 9,
    reset: Date.now() + 60_000,
  });
  await mockAuthWithSession(keySession(regionId));
});

afterAll(async () => {
  for (const id of createdUserIds) await cleanup.user(id);
  for (const id of createdOrgIds) await cleanup.org(id);
});

describe("reminder.claim", () => {
  it("claims the reminder due for the battle buddy and whoever brought him, once", async () => {
    const fng = await createFng(7, {
      battle_buddy: buddy,
      brought_by: bringer,
    });

    const { reminder } = await claim(fng);
    expect(reminder).toMatchObject({
      step: 2,
      isLast: false,
      daysSinceAdded: 7,
    });
    const saved = await db
      .select({
        id: reminderDeliveries.id,
        userId: reminderDeliveries.recipientUserId,
      })
      .from(reminderDeliveries)
      .where(eq(reminderDeliveries.subjectId, fng));
    expect(reminder!.claims.map(({ userId }) => userId)).toEqual([
      buddy,
      bringer,
    ]);
    expect(saved).toHaveLength(2);
    expect(saved).toEqual(expect.arrayContaining(reminder!.claims));
    expect(await claim(fng)).toEqual({ reminder: null });
  });

  it("puts the battle buddy first, whatever the ids", async () => {
    const fng = await createFng(3, {
      battle_buddy: bringer,
      brought_by: buddy,
    });
    expect(await claimedBy(fng)).toEqual([bringer, buddy]);
  });

  it("returns only the contact who hasn't had this reminder or a later one", async () => {
    const fng = await createFng(6, {
      battle_buddy: buddy,
      brought_by: bringer,
    });
    await deliver(fng, buddy, 3);
    await deliver(fng, bringer, 1);

    expect(await claimedBy(fng)).toEqual([bringer]);
    expect(await deliveriesAbout(fng)).toEqual([
      [buddy, 3],
      [bringer, 1],
      [bringer, 2],
    ]);
  });

  it("isn't affected by another reminder, another FNG or a released claim", async () => {
    const fng = await createFng(3, { battle_buddy: buddy });
    await deliver(fng, buddy, 1, { reminderKey: "another" });
    await deliver(await createFng(3, {}), buddy, 1);
    await deliver(fng, buddy, 1, { releasedAt: "2026-01-01" });
    expect(await claimedBy(fng)).toEqual([buddy]);
  });

  it.each([
    { days: 2, step: null },
    { days: 3, step: 1 },
    { days: 9, step: 3 },
    { days: 16, step: 3 },
    { days: 17, step: null },
  ])(
    "after $days days on a 3-day interval, reminder $step is due",
    async (row) => {
      const fng = await createFng(row.days, { battle_buddy: buddy });

      const { reminder } = await claim(fng);
      expect(reminder?.step ?? null).toBe(row.step);
      expect(reminder?.isLast ?? null).toBe(row.step && row.step === 3);
      expect(await deliveriesAbout(fng)).toEqual(
        row.step ? [[buddy, row.step]] : [],
      );
    },
  );

  it.each([
    { offset: "-1 second", step: 1 },
    { offset: "0 seconds", step: null },
  ])("counts Central calendar days ($offset from midnight)", async (row) => {
    const fng = await createUser({ meta: { battle_buddy: buddy } });
    await db.execute(sql`
      UPDATE users SET created = timezone('UTC', timezone('America/Chicago',
        timezone('America/Chicago', now())::date + ${row.offset}::interval))
      WHERE id = ${fng}`);

    expect((await claim(fng, 1)).reminder?.step ?? null).toBe(row.step);
  });

  it.each([
    ["no battle buddy", () => ({ brought_by: bringer }), false],
    [
      "the same person twice",
      () => ({ battle_buddy: buddy, brought_by: buddy }),
      true,
    ],
    [
      "a brought_by that isn't an id",
      () => ({ battle_buddy: buddy, brought_by: "x" }),
      true,
    ],
    [
      "a battle buddy that isn't an id",
      () => ({ battle_buddy: 1.5, brought_by: bringer }),
      false,
    ],
    [
      "a battle buddy that isn't positive",
      () => ({ battle_buddy: 0, brought_by: bringer }),
      false,
    ],
    [
      "a brought_by above the id range",
      () => ({ battle_buddy: buddy, brought_by: 2_147_483_648 }),
      true,
    ],
    [
      "a brought_by who no longer exists",
      () => ({ battle_buddy: buddy, brought_by: 2_000_000_000 }),
      true,
    ],
  ])("handles %s", async (_label, meta, remindsBuddy) => {
    const fng = await createFng(3, meta());
    expect(await claimedBy(fng)).toEqual(remindsBuddy ? [buddy] : null);
    expect(await deliveriesAbout(fng)).toEqual(
      remindsBuddy ? [[buddy, 1]] : [],
    );
  });

  it("finds nothing left to send when the same claim is being saved elsewhere", async () => {
    const fng = await createFng(3, { battle_buddy: buddy });
    let pending: ReturnType<typeof claim> | undefined;
    await db.transaction(async (tx) => {
      await deliver(fng, buddy, 1, {}, tx);
      pending = claim(fng);
      await waitUntilBlockedBy(tx);
    });
    expect(await pending).toEqual({ reminder: null });
    expect(await deliveriesAbout(fng)).toEqual([[buddy, 1]]);
  });

  it("waits for an overlapping claim, even of a later reminder", async () => {
    const fng = await createFng(6, { battle_buddy: buddy });
    let pending: ReturnType<typeof claim> | undefined;
    await db.transaction(async (tx) => {
      // A shared lock, so this waits only if the claim's own lock keeps out other claims.
      await tx
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, fng))
        .for("share");
      pending = claim(fng, 6);
      await waitUntilBlockedBy(tx);
      await deliver(fng, buddy, 2, {}, tx);
    });
    expect(await pending).toEqual({ reminder: null });
  });

  it("takes an interval of up to 30 days, which the age for deleting old rows relies on", async () => {
    const fng = await createFng(30, { battle_buddy: buddy });
    for (const intervalDays of [0, 31]) {
      await expect(claim(fng, intervalDays)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    }
    expect(await claimedBy(fng, 30)).toEqual([buddy]);
  });

  it("uses the contacts from a profile edit that was under way", async () => {
    const fng = await createFng(3, { battle_buddy: buddy });
    let pending: ReturnType<typeof claimedBy> | undefined;
    await db.transaction(async (tx) => {
      await tx
        .update(schema.users)
        .set({ meta: { battle_buddy: bringer } })
        .where(eq(schema.users.id, fng));
      pending = claimedBy(fng);
      await waitUntilBlockedBy(tx);
    });
    expect(await pending).toEqual([bringer]);
  });

  it("gives up with CONFLICT, recording nothing, when the FNG stays locked", async () => {
    const fng = await createFng(3, { battle_buddy: buddy });
    await db.transaction(async (tx) => {
      await tx
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, fng))
        .for("update");
      await expect(claim(fng)).rejects.toMatchObject({ code: "CONFLICT" });
    });
    expect(await deliveriesAbout(fng)).toEqual([]);
  }, 15_000);

  it("deletes this reminder's rows once they are too old to matter", async () => {
    const gone = 2_000_000_001;
    const daysAgo = (days: number) =>
      new Date(Date.now() - days * 86_400_000).toISOString();
    await deliver(gone, buddy, 1, { claimedAt: daysAgo(99) });
    await deliver(gone, buddy, 2, { claimedAt: daysAgo(97) });
    await deliver(gone, buddy, 3, {
      reminderKey: "another",
      claimedAt: daysAgo(99),
    });

    await claim(await createFng(3, { battle_buddy: buddy }));
    expect(await deliveriesAbout(gone)).toEqual([
      [buddy, 2],
      [buddy, 3],
    ]);
  });
});

describe("reminder.release", () => {
  it("hands back only the claim named, which the next claim returns under a new id", async () => {
    const fng = await createFng(6, {
      battle_buddy: buddy,
      brought_by: bringer,
    });
    const first = (await claim(fng)).reminder!.claims[1]!;

    expect(await release(fng, [first.id])).toEqual({
      releasedClaimIds: [first.id],
    });
    expect(await deliveriesAbout(fng)).toEqual([
      [buddy, 2],
      [bringer, 2, "released"],
    ]);

    const again = (await claim(fng)).reminder!.claims;
    expect(again.map(({ userId }) => userId)).toEqual([bringer]);
    expect(again[0]!.id).not.toBe(first.id);

    // A repeat of the first release, as after a lost response.
    expect(await release(fng, [first.id])).toEqual({ releasedClaimIds: [] });
    expect(await claim(fng)).toEqual({ reminder: null });
  });

  it("leaves out a claim about someone else or of another reminder", async () => {
    const fng = await createFng(3, {});
    const other = await createFng(3, {});
    const ids = [
      await deliver(other, buddy, 1),
      await deliver(fng, buddy, 1, { reminderKey: "another" }),
    ];
    expect(await release(fng, ids)).toEqual({ releasedClaimIds: [] });
    expect(await deliveriesAbout(other)).toEqual([[buddy, 1]]);
    expect(await deliveriesAbout(fng)).toEqual([[buddy, 1]]);
  });
});

describe("preferences", () => {
  const read = (userId: number) =>
    createTestClient().reminder.preferences({ userId });
  const own = () => createTestClient().me.preferences();
  const set = (value: unknown) =>
    createTestClient().me.setPreference({
      key: "home_region_nudge",
      value: value as boolean,
    });

  it("shows a job what a member chose after it first looked, and nobody else's", async () => {
    const member = await createUser();
    const other = await createUser();
    const on = { home_region_nudge: true };
    const off = { home_region_nudge: false };
    expect(await read(member)).toEqual({ userId: member, preferences: on });

    await signInAs(member);
    expect(await own()).toEqual({ preferences: on });
    expect(await set(false)).toEqual({ preferences: off });
    expect(await set(false)).toEqual({ preferences: off });
    expect(await own()).toEqual({ preferences: off });
    await signInAs(other);
    expect(await own()).toEqual({ preferences: on });

    await mockAuthWithSession(keySession(regionId));
    expect(await read(member)).toEqual({ userId: member, preferences: off });
    expect(await read(other)).toEqual({ userId: other, preferences: on });

    await signInAs(member);
    expect(await set(true)).toEqual({ preferences: on });
  });

  it("records when a choice was last changed", async () => {
    const member = await createUser();
    await db.insert(userPreferences).values({
      userId: member,
      key: "home_region_nudge",
      value: true,
      updated: "2020-01-01 00:00:00",
    });
    await signInAs(member);
    await set(false);
    const [saved] = await db
      .select({
        value: userPreferences.value,
        updated: userPreferences.updated,
      })
      .from(userPreferences)
      .where(eq(userPreferences.userId, member));
    expect(saved!.value).toBe(false);
    expect(saved!.updated).not.toMatch(/^2020-01-01/);
  });

  it("ignores a saved value that doesn't fit, and a key it doesn't know", async () => {
    const member = await createUser();
    await db.insert(userPreferences).values([
      { userId: member, key: "home_region_nudge", value: "off" },
      { userId: member, key: "retired", value: false },
    ]);
    vi.mocked(logWarn).mockClear();
    expect((await read(member)).preferences).toEqual({
      home_region_nudge: true,
    });
    expect(vi.mocked(logWarn).mock.calls).toEqual([
      [
        "api.preference.invalid_saved_value",
        { userId: member, key: "home_region_nudge" },
      ],
    ]);
  });

  it.each([["off"], [null], [undefined]])(
    "refuses to save %s as a yes/no",
    async (value) => {
      const member = await createUser();
      await signInAs(member);
      await expect(set(value)).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(
        await db
          .select()
          .from(userPreferences)
          .where(eq(userPreferences.userId, member)),
      ).toEqual([]);
    },
  );

  it("are refused for an API key acting as itself", async () => {
    await mockAuthWithSession(keySession(F3_NATION_ORG_ID, "admin"));
    await expect(own()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(set(false)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("can't be saved for a user who no longer exists", async () => {
    await signInAs(2_000_000_000);
    await expect(set(false)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("who may call the reminder endpoints", () => {
  /** For a permitted key, `claim` and `release` change the deliveries about the person. `preferences` only reads. */
  const calls = {
    preferences: (userId: number) =>
      createTestClient().reminder.preferences({ userId }),
    claim: (userId: number) => claim(userId),
    release: async (userId: number) => {
      const rows = await db
        .select({ id: reminderDeliveries.id })
        .from(reminderDeliveries)
        .where(eq(reminderDeliveries.subjectId, userId));
      return release(userId, rows.length ? rows.map(({ id }) => id) : [1]);
    },
  };
  const endpoints = Object.keys(calls) as (keyof typeof calls)[];

  /** An FNG with something to claim, or to release. */
  const fngFor = async (name: keyof typeof calls) => {
    const fng = await createFng(3, { battle_buddy: buddy });
    if (name === "release") await deliver(fng, buddy, 1);
    return fng;
  };

  it.each(endpoints)(
    "%s refuses everyone but a permitted key",
    async (name) => {
      const fng = await fngFor(name);
      const before = await deliveriesAbout(fng);
      const asKey = keySession(regionId);
      const refused: Record<string, Session> = {
        "key without the permission": keySession(regionId, "user"),
        "key for another region": keySession(otherRegionId),
        "signed-in region editor": { ...asKey, id: 6262, apiKey: undefined },
        "call on behalf of a user": {
          ...asKey,
          delegation: { apiKeyId: 1, scopeOrgIds: [F3_NATION_ORG_ID] },
        },
      };
      const statuses: Record<string, unknown> = {};
      for (const [who, session] of Object.entries(refused)) {
        await mockAuthWithSession(session);
        statuses[who] = await calls[name](fng).then(
          () => "allowed",
          (error: { status?: number }) => error.status,
        );
      }
      expect(statuses).toEqual({
        "key without the permission": 401,
        "key for another region": 401,
        "signed-in region editor": 401,
        "call on behalf of a user": 401,
      });
      expect(await deliveriesAbout(fng)).toEqual(before);

      await mockAuthWithSession(keySession(F3_NATION_ORG_ID));
      await calls[name](fng);
      if (name !== "preferences") {
        expect(await deliveriesAbout(fng)).not.toEqual(before);
      }
    },
  );

  it.each(["claim", "release"] as const)(
    "%s refuses the old region's key once a move under way is saved",
    async (name) => {
      const fng = await fngFor(name);
      const before = await deliveriesAbout(fng);
      let outcome: Promise<unknown> | undefined;
      await db.transaction(async (tx) => {
        await tx
          .update(schema.users)
          .set({ homeRegionId: otherRegionId })
          .where(eq(schema.users.id, fng));
        outcome = calls[name](fng).catch((error: unknown) => error);
        await waitUntilBlockedBy(tx);
      });
      expect(await outcome).toMatchObject({ code: "UNAUTHORIZED" });
      expect(await deliveriesAbout(fng)).toEqual(before);
    },
  );

  it.each(endpoints)(
    "%s needs the nation for someone with no home region",
    async (name) => {
      const user = await createUser({ homeRegionId: null });
      await expect(calls[name](user)).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
      await mockAuthWithSession(keySession(F3_NATION_ORG_ID));
      await expect(calls[name](user)).resolves.toBeDefined();
    },
  );

  it.each(endpoints)("%s reports an unknown user", async (name) => {
    await expect(calls[name](2_000_000_000)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

it("deletes a user's preferences and the reminders sent to them with the user", async () => {
  const user = await createUser();
  const fng = await createFng(3, {});
  await db
    .insert(userPreferences)
    .values({ userId: user, key: "home_region_nudge", value: false });
  await deliver(fng, user, 1);
  await db.delete(schema.users).where(eq(schema.users.id, user));
  expect(
    await db
      .select()
      .from(userPreferences)
      .where(eq(userPreferences.userId, user)),
  ).toEqual([]);
  expect(await deliveriesAbout(fng)).toEqual([]);
});

describe("when the save fails", () => {
  it.each([
    { who: "the FNG", code: "NOT_FOUND" },
    { who: "a contact", code: "CONFLICT" },
  ])(
    "a claim reports $code while $who is being deleted",
    async ({ who, code }) => {
      const contact = await createUser();
      const fng = await createFng(3, { battle_buddy: contact });
      let outcome: Promise<unknown> | undefined;
      await db.transaction(async (tx) => {
        await tx
          .delete(schema.users)
          .where(eq(schema.users.id, who === "the FNG" ? fng : contact));
        outcome = claim(fng).catch((error: unknown) => error);
        await waitUntilBlockedBy(tx);
      });
      expect(await outcome).toMatchObject({ code });
      expect(await deliveriesAbout(fng)).toEqual([]);
    },
  );

  const spyOnDb = (method: "transaction" | "insert" | "execute") => {
    if (!globalThis.db) throw new Error("Database fixture was not initialized");
    return vi.spyOn(globalThis.db, method);
  };

  it("hides an unexpected database error from the caller", async () => {
    const fng = await createFng(3, { battle_buddy: buddy });
    const transaction = spyOnDb("transaction").mockRejectedValue(
      new Error("private detail"),
    );
    const error = {
      code: "INTERNAL_SERVER_ERROR",
      message: "Unable to save the reminder",
    };
    try {
      await expect(claim(fng)).rejects.toMatchObject(error);
      await expect(release(fng, [1])).rejects.toMatchObject(error);
      for (const event of ["claim_failed", "release_failed"]) {
        expect(logError).toHaveBeenCalledWith(
          `api.reminder.${event}`,
          expect.objectContaining({ reminder: "fng_followup", subjectId: fng }),
          expect.any(Error),
        );
      }
    } finally {
      transaction.mockRestore();
    }

    await signInAs(fng);
    const insert = spyOnDb("insert").mockImplementation(() => {
      throw new Error("private detail");
    });
    try {
      await expect(
        createTestClient().me.setPreference({
          key: "home_region_nudge",
          value: false,
        }),
      ).rejects.toMatchObject({
        code: "INTERNAL_SERVER_ERROR",
        message: "Unable to save the preference",
      });
      expect(logError).toHaveBeenCalledWith(
        "api.preference.save_failed",
        { userId: fng, key: "home_region_nudge" },
        expect.any(Error),
      );
    } finally {
      insert.mockRestore();
    }
  });

  it("claims and releases on one connection, even when the permission check needs a query", async () => {
    const fng = await createFng(3, { battle_buddy: buddy });
    // A grant on an org above the region, so the check has to look up the org tree.
    await mockAuthWithSession(keySession(F3_NATION_ORG_ID));
    const transaction = spyOnDb("transaction");
    // Queries on a transaction don't go through this.
    const execute = spyOnDb("execute").mockRejectedValue(
      new Error("used a second connection"),
    );
    try {
      const { reminder } = await claim(fng);
      const ids = reminder!.claims.map(({ id }) => id);
      expect(ids).toHaveLength(1);
      expect(await release(fng, ids)).toEqual({ releasedClaimIds: ids });
      expect(execute).not.toHaveBeenCalled();
      // One for the claim and one for the release.
      expect(transaction).toHaveBeenCalledTimes(2);
    } finally {
      transaction.mockRestore();
      execute.mockRestore();
    }
  });

  it("still saves and returns the claim when deleting old rows takes too long", async () => {
    const fng = await createFng(3, { battle_buddy: buddy });
    const old = await deliver(await createUser(), buddy, 1, {
      claimedAt: "2020-01-01 00:00:00",
    });
    await db.execute(sql`
      CREATE FUNCTION reminder_test_slow_delete() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN PERFORM pg_sleep(3); RETURN OLD; END $$`);
    try {
      await db.execute(sql`
        CREATE TRIGGER slow_delete BEFORE DELETE ON reminder_deliveries
        FOR EACH ROW EXECUTE FUNCTION reminder_test_slow_delete()`);
      expect(await claimedBy(fng)).toEqual([buddy]);
    } finally {
      await db.execute(sql`DROP FUNCTION reminder_test_slow_delete() CASCADE`);
    }
    expect(await deliveriesAbout(fng)).toEqual([[buddy, 1]]);
    expect(logError).toHaveBeenCalledWith(
      "api.reminder.cleanup_failed",
      { reminder: "fng_followup" },
      expect.any(Error),
    );
    expect(
      await db
        .delete(reminderDeliveries)
        .where(eq(reminderDeliveries.id, old))
        .returning({ id: reminderDeliveries.id }),
    ).toEqual([{ id: old }]);
  });
});
