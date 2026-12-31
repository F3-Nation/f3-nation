import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Session } from "@acme/auth";
import { eq, inArray, RETIRED_EMAIL_SQLSTATE, schema, sql } from "@acme/db";
import {
  F3_NATION_ORG_ID,
  TEST_REGION_1_ORG_ID,
} from "@acme/shared/app/constants";

import { executeMerge, resolveMergeAccounts } from "../lib/account-merge";
import { getPgError } from "../lib/user";
import * as logger from "../logger";
import { API_KEY_SESSION_USER_ID } from "../shared";
import {
  createNationAdminSession,
  createTestClient,
  createUserSession,
  db,
  mockAuthWithSession,
} from "../__tests__/test-utils";

vi.mock("../lib/account-merge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/account-merge")>();
  return { ...actual, executeMerge: vi.fn(actual.executeMerge) };
});

// AC-28 of docs/specs/account-merge.md.
const tag = `merge-${randomUUID()}`;
const address = (name: string) => `${tag}-${name}@example.test`;
const client = createTestClient();

const addUser = async (name: string) => {
  const [user] = await db
    .insert(schema.users)
    .values({ email: address(name), f3Name: name })
    .returning({ id: schema.users.id });
  if (!user) throw new Error("insert returned no row");
  return user.id;
};

const adminSession = (
  userId: number,
  roles: NonNullable<Session["roles"]>,
): Session => {
  const session = createUserSession({ userId, email: address("admin") });
  return { ...session, roles, user: { ...session.user!, roles } };
};

const signIn = async (userId: number) => {
  const { roles } = await createNationAdminSession();
  await mockAuthWithSession(adminSession(userId, roles ?? []));
};

const remainingUsers = async () =>
  (
    await db
      .select({ email: schema.users.email })
      .from(schema.users)
      .where(sql`${schema.users.email} LIKE ${`${tag}%`}`)
      .orderBy(schema.users.email)
  ).map((user) => user.email);

let adminId: number;
let keptId: number;
let oldId: number;
const everyone = [address("admin"), address("kept"), address("old")];

beforeEach(async () => {
  adminId = await addUser("admin");
  keptId = await addUser("kept");
  oldId = await addUser("old");
  await db
    .insert(schema.apiKeys)
    .values({ key: `${tag}-key`, name: "Old key", ownerId: oldId });
  const [role] = await db
    .select({ id: schema.roles.id })
    .from(schema.roles)
    .where(eq(schema.roles.name, "admin"));
  await db
    .insert(schema.rolesXUsersXOrg)
    .values({ userId: adminId, roleId: role!.id, orgId: F3_NATION_ORG_ID });
  await signIn(adminId);
});

const revokeAdmin = () =>
  db
    .delete(schema.rolesXUsersXOrg)
    .where(eq(schema.rolesXUsersXOrg.userId, adminId));

const padOldEmail = () =>
  db.transaction(async (tx) => {
    // Stands in for a row older than the trigger that trims emails.
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx
      .update(schema.users)
      .set({ email: ` ${address("old")} ` })
      .where(eq(schema.users.id, oldId));
  });

afterEach(async () => {
  vi.restoreAllMocks();
  await revokeAdmin();
  await db.delete(schema.apiKeys).where(eq(schema.apiKeys.key, `${tag}-key`));
  await db
    .delete(schema.slackUsers)
    .where(eq(schema.slackUsers.slackTeamId, tag));
  await db
    .delete(schema.retiredEmails)
    .where(sql`${schema.retiredEmails.email} LIKE ${`${tag}%`}`);
  await db
    .delete(schema.users)
    .where(sql`btrim(${schema.users.email}::text) LIKE ${`${tag}%`}`);
});

const input = {
  keptEmail: address("kept"),
  oldEmails: [address("old")],
  reason: "Lost access to the old inbox",
};
const merge = (overrides: Partial<typeof input> & { commit?: boolean } = {}) =>
  client.accountMerge.adminDirectMerge({ ...input, ...overrides });

describe("accountMerge.adminDirectMerge", () => {
  it("returns the summary and changes nothing by default", async () => {
    const result = await merge();

    expect(result).toMatchObject({
      committed: false,
      summary: {
        keptAccount: { userId: keptId, email: address("kept"), f3Name: "kept" },
        oldAccounts: [{ userId: oldId, email: address("old") }],
        apiKeys: {
          moving: [{ userId: oldId, label: "Old key", count: 1 }],
        },
      },
    });
    expect(await remainingUsers()).toEqual(everyone);
    expect(
      await db
        .select({ id: schema.accountMergeRequests.id })
        .from(schema.accountMergeRequests)
        .where(eq(schema.accountMergeRequests.keptUserId, keptId)),
    ).toEqual([]);
  });

  it("handles an old account stored with a padded email", async () => {
    await padOldEmail();
    expect(await merge({ commit: true })).toMatchObject({ committed: true });
    expect(
      await db
        .select({
          email: sql<string>`${schema.accountMergeRequestEmails.oldEmail}::text`,
        })
        .from(schema.accountMergeRequestEmails)
        .innerJoin(
          schema.accountMergeRequests,
          eq(
            schema.accountMergeRequests.id,
            schema.accountMergeRequestEmails.requestId,
          ),
        )
        .where(eq(schema.accountMergeRequests.keptUserId, keptId)),
    ).toEqual([{ email: address("old") }]);
  });

  it("merges when asked to commit, and stores who did it and why", async () => {
    const preview = await merge();
    // Emails match in any letter case and with spaces around them.
    const result = await merge({
      keptEmail: ` ${input.keptEmail.toUpperCase()} `,
      oldEmails: [address("old").toUpperCase(), address("old")],
      commit: true,
    });

    expect(result).toEqual({
      committed: true,
      summary: preview.summary,
      slack: [],
    });
    expect(await remainingUsers()).toEqual([address("admin"), address("kept")]);
    expect(
      await db
        .select({ ownerId: schema.apiKeys.ownerId })
        .from(schema.apiKeys)
        .where(eq(schema.apiKeys.key, `${tag}-key`)),
    ).toEqual([{ ownerId: keptId }]);
    const [stored] = await db
      .select({
        status: schema.accountMergeRequests.status,
        requestId: schema.accountMergeRequests.id,
        oldEmail: schema.accountMergeRequestEmails.oldEmail,
        adminId: schema.accountMergeRequestEmails.overrideByUserId,
        reason: schema.accountMergeRequestEmails.overrideReason,
        retiredInto: schema.retiredEmails.retiredIntoUserId,
        retiredBy: schema.retiredEmails.requestId,
      })
      .from(schema.accountMergeRequests)
      .innerJoin(
        schema.accountMergeRequestEmails,
        eq(
          schema.accountMergeRequestEmails.requestId,
          schema.accountMergeRequests.id,
        ),
      )
      .innerJoin(
        schema.retiredEmails,
        eq(
          schema.retiredEmails.email,
          schema.accountMergeRequestEmails.oldEmail,
        ),
      )
      .where(eq(schema.accountMergeRequests.keptUserId, keptId));
    expect(stored).toEqual({
      status: "completed",
      requestId: stored?.requestId,
      oldEmail: address("old"),
      adminId,
      reason: input.reason,
      retiredInto: keptId,
      retiredBy: stored?.requestId,
    });
  });

  describe("Slack", () => {
    const usersInfo = (email: string) =>
      Response.json({ ok: true, user: { profile: { email } } });
    const addSlackUser = (slackId: string) =>
      db.insert(schema.slackUsers).values({
        slackId,
        slackTeamId: tag,
        userName: slackId,
        email: address("old"),
        userId: oldId,
        isAdmin: false,
        isOwner: false,
        isBot: false,
      });

    beforeEach(async () => {
      await db.insert(schema.slackSpaces).values({
        teamId: tag,
        workspaceName: "F3 Test",
        botToken: "xoxb-test",
      });
      await addSlackUser("U1");
    });
    afterEach(() =>
      db.delete(schema.slackSpaces).where(eq(schema.slackSpaces.teamId, tag)),
    );

    it.each([false, true])(
      "refuses while a profile has the old email (commit: %s)",
      async (commit) => {
        const fetchMock = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation(() => Promise.resolve(usersInfo(address("old"))));
        await expect(merge({ commit })).rejects.toMatchObject({
          code: "PRECONDITION_FAILED",
          data: {
            reason: "slack_not_clear",
            slack: [
              { workspace: "F3 Test", userName: "U1", status: "holds_email" },
            ],
          },
        });
        expect(await remainingUsers()).toEqual(everyone);

        fetchMock.mockImplementation(() =>
          Promise.resolve(usersInfo(address("kept"))),
        );
        await expect(merge({ commit })).resolves.toMatchObject({
          committed: commit,
          slack: [{ workspace: "F3 Test", userName: "U1", status: "clear" }],
        });
        expect(
          await db
            .select({ userId: schema.slackUsers.userId })
            .from(schema.slackUsers)
            .where(eq(schema.slackUsers.slackTeamId, tag)),
        ).toEqual([{ userId: commit ? keptId : oldId }]);
      },
    );

    it("refuses when a profile is linked after the check", async () => {
      vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
        await addSlackUser("U2");
        return usersInfo(address("kept"));
      });
      await expect(merge({ commit: true })).rejects.toMatchObject({
        code: "CONFLICT",
        data: { reason: "data_changed", categories: ["slackIdentities"] },
      });
      expect(await remainingUsers()).toEqual(everyone);
    });
  });

  it("refuses emails that don't name separate accounts", async () => {
    await expect(
      merge({ oldEmails: [address("old"), address("nobody")], commit: true }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      data: { reason: "email_not_found", emails: [address("nobody")] },
    });
    await expect(
      merge({ keptEmail: address("nobody"), commit: true }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      data: { reason: "email_not_found", emails: [address("nobody")] },
    });
    await expect(
      merge({
        oldEmails: [address("old"), address("kept").toUpperCase()],
        commit: true,
      }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      data: { reason: "kept_email_listed_as_old" },
    });
    expect(await remainingUsers()).toEqual(everyone);
  });

  it("finds an account whose stored email isn't a valid one", async () => {
    const odd = address("josé..old");
    await addUser("josé..old");
    await expect(merge({ oldEmails: [odd] })).resolves.toMatchObject({
      summary: { oldAccounts: [{ email: odd }] },
    });
  });

  it("refuses to delete the admin's own account", async () => {
    await expect(
      merge({ oldEmails: [address("admin")], commit: true }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      data: { reason: "own_account" },
    });
    expect(await remainingUsers()).toEqual(everyone);
  });

  it.each([
    ["a blank reason", { reason: " \n" }],
    ["a NUL character in the reason", { reason: "a\u0000b" }],
    ["a NUL character in an email", { oldEmails: ["a\u0000b@example.test"] }],
    ["no old email", { oldEmails: [] }],
    [
      "more than five old emails",
      { oldEmails: Array.from({ length: 6 }, (_, i) => address(`old${i}`)) },
    ],
  ])("refuses %s", async (_name, overrides) => {
    await expect(merge({ ...overrides, commit: true })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(await remainingUsers()).toEqual(everyone);
  });

  it("changes nothing when the database refuses the merge, and logs no email", async () => {
    const logError = vi.spyOn(logger, "logError").mockReturnValue(undefined);
    await db.execute(
      sql`CREATE TABLE merge_unknown_reference (user_id integer REFERENCES users (id))`,
    );
    try {
      await db.execute(
        sql`INSERT INTO merge_unknown_reference VALUES (${oldId})`,
      );

      await expect(merge({ commit: true })).rejects.toMatchObject({
        code: "INTERNAL_SERVER_ERROR",
        message: "The merge failed and nothing was changed.",
      });
    } finally {
      await db.execute(sql`DROP TABLE merge_unknown_reference`);
    }

    expect(await remainingUsers()).toEqual(everyone);
    expect(
      await db
        .select({ ownerId: schema.apiKeys.ownerId })
        .from(schema.apiKeys)
        .where(eq(schema.apiKeys.key, `${tag}-key`)),
    ).toEqual([{ ownerId: oldId }]);
    expect(
      await db
        .select({ email: schema.retiredEmails.email })
        .from(schema.retiredEmails)
        .where(inArray(schema.retiredEmails.email, everyone)),
    ).toEqual([]);
    expect(logError.mock.calls).toEqual([
      [
        "api.account_merge.failed",
        {
          keptUserId: keptId,
          oldUserIds: [oldId],
          adminId,
          pgCode: "23503",
          constraint: "merge_unknown_reference_user_id_fkey",
          errorName: expect.any(String) as string,
        },
      ],
    ]);
  });

  it("doesn't promise a rollback when the error isn't the database's", async () => {
    const logError = vi.spyOn(logger, "logError").mockReturnValue(undefined);
    vi.mocked(executeMerge).mockRejectedValueOnce(
      Object.assign(new TypeError("closed"), { code: "CONNECTION_CLOSED" }),
    );

    await expect(merge({ commit: true })).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: expect.stringContaining("may not have finished") as string,
    });
    expect(logError.mock.calls[0]?.[1]).toMatchObject({
      errorName: "TypeError",
    });
  });

  it.each([false, true])(
    "refuses an old account in an open request (commit: %s)",
    async (commit) => {
      const [request] = await db
        .insert(schema.accountMergeRequests)
        .values({ keptUserId: oldId, expiresAt: "2999-01-01" })
        .returning({ id: schema.accountMergeRequests.id });

      await expect(merge({ commit })).rejects.toMatchObject({
        code: "CONFLICT",
        data: { reason: "open_request", requestId: request?.id },
      });
      expect(await remainingUsers()).toEqual(everyone);
    },
  );

  describe("while something else is writing", () => {
    /**
     * Runs `write` in a transaction that stays open until `calls` calls started
     * by `start` are waiting for it, then `last`, then commits.
     */
    const whileBlocked = async <T>(
      write: (tx: Tx) => Promise<unknown>,
      start: () => Promise<T>[],
      last: (tx: Tx) => Promise<unknown> = () => Promise.resolve(),
    ) => {
      let settled: Promise<PromiseSettledResult<T>[]> | undefined;
      await db.transaction(async (tx) => {
        await write(tx);
        const [holder] = await tx.execute<{ pid: number }>(
          sql`SELECT pg_backend_pid() AS pid`,
        );
        const calls = start();
        settled = Promise.allSettled(calls);
        await vi.waitFor(
          async () => {
            const [waiting] = await db.execute<{ count: number }>(sql`
              WITH RECURSIVE blocked AS (
                SELECT ${holder!.pid}::int AS pid
                UNION
                SELECT activity.pid FROM pg_stat_activity activity
                JOIN blocked ON blocked.pid = ANY (pg_blocking_pids(activity.pid))
              )
              SELECT count(*)::int - 1 AS count FROM blocked`);
            expect(waiting?.count).toBe(calls.length);
          },
          { timeout: 5000, interval: 20 },
        );
        await last(tx);
      });
      return settled!;
    };
    type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

    const addAttendance = async () => {
      const [workout] = await db
        .insert(schema.eventInstances)
        .values({
          name: tag,
          orgId: TEST_REGION_1_ORG_ID,
          isActive: true,
          highlight: false,
          startDate: "2026-01-01",
        })
        .returning({ id: schema.eventInstances.id });
      await db.insert(schema.attendance).values(
        [keptId, oldId].map((userId) => ({
          userId,
          eventInstanceId: workout!.id,
          attendanceType: "pax" as const,
          isPlanned: false,
        })),
      );
    };
    const giveOldQ = (tx: Tx) =>
      tx
        .update(schema.attendance)
        .set({ attendanceType: "q" })
        .where(eq(schema.attendance.userId, oldId));

    afterEach(async () => {
      await db
        .delete(schema.attendance)
        .where(inArray(schema.attendance.userId, [keptId, oldId]));
      await db
        .delete(schema.eventInstances)
        .where(eq(schema.eventInstances.name, tag));
    });

    it("keeps credit that was raised while the merge waited", async () => {
      await addAttendance();

      const [result] = await whileBlocked(giveOldQ, () => [
        merge({ commit: true }),
      ]);

      expect(result).toMatchObject({
        status: "fulfilled",
        value: { summary: { attendance: { upgraded: 1 } } },
      });
      expect(
        await db
          .select({ type: schema.attendance.attendanceType })
          .from(schema.attendance)
          .where(eq(schema.attendance.userId, keptId)),
      ).toEqual([{ type: "q" }]);
    });

    it("refuses an account whose email changed while the merge waited", async () => {
      const [result] = await whileBlocked(
        (tx) =>
          tx
            .update(schema.users)
            .set({ email: address("renamed") })
            .where(eq(schema.users.id, oldId)),
        () => [merge({ commit: true })],
      );

      expect(result).toMatchObject({
        reason: { code: "CONFLICT", data: { reason: "account_changed" } },
      });
      expect(await remainingUsers()).toContain(address("renamed"));
    });

    it("runs two merges of the same accounts one after the other", async () => {
      const results = await whileBlocked(
        (tx) =>
          tx
            .select({ id: schema.users.id })
            .from(schema.users)
            .where(eq(schema.users.id, oldId))
            .for("update"),
        () => [merge({ commit: true }), merge({ commit: true })],
      );

      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(results.find((r) => r.status === "rejected")).toMatchObject({
        reason: { data: { reason: "account_changed" } },
      });
    });

    it("stops when someone takes a padded account's trimmed email meanwhile", async () => {
      await padOldEmail();
      const [result] = await whileBlocked(
        (tx) =>
          tx
            .insert(schema.users)
            .values({ email: address("old"), f3Name: "New" }),
        () => [merge({ commit: true })],
      );

      expect(result).toMatchObject({
        reason: { code: "CONFLICT", data: { reason: "account_changed" } },
      });
      expect(await remainingUsers()).toContain(address("old"));
      expect(
        await db
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(eq(schema.users.id, oldId)),
      ).toHaveLength(1);
    });

    it("refuses a padded account's trimmed email to someone who waited for the merge", async () => {
      await padOldEmail();
      const [result] = await whileBlocked(
        async (tx) => executeMerge(tx, await resolveMergeAccounts(tx, input)),
        () => [
          db
            .insert(schema.users)
            .values({ email: address("old") })
            .execute(),
        ],
      );

      expect(result?.status).toBe("rejected");
      expect(getPgError((result as PromiseRejectedResult).reason)?.code).toBe(
        RETIRED_EMAIL_SQLSTATE,
      );
      expect(await remainingUsers()).toEqual([
        address("admin"),
        address("kept"),
      ]);
    });

    it("asks to try again after a deadlock", async () => {
      vi.spyOn(logger, "logError").mockReturnValue(undefined);
      await addAttendance();

      const [result] = await whileBlocked(
        async (tx) => {
          // Postgres then always stops the merge, not this transaction.
          await tx.execute(sql`SET LOCAL deadlock_timeout = '30s'`);
          await giveOldQ(tx);
        },
        () => [merge({ commit: true })],
        // The merge holds the users and waits for attendance.
        (tx) =>
          tx
            .update(schema.users)
            .set({ f3Name: "Edited" })
            .where(eq(schema.users.id, oldId)),
      );

      expect(result).toMatchObject({
        reason: { code: "CONFLICT", data: { reason: "busy" } },
      });
      expect(await remainingUsers()).toEqual(everyone);
    });
  });

  describe("authorization", () => {
    const refused = { code: "UNAUTHORIZED" };

    it("refuses a caller who isn't signed in", async () => {
      await mockAuthWithSession(null);
      await expect(merge({ commit: true })).rejects.toMatchObject(refused);
      expect(await remainingUsers()).toEqual(everyone);
    });

    it("refuses someone who was a nation admin when they signed in", async () => {
      await revokeAdmin();
      await expect(merge()).rejects.toMatchObject(refused);
      await expect(merge({ commit: true })).rejects.toMatchObject(refused);
      expect(await remainingUsers()).toEqual(everyone);
    });

    it("refuses the owner of the accounts", async () => {
      await mockAuthWithSession(
        createUserSession({ userId: keptId, email: address("kept") }),
      );
      await expect(merge({ commit: true })).rejects.toMatchObject(refused);
      await expect(merge()).rejects.toMatchObject(refused);
      expect(await remainingUsers()).toEqual(everyone);
    });

    it("refuses an admin of another org", async () => {
      await mockAuthWithSession(
        adminSession(adminId, [
          {
            orgId: TEST_REGION_1_ORG_ID,
            orgName: "Test Region 1",
            roleName: "admin",
          },
        ]),
      );
      await expect(merge({ commit: true })).rejects.toMatchObject(refused);
      expect(await remainingUsers()).toEqual(everyone);
    });

    it("refuses a nation admin API key, which names no person", async () => {
      await signIn(API_KEY_SESSION_USER_ID);
      await expect(merge({ commit: true })).rejects.toMatchObject(refused);
      expect(await remainingUsers()).toEqual(everyone);
    });
  });
});
