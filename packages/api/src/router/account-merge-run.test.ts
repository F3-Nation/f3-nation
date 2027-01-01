import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { asc, eq, inArray, schema, sql } from "@acme/db";
import { mail, Templates } from "@acme/mail";

import { executeMerge } from "../lib/account-merge";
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

// AC-16, AC-17, AC-19 and AC-20 of docs/specs/account-merge.md.
const tag = `merge-run-${randomUUID()}`;
const address = (name: string) => `${tag}-${name}@example.test`;
const { accountMerge } = createTestClient({ authorization: "Bearer test" });
const requests = schema.accountMergeRequests;
const emails = schema.accountMergeRequestEmails;

const names = ["kept", "old", "second", "stranger"] as const;
let ids: Record<(typeof names)[number], number>;
let requestId: number;

const signIn = (name: (typeof names)[number]) =>
  mockAuthWithSession(
    createUserSession({ userId: ids[name], email: address(name) }),
  );
const merge = () => accountMerge.merge({ requestId });

// eslint-disable-next-line @typescript-eslint/unbound-method -- a mock, never called unbound
const sendMail = vi.mocked(mail.sendTemplateMessages);

const utcNow = sql`timezone('utc'::text, now())`;
const prove = (...proven: string[]) =>
  db
    .update(emails)
    .set({ status: "verified", verifiedAt: utcNow })
    .where(inArray(emails.oldEmail, proven.map(address)));
const status = async () =>
  (
    await db
      .select({ status: requests.status })
      .from(requests)
      .where(eq(requests.id, requestId))
  )[0]?.status;
const emailRows = () =>
  db
    .select({
      email: sql<string>`${emails.oldEmail}::text`,
      status: emails.status,
      userId: emails.oldUserId,
      verifiedAt: emails.verifiedAt,
    })
    .from(emails)
    .where(eq(emails.requestId, requestId))
    .orderBy(asc(emails.id));
const remaining = async () =>
  (
    await db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(inArray(schema.users.id, Object.values(ids)))
      .orderBy(asc(schema.users.id))
  ).map((user) => user.id);

/** Nothing merged, and the requester can try again. */
const expectUntouched = async () => {
  expect(await status()).toBe("open");
  expect(await remaining()).toEqual(
    Object.values(ids).sort((left, right) => left - right),
  );
  expect(sendMail).not.toHaveBeenCalled();
};

beforeEach(async () => {
  sendMail.mockReset().mockResolvedValue([]);
  const rows = await db
    .insert(schema.users)
    .values(names.map((name) => ({ email: address(name), f3Name: name })))
    .returning({ id: schema.users.id, f3Name: schema.users.f3Name });
  ids = Object.fromEntries(
    rows.map((row) => [row.f3Name, row.id]),
  ) as typeof ids;
  await db.insert(schema.apiKeys).values({
    key: `${tag}-key`,
    name: "Old key",
    ownerId: ids.old,
  });
  const [request] = await db
    .insert(requests)
    .values({ keptUserId: ids.kept, expiresAt: "2999-01-01" })
    .returning({ id: requests.id });
  requestId = request!.id;
  await db.insert(emails).values(
    (["old", "second"] as const).map((name) => ({
      requestId,
      oldUserId: ids[name],
      oldEmail: address(name),
    })),
  );
  await signIn("kept");
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(schema.apiKeys).where(eq(schema.apiKeys.key, `${tag}-key`));
  await db
    .delete(schema.slackUsers)
    .where(eq(schema.slackUsers.slackTeamId, tag));
  await db.delete(schema.slackSpaces).where(eq(schema.slackSpaces.teamId, tag));
  await db
    .delete(schema.retiredEmails)
    .where(sql`${schema.retiredEmails.email} LIKE ${`${tag}%`}`);
  await db
    .delete(schema.users)
    .where(sql`btrim(${schema.users.email}::text) LIKE ${`${tag}%`}`);
});

describe("accountMerge.merge", () => {
  it("merges every old account and tells each address what moved", async () => {
    await prove("old", "second");

    const result = await merge();

    expect(result).toMatchObject({
      request: { id: requestId, status: "completed", summary: null },
      summary: {
        keptAccount: { userId: ids.kept },
        oldAccounts: [{ userId: ids.old }, { userId: ids.second }],
        apiKeys: { moving: [{ userId: ids.old, count: 1 }] },
      },
    });
    expect(await remaining()).toEqual([ids.kept, ids.stranger]);
    expect(
      await db
        .select({ ownerId: schema.apiKeys.ownerId })
        .from(schema.apiKeys)
        .where(eq(schema.apiKeys.key, `${tag}-key`)),
    ).toEqual([{ ownerId: ids.kept }]);
    expect(
      await db
        .select({
          email: sql<string>`${schema.retiredEmails.email}::text`,
          into: schema.retiredEmails.retiredIntoUserId,
          requestId: schema.retiredEmails.requestId,
        })
        .from(schema.retiredEmails)
        .where(sql`${schema.retiredEmails.email} LIKE ${`${tag}%`}`)
        .orderBy(asc(schema.retiredEmails.email)),
    ).toEqual(
      ["old", "second"].map((name) => ({
        email: address(name),
        into: ids.kept,
        requestId,
      })),
    );

    const about = {
      keptEmail: address("kept"),
      keptF3Name: "kept",
      moved: ["1 API key"],
    };
    const old = [address("old"), address("second")];
    expect(sendMail.mock.calls).toEqual([
      [
        Templates.accountMergeCompleted,
        { ...about, to: address("kept"), audience: "kept", oldEmails: old },
      ],
      ...old.map((to) => [
        Templates.accountMergeCompleted,
        { ...about, to, audience: "old", oldEmails: [to] },
      ]),
    ]);
  });

  it.each(["cancelled", "completed"] as const)(
    "stays the latest request when an old account's later %s one moves",
    async (closed) => {
      await prove("old", "second");
      await db
        .insert(requests)
        .values({ keptUserId: ids.old, status: closed, expiresAt: utcNow });

      await merge();

      expect(
        await db
          .select({ id: requests.id })
          .from(requests)
          .where(eq(requests.keptUserId, ids.kept)),
      ).toHaveLength(2);
      expect((await accountMerge.get({})).request).toMatchObject({
        id: requestId,
        status: "completed",
      });
    },
  );

  it("merges once when it is asked twice at the same time", async () => {
    await prove("old", "second");

    const results = await Promise.allSettled([merge(), merge()]);

    expect(results.map((result) => result.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(
      results.find((result) => result.status === "rejected"),
    ).toMatchObject({
      reason: { data: { reason: "request_closed", status: "completed" } },
    });
    expect(sendMail).toHaveBeenCalledTimes(3);
  });

  it("names the emails that still have to be proven", async () => {
    await prove("old");
    await expect(merge()).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      data: { reason: "emails_not_proven", emails: [address("second")] },
    });
    await expectUntouched();
  });

  it("accepts an admin's override only once its hold has ended", async () => {
    await prove("old");
    const hold = (until: string) =>
      db
        .update(emails)
        .set({
          status: "override_hold",
          overrideAt: utcNow,
          overrideReason: "Lost the inbox",
          overrideByUserId: ids.stranger,
          overrideHoldUntil: sql`${utcNow} + ${until}::interval`,
        })
        .where(eq(emails.oldEmail, address("second")));

    await hold("1 hour");
    await expect(merge()).rejects.toMatchObject({
      data: { reason: "emails_not_proven", emails: [address("second")] },
    });
    await expectUntouched();

    await hold("-1 second");
    expect((await merge()).request.status).toBe("completed");
  });

  it.each(["cancelled", "declined"] as const)(
    "refuses a request that is %s",
    async (closed) => {
      await prove("old", "second");
      await db
        .update(requests)
        .set({ status: closed })
        .where(eq(requests.id, requestId));
      await expect(merge()).rejects.toMatchObject({
        code: "CONFLICT",
        data: { reason: "request_closed", status: closed },
      });
      expect(await remaining()).toHaveLength(4);
    },
  );

  it("refuses an expired request", async () => {
    await prove("old", "second");
    await db
      .update(requests)
      .set({ expiresAt: sql`${utcNow} - interval '1 second'` })
      .where(eq(requests.id, requestId));
    await expect(merge()).rejects.toMatchObject({
      data: { reason: "request_closed", status: "expired" },
    });
    expect(await remaining()).toHaveLength(4);
  });

  describe("who may merge", () => {
    beforeEach(() => prove("old", "second"));
    afterEach(expectUntouched);

    it("hides the request from everyone else, nation admins included", async () => {
      await signIn("stranger");
      await expect(merge()).rejects.toMatchObject({ code: "NOT_FOUND" });
      // The owner of an old account isn't the requester either.
      await signIn("old");
      await expect(merge()).rejects.toMatchObject({ code: "NOT_FOUND" });
      await mockAuthWithSession(await createNationAdminSession());
      await expect(merge()).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("refuses a session cookie alone, an API key and a signed-out call", async () => {
      const cookieOnly = createTestClient().accountMerge;
      await expect(cookieOnly.merge({ requestId })).rejects.toMatchObject({
        code: "UNAUTHORIZED",
        message: expect.stringContaining("Authorization header") as string,
      });
      await mockAuthWithSession({
        ...createUserSession({
          userId: API_KEY_SESSION_USER_ID,
          email: "api-key",
        }),
        apiKey: {
          id: 1,
          key: "test...key",
          ownerId: ids.kept,
          revokedAt: null,
          expiresAt: null,
          orgIds: [],
        },
      });
      await expect(merge()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      await mockAuthWithSession(null);
      await expect(merge()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });
  });

  describe("an old account whose email changed", () => {
    beforeEach(async () => {
      await prove("old", "second");
      await db
        .update(schema.users)
        .set({ email: address("renamed") })
        .where(eq(schema.users.id, ids.old));
    });

    const refused = {
      code: "CONFLICT",
      data: { reason: "account_changed", emails: [address("old")] },
    };

    it("asks for proof again from whoever has the email now", async () => {
      await db
        .update(schema.users)
        .set({ email: address("old") })
        .where(eq(schema.users.id, ids.stranger));

      await expect(merge()).rejects.toMatchObject(refused);

      expect(await emailRows()).toMatchObject([
        {
          email: address("old"),
          status: "awaiting_code",
          userId: ids.stranger,
          verifiedAt: null,
        },
        { email: address("second"), status: "verified", userId: ids.second },
      ]);
      await expectUntouched();
      await expect(merge()).rejects.toMatchObject({
        data: { reason: "emails_not_proven", emails: [address("old")] },
      });
    });

    it("can't be proven again when no other account has the email", async () => {
      await expect(merge()).rejects.toMatchObject(refused);
      expect(await emailRows()).toMatchObject([
        { status: "awaiting_code", userId: null },
        { status: "verified" },
      ]);
      await expect(
        accountMerge.sendCode({ requestId, email: address("old") }),
      ).rejects.toMatchObject({ data: { reason: "account_gone" } });
      await expectUntouched();
    });

    it("doesn't pin an account that the request already has", async () => {
      await db
        .update(schema.users)
        .set({ email: address("old") })
        .where(eq(schema.users.id, ids.kept));
      await expect(merge()).rejects.toMatchObject(refused);
      expect((await emailRows())[0]?.userId).toBeNull();
      await expectUntouched();
    });
  });

  it("refuses when an old account was deleted meanwhile", async () => {
    await prove("old", "second");
    await db.delete(schema.users).where(eq(schema.users.id, ids.second));
    await expect(merge()).rejects.toMatchObject({
      code: "CONFLICT",
      data: { reason: "account_gone" },
    });
    expect(await status()).toBe("open");
    expect(await remaining()).toContain(ids.old);
  });

  describe("Slack", () => {
    const profile = (email: string) =>
      Response.json({ ok: true, user: { profile: { email } } });
    const addProfile = (slackId: string) =>
      db.insert(schema.slackUsers).values({
        slackId,
        slackTeamId: tag,
        userName: slackId,
        email: address("old"),
        userId: ids.old,
        isAdmin: false,
        isOwner: false,
        isBot: false,
      });

    beforeEach(async () => {
      await prove("old", "second");
      await db.insert(schema.slackSpaces).values({
        teamId: tag,
        workspaceName: "F3 Test",
        botToken: "xoxb-test",
      });
      await addProfile("U1");
    });

    it("checks Slack again, and merges once the profile is changed", async () => {
      const fetchMock = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(profile(address("old")));
      const blocking = {
        workspace: "F3 Test",
        userName: "U1",
        status: "holds_email",
      };

      await expect(merge()).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
        data: { reason: "slack_not_clear", slack: [blocking] },
      });
      await expectUntouched();
      const { request } = await accountMerge.get();
      expect(request?.emails[0]?.slack).toEqual([blocking]);
      expect(request?.slackCheckedAt).not.toBeNull();

      fetchMock.mockResolvedValueOnce(profile(address("changed")));
      expect((await merge()).request.status).toBe("completed");
      expect(
        await db
          .select({ userId: schema.slackUsers.userId })
          .from(schema.slackUsers)
          .where(eq(schema.slackUsers.slackTeamId, tag)),
      ).toEqual([{ userId: ids.kept }]);
    });

    /** Runs `change` while Slack is answering that the profile has `email`. */
    const during = (change: () => Promise<unknown>, email = "changed") =>
      vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () => {
        await change();
        return profile(address(email));
      });
    const storedResult = async () =>
      (
        await db
          .select({ slackResult: emails.slackResult })
          .from(emails)
          .where(eq(emails.oldEmail, address("old")))
      )[0]?.slackResult;

    it("refuses when a proof is taken away during the check", async () => {
      during(() =>
        db
          .update(emails)
          .set({ status: "awaiting_code", verifiedAt: null })
          .where(eq(emails.oldEmail, address("old"))),
      );
      await expect(merge()).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
        data: { reason: "emails_not_proven", emails: [address("old")] },
      });
      await expectUntouched();
    });

    it("refuses when an email gets another account during the check", async () => {
      during(() =>
        db
          .update(emails)
          .set({ oldUserId: ids.stranger })
          .where(eq(emails.oldEmail, address("old"))),
      );
      await expect(merge()).rejects.toMatchObject({
        code: "CONFLICT",
        data: { reason: "account_changed", emails: [address("old")] },
      });
      // The answer was about the account the email had before.
      expect(await storedResult()).toBeNull();
      await expectUntouched();
    });

    it("refuses when the request runs out during the check", async () => {
      during(() =>
        db
          .update(requests)
          .set({ expiresAt: sql`${utcNow} - interval '1 second'` })
          .where(eq(requests.id, requestId)),
      );
      await expect(merge()).rejects.toMatchObject({
        code: "CONFLICT",
        data: { reason: "request_closed", status: "expired" },
      });
      expect(await remaining()).toHaveLength(4);
      expect(sendMail).not.toHaveBeenCalled();
    });

    it("doesn't store its answer over a later check's", async () => {
      during(
        () =>
          db
            .update(requests)
            .set({ slackCheckedAt: sql`timezone('utc', clock_timestamp())` })
            .where(eq(requests.id, requestId)),
        "old",
      );
      await expect(merge()).rejects.toMatchObject({
        data: { reason: "slack_not_clear" },
      });
      expect(await storedResult()).toBeNull();
    });

    it("refuses when a profile is linked after the check", async () => {
      vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () => {
        await addProfile("U2");
        return profile(address("changed"));
      });
      await expect(merge()).rejects.toMatchObject({
        code: "CONFLICT",
        data: { reason: "data_changed" },
      });
      await expectUntouched();
    });
  });

  it("changes nothing when the merge fails, and says so", async () => {
    await prove("old", "second");
    const logError = vi.spyOn(logger, "logError").mockReturnValue(undefined);
    const { executeMerge: actual } = await vi.importActual<
      typeof import("../lib/account-merge")
    >("../lib/account-merge");
    vi.mocked(executeMerge).mockImplementationOnce(async (tx, params) => {
      await actual(tx, params);
      throw Object.assign(new Error(address("old")), { code: "23514" });
    });

    await expect(merge()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "The merge failed and nothing was changed.",
    });

    await expectUntouched();
    expect(JSON.stringify(logError.mock.calls)).not.toContain(tag);
    expect(logError.mock.calls).toMatchObject([
      ["api.account_merge.failed", { requestId, pgCode: "23514" }],
    ]);
    // The same request can be merged afterwards.
    expect((await merge()).request.status).toBe("completed");
  });

  it("stands when an email can't be sent", async () => {
    await prove("old", "second");
    const logError = vi.spyOn(logger, "logError").mockReturnValue(undefined);
    sendMail.mockRejectedValueOnce(new Error(address("kept")));

    expect((await merge()).request.status).toBe("completed");

    expect(sendMail).toHaveBeenCalledTimes(3);
    expect(logError.mock.calls).toEqual([
      [
        "api.account_merge.notice_failed",
        { requestId, notice: "completed", failed: 1, sent: 2 },
      ],
    ]);
  });
});
