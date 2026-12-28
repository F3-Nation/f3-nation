import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Session } from "@acme/auth";
import { eq, inArray, schema, sql } from "@acme/db";
import { TEST_REGION_1_ORG_ID } from "@acme/shared/app/constants";

import * as logger from "../logger";
import { API_KEY_SESSION_USER_ID } from "../shared";
import {
  createNationAdminSession,
  createTestClient,
  createUserSession,
  db,
  mockAuthWithSession,
} from "../__tests__/test-utils";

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
  await signIn(adminId);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(schema.apiKeys).where(eq(schema.apiKeys.key, `${tag}-key`));
  await db
    .delete(schema.slackUsers)
    .where(eq(schema.slackUsers.slackTeamId, tag));
  await db
    .delete(schema.retiredEmails)
    .where(sql`${schema.retiredEmails.email} LIKE ${`${tag}%`}`);
  await db
    .delete(schema.users)
    .where(sql`${schema.users.email} LIKE ${`${tag}%`}`);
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

  it("merges when asked to commit, and stores who did it and why", async () => {
    const preview = await merge();
    // Emails match in any letter case and with spaces around them.
    const result = await merge({
      keptEmail: ` ${input.keptEmail.toUpperCase()} `,
      oldEmails: [address("old").toUpperCase(), address("old")],
      commit: true,
    });

    expect(result).toEqual({ committed: true, summary: preview.summary });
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

  it.each([false, true])(
    "refuses an old account linked to Slack (commit: %s)",
    async (commit) => {
      const slackUser = {
        slackId: "U1",
        slackTeamId: tag,
        userName: "old",
        isAdmin: false,
        isOwner: false,
        isBot: false,
      };
      const refused = {
        code: "PRECONDITION_FAILED",
        data: { reason: "slack_identity_linked" },
      };
      await db.insert(schema.slackUsers).values({
        ...slackUser,
        email: "other@example.test",
        userId: oldId,
      });
      await expect(merge({ commit })).rejects.toMatchObject(refused);

      // An unlinked profile that still has the old email counts too.
      await db
        .update(schema.slackUsers)
        .set({ userId: null, email: address("old").toUpperCase() })
        .where(eq(schema.slackUsers.slackTeamId, tag));
      await expect(merge({ commit })).rejects.toMatchObject(refused);
      expect(await remainingUsers()).toEqual(everyone);

      await db
        .update(schema.slackUsers)
        .set({ userId: keptId, email: address("kept") })
        .where(eq(schema.slackUsers.slackTeamId, tag));
      await expect(merge({ commit })).resolves.toMatchObject({
        committed: commit,
      });
    },
  );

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
        },
      ],
    ]);
  });

  describe("authorization", () => {
    const refused = { code: "UNAUTHORIZED" };

    it("refuses a caller who isn't signed in", async () => {
      await mockAuthWithSession(null);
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
