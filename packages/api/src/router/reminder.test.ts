import { vi } from "vitest";

const mockLimit = vi.hoisted(() => vi.fn());

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: mockLimit };
  }),
}));

import type { Session } from "@acme/auth";
import { eq, schema, sql } from "@acme/db";
import { userReminderState } from "@acme/db/schema/schema";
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

const createdUserIds: number[] = [];
const createdOrgIds: number[] = [];
let regionId: number;
let otherRegionId: number;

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

const stateOf = async (userId: number) => {
  const [state] = await db
    .select({
      optOut: userReminderState.homeRegionNudgeOptOut,
      counts: userReminderState.fngRemindersSent,
    })
    .from(userReminderState)
    .where(eq(userReminderState.userId, userId));
  return state;
};

const claim = (fngUserId: number, intervalDays = 3) =>
  createTestClient().reminder.claimFng({ fngUserId, intervalDays });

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

describe("reminder.claimFng", () => {
  it("claims the reminder due for the battle buddy and whoever brought him, once", async () => {
    const fng = await createFng(7, { battle_buddy: 11, brought_by: 12 });

    expect(await claim(fng)).toEqual({
      reminder: {
        due: 2,
        isLast: false,
        daysSinceAdded: 7,
        contacts: [
          { userId: 11, previousCount: 0 },
          { userId: 12, previousCount: 0 },
        ],
      },
    });
    expect((await stateOf(fng))?.counts).toEqual({ "11": 2, "12": 2 });
    expect(await claim(fng)).toEqual({ reminder: null });
  });

  it("returns only the contact who is behind, with the count he had", async () => {
    const fng = await createFng(6, { battle_buddy: 11, brought_by: 12 });
    await db
      .insert(userReminderState)
      .values({ userId: fng, fngRemindersSent: { "11": 2, "12": 1, "99": 1 } });

    expect((await claim(fng)).reminder?.contacts).toEqual([
      { userId: 12, previousCount: 1 },
    ]);
    expect((await stateOf(fng))?.counts).toEqual({ "11": 2, "12": 2, "99": 1 });
  });

  it.each([
    { days: 2, due: null },
    { days: 3, due: 1 },
    { days: 9, due: 3 },
    { days: 16, due: 3 },
    { days: 17, due: null },
  ])("after $days days on a 3-day interval, due is $due", async (row) => {
    const fng = await createFng(row.days, { battle_buddy: 11 });

    const { reminder } = await claim(fng);
    expect(reminder?.due ?? null).toBe(row.due);
    expect(reminder?.isLast ?? null).toBe(row.due && row.due === 3);
    // Nothing is stored about someone with no reminder due.
    expect((await stateOf(fng))?.counts).toEqual(
      row.due ? { "11": row.due } : undefined,
    );
  });

  it.each([
    { offset: "-1 second", due: 1 },
    { offset: "0 seconds", due: null },
  ])("counts Central calendar days ($offset from midnight)", async (row) => {
    const fng = await createUser({ meta: { battle_buddy: 11 } });
    await db.execute(sql`
      UPDATE users SET created = timezone('UTC', timezone('America/Chicago',
        timezone('America/Chicago', now())::date + ${row.offset}::interval))
      WHERE id = ${fng}`);

    expect((await claim(fng, 1)).reminder?.due ?? null).toBe(row.due);
  });

  it.each([
    ["no battle buddy", { brought_by: 12 }, null],
    ["the same person twice", { battle_buddy: 11, brought_by: 11 }, [11]],
    [
      "a brought_by that isn't an id",
      { battle_buddy: 11, brought_by: "x" },
      [11],
    ],
    ["a battle buddy that isn't an id", { battle_buddy: 1.5 }, null],
    ["a battle buddy that isn't positive", { battle_buddy: 0 }, null],
    [
      "a brought_by above the id range",
      { battle_buddy: 11, brought_by: 2_147_483_648 },
      [11],
    ],
  ])("handles %s", async (_label, meta, contacts) => {
    const fng = await createFng(3, meta);
    const { reminder } = await claim(fng);
    expect(reminder?.contacts.map(({ userId }) => userId) ?? null).toEqual(
      contacts,
    );
    expect((await stateOf(fng))?.counts).toEqual(
      contacts
        ? Object.fromEntries(contacts.map((id) => [String(id), 1]))
        : undefined,
    );
  });

  it("waits for an overlapping claim and then finds nothing left to send", async () => {
    const fng = await createFng(3, { battle_buddy: 11 });
    await db.insert(userReminderState).values({ userId: fng });

    let pending: ReturnType<typeof claim> | undefined;
    await db.transaction(async (tx) => {
      // Locked but not yet written, the point where a claim that didn't take the lock would read the old counts.
      await tx
        .select()
        .from(userReminderState)
        .where(eq(userReminderState.userId, fng))
        .for("update");
      pending = claim(fng);
      await waitUntilBlockedBy(tx);
      await tx
        .update(userReminderState)
        .set({ fngRemindersSent: { "11": 1 } })
        .where(eq(userReminderState.userId, fng));
    });

    expect(await pending).toEqual({ reminder: null });
    expect((await stateOf(fng))?.counts).toEqual({ "11": 1 });
  });

  it("uses the contacts from a profile edit that was under way", async () => {
    const fng = await createFng(3, { battle_buddy: 11 });
    let pending: ReturnType<typeof claim> | undefined;
    await db.transaction(async (tx) => {
      await tx
        .update(schema.users)
        .set({ meta: { battle_buddy: 12 } })
        .where(eq(schema.users.id, fng));
      pending = claim(fng);
      await waitUntilBlockedBy(tx);
    });
    expect((await pending)?.reminder?.contacts).toEqual([
      { userId: 12, previousCount: 0 },
    ]);
  });

  it("gives up with CONFLICT, recording nothing, when the row stays locked", async () => {
    const fng = await createFng(3, { battle_buddy: 11 });
    await db.insert(userReminderState).values({ userId: fng });

    await db.transaction(async (tx) => {
      await tx
        .select()
        .from(userReminderState)
        .where(eq(userReminderState.userId, fng))
        .for("update");
      await expect(claim(fng)).rejects.toMatchObject({ code: "CONFLICT" });
    });
    expect((await stateOf(fng))?.counts).toEqual({});
  }, 15_000);

  it("leaves a saved opt-out alone", async () => {
    const fng = await createFng(3, { battle_buddy: 11 });
    await db
      .insert(userReminderState)
      .values({ userId: fng, homeRegionNudgeOptOut: true });
    await claim(fng);
    expect(await stateOf(fng)).toEqual({ optOut: true, counts: { "11": 1 } });
  });
});

describe("reminder.releaseFng", () => {
  it("hands back only the contacts named, so the next claim returns them", async () => {
    const fng = await createFng(6, { battle_buddy: 11, brought_by: 12 });
    await db
      .insert(userReminderState)
      .values({ userId: fng, fngRemindersSent: { "12": 1 } });
    await claim(fng);

    expect(
      await createTestClient().reminder.releaseFng({
        fngUserId: fng,
        due: 2,
        contacts: [{ userId: 12, previousCount: 1 }],
      }),
    ).toEqual({ releasedUserIds: [12] });
    expect((await stateOf(fng))?.counts).toEqual({ "11": 2, "12": 1 });
    expect((await claim(fng)).reminder?.contacts).toEqual([
      { userId: 12, previousCount: 1 },
    ]);
  });

  it("keeps a count another claim has raised since", async () => {
    const fng = await createFng(9, { battle_buddy: 11 });
    await db
      .insert(userReminderState)
      .values({ userId: fng, fngRemindersSent: { "11": 3 } });

    expect(
      await createTestClient().reminder.releaseFng({
        fngUserId: fng,
        due: 2,
        contacts: [{ userId: 11, previousCount: 1 }],
      }),
    ).toEqual({ releasedUserIds: [] });
    expect((await stateOf(fng))?.counts).toEqual({ "11": 3 });
  });

  it.each([
    ["a count that isn't lower", [{ userId: 11, previousCount: 2 }]],
    [
      "a contact named twice",
      [
        { userId: 11, previousCount: 0 },
        { userId: 11, previousCount: 1 },
      ],
    ],
  ])("refuses %s", async (_label, contacts) => {
    await expect(
      createTestClient().reminder.releaseFng({
        fngUserId: await createUser(),
        due: 2,
        contacts,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("home-region nudge opt-out", () => {
  const optedOut = (userId: number) =>
    createTestClient().reminder.homeRegionNudge({ userId });

  it("is seen by a job that already read it as unset, and leaves the counts alone", async () => {
    const member = await createUser();
    const other = await createUser();
    await db
      .insert(userReminderState)
      .values({ userId: member, fngRemindersSent: { "11": 2 } });
    expect(await optedOut(member)).toEqual({ userId: member, optedOut: false });

    await mockAuthWithSession(
      createUserSession({
        userId: member,
        email: "member@example.com",
      }),
    );
    const save = () => createTestClient().me.optOutOfHomeRegionNudge();
    expect(await save()).toEqual({ optedOut: true });
    expect(await save()).toEqual({ optedOut: true });

    await mockAuthWithSession(keySession(regionId));
    expect(await optedOut(member)).toEqual({ userId: member, optedOut: true });
    expect(await optedOut(other)).toEqual({ userId: other, optedOut: false });
    expect(await stateOf(member)).toEqual({
      optOut: true,
      counts: { "11": 2 },
    });
  });

  it("is refused for an API key acting as itself", async () => {
    await mockAuthWithSession(keySession(F3_NATION_ORG_ID, "admin"));
    await expect(
      createTestClient().me.optOutOfHomeRegionNudge(),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("is refused for a user who no longer exists", async () => {
    await mockAuthWithSession(
      createUserSession({
        userId: 2_000_000_000,
        email: "gone@example.com",
      }),
    );
    await expect(
      createTestClient().me.optOutOfHomeRegionNudge(),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("who may call the reminder endpoints", () => {
  const calls = {
    homeRegionNudge: (userId: number) =>
      createTestClient().reminder.homeRegionNudge({ userId }),
    claimFng: (userId: number) => claim(userId),
    releaseFng: (userId: number) =>
      createTestClient().reminder.releaseFng({
        fngUserId: userId,
        due: 1,
        contacts: [{ userId: 11, previousCount: 0 }],
      }),
  };
  const endpoints = Object.keys(calls) as (keyof typeof calls)[];

  it.each(endpoints)(
    "%s refuses everyone but a permitted key",
    async (name) => {
      const fng = await createFng(3, { battle_buddy: 11 });
      const counts = { "11": name === "claimFng" ? 0 : 1 };
      await db
        .insert(userReminderState)
        .values({ userId: fng, fngRemindersSent: counts });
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
      expect((await stateOf(fng))?.counts).toEqual(counts);

      await mockAuthWithSession(keySession(F3_NATION_ORG_ID));
      await expect(calls[name](fng)).resolves.toBeDefined();
    },
  );

  it.each(["claimFng", "releaseFng"] as const)(
    "%s refuses the old region's key once a move under way is saved",
    async (name) => {
      const fng = await createFng(3, { battle_buddy: 11 });
      const counts = { "11": name === "claimFng" ? 0 : 1 };
      await db
        .insert(userReminderState)
        .values({ userId: fng, fngRemindersSent: counts });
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
      expect((await stateOf(fng))?.counts).toEqual(counts);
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

it("deletes the reminder state with the user", async () => {
  const user = await createUser();
  await db.insert(userReminderState).values({ userId: user });
  await db.delete(schema.users).where(eq(schema.users.id, user));
  expect(await stateOf(user)).toBeUndefined();
});

describe("when the save fails", () => {
  const saves = {
    claim: (userId: number) => claim(userId),
    optOut: async (userId: number) => {
      await mockAuthWithSession(
        createUserSession({ userId, email: "member@example.com" }),
      );
      return createTestClient().me.optOutOfHomeRegionNudge();
    },
  };

  it.each([
    { name: "claim", code: "NOT_FOUND" },
    { name: "optOut", code: "CONFLICT" },
  ] as const)(
    "$name reports $code for a user deleted at the same moment",
    async ({ name, code }) => {
      const user = await createFng(3, { battle_buddy: 11 });
      let outcome: Promise<unknown> | undefined;
      await db.transaction(async (tx) => {
        await tx.delete(schema.users).where(eq(schema.users.id, user));
        outcome = saves[name](user).catch((error: unknown) => error);
        await waitUntilBlockedBy(tx);
      });
      expect(await outcome).toMatchObject({ code });
    },
  );

  it("hides an unexpected database error from the caller", async () => {
    const fng = await createFng(3, { battle_buddy: 11 });
    if (!globalThis.db) throw new Error("Database fixture was not initialized");
    const transaction = vi
      .spyOn(globalThis.db, "transaction")
      .mockRejectedValue(new Error("private detail"));
    try {
      await expect(claim(fng)).rejects.toMatchObject({
        code: "INTERNAL_SERVER_ERROR",
        message: "Unable to save the person's reminder state",
      });
      await expect(
        createTestClient().reminder.releaseFng({
          fngUserId: fng,
          due: 1,
          contacts: [{ userId: 11, previousCount: 0 }],
        }),
      ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    } finally {
      transaction.mockRestore();
    }
  });
});
