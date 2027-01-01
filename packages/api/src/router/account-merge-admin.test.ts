import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { eq, inArray, schema, sql } from "@acme/db";
import { mail, Templates } from "@acme/mail";
import type { TemplateType } from "@acme/mail";
import { F3_NATION_ORG_ID } from "@acme/shared/app/constants";

import * as logger from "../logger";
import {
  createAdminSession,
  createNationAdminSession,
  createTestClient,
  createUserSession,
  db,
  mockAuthWithSession,
} from "../__tests__/test-utils";

// AC-23 to AC-27 of docs/specs/account-merge.md.
const tag = `merge-admin-${randomUUID()}`;
const address = (name: string) => `${tag}-${name}@example.test`;
const { accountMerge } = createTestClient({ authorization: "Bearer test" });
const requests = schema.accountMergeRequests;
const emails = schema.accountMergeRequestEmails;
const retired = schema.retiredEmails;
const reason = "He lost that mailbox";
const utcNow = sql`timezone('utc'::text, now())`;

const names = ["admin", "kept", "old", "stranger"] as const;
type Name = (typeof names)[number];
let ids: Record<Name, number>;

// eslint-disable-next-line @typescript-eslint/unbound-method -- a mock, never called unbound
const sendMail = vi.mocked(mail.sendTemplateMessages);
type Overridden = TemplateType[Templates.accountMergeOverridden] & {
  to: string;
  declineUrl?: string;
};
const overrideNotices = () =>
  sendMail.mock.calls
    .filter(([template]) => template === Templates.accountMergeOverridden)
    .map(([, message]) => message as unknown as Overridden);

const signIn = (name: Name) =>
  mockAuthWithSession(
    createUserSession({ userId: ids[name], email: address(name) }),
  );
const signInAdmin = async () => {
  const roles = (await createNationAdminSession()).roles ?? [];
  const session = createUserSession({
    userId: ids.admin,
    email: address("admin"),
  });
  await mockAuthWithSession({
    ...session,
    roles,
    user: { ...session.user!, roles },
  });
};

/** Opens a request for an account and returns its one email's row ID. */
const open = async (kept: Name, old: Name = "old") => {
  const [request] = await db
    .insert(requests)
    .values({
      keptUserId: ids[kept],
      expiresAt: sql`${utcNow} + interval '1 day'`,
    })
    .returning({ id: requests.id });
  const [email] = await db
    .insert(emails)
    .values({
      requestId: request!.id,
      oldUserId: ids[old],
      oldEmail: address(old),
    })
    .returning({ id: emails.id });
  return { requestId: request!.id, emailId: email!.id };
};
const emailRow = async (emailId: number) =>
  (await db.select().from(emails).where(eq(emails.id, emailId)))[0]!;
const requestRow = async (requestId: number) =>
  (await db.select().from(requests).where(eq(requests.id, requestId)))[0]!;
const endHold = (emailId: number) =>
  db
    .update(emails)
    .set({ overrideHoldUntil: sql`${utcNow} - interval '1 second'` })
    .where(eq(emails.id, emailId));
const hoursFromNow = (iso: string) =>
  (new Date(iso).getTime() - Date.now()) / 3_600_000;

const revokeAdmin = () =>
  db
    .delete(schema.rolesXUsersXOrg)
    .where(eq(schema.rolesXUsersXOrg.userId, ids.admin));

beforeEach(async () => {
  sendMail.mockReset().mockResolvedValue([]);
  const rows = await db
    .insert(schema.users)
    .values(names.map((name) => ({ email: address(name), f3Name: name })))
    .returning({ id: schema.users.id, f3Name: schema.users.f3Name });
  ids = Object.fromEntries(
    rows.map((row) => [row.f3Name, row.id]),
  ) as typeof ids;
  const [role] = await db
    .select({ id: schema.roles.id })
    .from(schema.roles)
    .where(eq(schema.roles.name, "admin"));
  await db
    .insert(schema.rolesXUsersXOrg)
    .values({ userId: ids.admin, roleId: role!.id, orgId: F3_NATION_ORG_ID });
  await signInAdmin();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await revokeAdmin();
  // Before the users: deleting a requester and the overriding admin in one
  // statement breaks the emails' foreign key.
  await db
    .delete(requests)
    .where(inArray(requests.keptUserId, Object.values(ids)));
  await db.delete(retired).where(sql`${retired.email} LIKE ${`${tag}%`}`);
  await db
    .delete(schema.users)
    .where(sql`${schema.users.email} LIKE ${`${tag}%`}`);
});

describe("overriding an email", () => {
  it("starts a 72-hour hold, records who and why, and tells both people", async () => {
    const { requestId, emailId } = await open("kept");

    const { holdUntil } = await accountMerge.adminOverrideEmail({
      emailId,
      reason,
    });

    expect(hoursFromNow(holdUntil)).toBeCloseTo(72, 1);
    expect(await emailRow(emailId)).toMatchObject({
      status: "override_hold",
      overrideByUserId: ids.admin,
      overrideReason: reason,
      overrideAt: expect.any(String) as string,
    });
    const { expiresAt } = await requestRow(requestId);
    expect(hoursFromNow(`${expiresAt.replace(" ", "T")}Z`)).toBeCloseTo(
      72 + 7 * 24,
      1,
    );
    const [toOld, toRequester] = overrideNotices();
    expect(toOld).toMatchObject({
      to: address("old"),
      audience: "oldEmail",
      holdUntil,
      keptEmail: address("kept"),
    });
    expect(toOld?.declineUrl).toContain("/account-merge/decline#token=");
    expect(toRequester).toMatchObject({
      to: address("kept"),
      audience: "requester",
      holdUntil,
    });
    expect(toRequester).not.toHaveProperty("declineUrl");
  });

  it("keeps a later expiry", async () => {
    const { requestId, emailId } = await open("kept");
    await db
      .update(requests)
      .set({ expiresAt: "2999-01-01 00:00:00" })
      .where(eq(requests.id, requestId));
    await accountMerge.adminOverrideEmail({ emailId, reason });
    expect((await requestRow(requestId)).expiresAt).toContain("2999-01-01");
  });

  it("lets the requester merge only once the hold has ended", async () => {
    const { requestId, emailId } = await open("kept");
    await accountMerge.adminOverrideEmail({ emailId, reason });
    await signIn("kept");

    await expect(accountMerge.merge({ requestId })).rejects.toMatchObject({
      data: { reason: "emails_not_proven" },
    });
    await endHold(emailId);
    await expect(accountMerge.merge({ requestId })).resolves.toMatchObject({
      request: { status: "completed" },
    });
  });

  it("can be declined from its email during the hold", async () => {
    const { requestId, emailId } = await open("kept");
    await accountMerge.adminOverrideEmail({ emailId, reason });
    const token = new URL(overrideNotices()[0]!.declineUrl!).hash.replace(
      "#token=",
      "",
    );
    await mockAuthWithSession(null);
    await accountMerge.decline({ token });

    expect((await requestRow(requestId)).status).toBe("declined");
    await signInAdmin();
    await expect(
      accountMerge.adminOverrideEmail({ emailId, reason }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      data: { reason: "request_closed" },
    });
  });

  it("is not saved when the old email can't be told", async () => {
    const logError = vi.spyOn(logger, "logError").mockReturnValue(undefined);
    const { requestId, emailId } = await open("kept");
    await db
      .update(emails)
      .set({
        codeHash: "a-code-hash",
        codeExpiresAt: sql`${utcNow} + interval '10 minutes'`,
      })
      .where(eq(emails.id, emailId));
    const code = await emailRow(emailId);
    const before = await requestRow(requestId);
    sendMail.mockRejectedValueOnce(new Error("refused"));

    await expect(
      accountMerge.adminOverrideEmail({ emailId, reason }),
    ).rejects.toMatchObject({ code: "BAD_GATEWAY" });

    expect(await emailRow(emailId)).toMatchObject({
      status: "awaiting_code",
      overrideByUserId: null,
      overrideReason: null,
      overrideHoldUntil: null,
      codeHash: "a-code-hash",
      codeExpiresAt: code.codeExpiresAt,
    });
    expect((await requestRow(requestId)).expiresAt).toBe(before.expiresAt);
    expect(overrideNotices()).toHaveLength(1);
    expect(logError.mock.calls).toEqual([
      [
        "api.account_merge.override_notice_failed",
        { requestId, emailId, adminId: ids.admin },
      ],
    ]);
  });

  it("keeps another override's window when its own notice fails", async () => {
    vi.spyOn(logger, "logError").mockReturnValue(undefined);
    const { requestId, emailId } = await open("kept");
    const [second] = await db
      .insert(emails)
      .values({
        requestId,
        oldUserId: ids.stranger,
        oldEmail: address("stranger"),
      })
      .returning({ id: emails.id });
    sendMail.mockImplementationOnce(async () => {
      await accountMerge.adminOverrideEmail({ emailId: second!.id, reason });
      throw new Error("refused");
    });

    await expect(
      accountMerge.adminOverrideEmail({ emailId, reason }),
    ).rejects.toMatchObject({ code: "BAD_GATEWAY" });

    expect((await emailRow(second!.id)).status).toBe("override_hold");
    // 72 hours of hold, then seven days.
    const { expiresAt } = await requestRow(requestId);
    expect(hoursFromNow(`${expiresAt.replace(" ", "T")}Z`)).toBeGreaterThan(
      239,
    );
  });

  it("is refused when the request expires while it waits for it", async () => {
    const { requestId, emailId } = await open("kept");
    let release!: () => void;
    let locked!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    const holder = db.transaction(async (tx) => {
      await tx
        .update(requests)
        .set({ expiresAt: sql`${utcNow} - interval '1 second'` })
        .where(eq(requests.id, requestId));
      locked();
      await held;
    });
    await isLocked;

    const call = accountMerge.adminOverrideEmail({ emailId, reason });
    call.catch(() => undefined); // Asserted once the lock is let go.
    // Long enough for the call to pass its own expiry sweep and block.
    await new Promise((resolve) => setTimeout(resolve, 500));
    release();
    await holder;
    await expect(call).rejects.toMatchObject({
      data: { reason: "request_closed", status: "expired" },
    });
    expect((await emailRow(emailId)).status).toBe("awaiting_code");
  });

  it("is refused for an email that is already proven or overridden", async () => {
    const { emailId } = await open("kept");
    await accountMerge.adminOverrideEmail({ emailId, reason });
    for (const status of ["override_hold", "verified"] as const) {
      await db.update(emails).set({ status }).where(eq(emails.id, emailId));
      await expect(
        accountMerge.adminOverrideEmail({ emailId, reason: "again" }),
      ).rejects.toMatchObject({ data: { reason: "email_already_verified" } });
    }
    expect((await emailRow(emailId)).overrideReason).toBe(reason);
  });

  it("is refused while another open request holds the email", async () => {
    const theirs = await open("stranger");
    const { emailId } = await open("kept");
    await accountMerge.adminOverrideEmail({ emailId: theirs.emailId, reason });
    await expect(
      accountMerge.adminOverrideEmail({ emailId, reason }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      data: {
        reason: "email_in_open_request",
        requestId: theirs.requestId,
      },
    });
    expect((await emailRow(emailId)).status).toBe("awaiting_code");
  });

  it("is refused once the account is gone, the request has expired or the ID is unknown", async () => {
    const { requestId, emailId } = await open("kept");
    await db
      .update(emails)
      .set({ oldUserId: null })
      .where(eq(emails.id, emailId));
    await expect(
      accountMerge.adminOverrideEmail({ emailId, reason }),
    ).rejects.toMatchObject({ data: { reason: "account_gone" } });
    await db
      .update(requests)
      .set({ expiresAt: sql`${utcNow} - interval '1 second'` })
      .where(eq(requests.id, requestId));
    await expect(
      accountMerge.adminOverrideEmail({ emailId, reason }),
    ).rejects.toMatchObject({
      data: { reason: "request_closed", status: "expired" },
    });
    await expect(
      accountMerge.adminOverrideEmail({ emailId: 2147483647, reason }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("tells the old email when the request is cancelled", async () => {
    const { requestId, emailId } = await open("kept");
    await accountMerge.adminOverrideEmail({ emailId, reason });
    sendMail.mockClear();
    await signIn("kept");
    await accountMerge.cancel({ requestId });
    expect(sendMail.mock.calls).toEqual([
      [
        Templates.accountMergeCancelled,
        expect.objectContaining({ to: address("old") }),
      ],
    ]);
  });
});

describe("clearing a decline", () => {
  const decline = async () => {
    const found = await open("kept");
    await db
      .update(emails)
      .set({ status: "declined", declinedAt: utcNow })
      .where(eq(emails.id, found.emailId));
    await db
      .update(requests)
      .set({ status: "declined" })
      .where(eq(requests.id, found.requestId));
    return found;
  };
  const askAgain = async () => {
    await signIn("kept");
    const answer = accountMerge.create({ oldEmails: [address("old")] });
    await answer.catch(() => undefined);
    await signInAdmin();
    return answer;
  };

  it("records who and why, and lets the requester ask again", async () => {
    const { requestId, emailId } = await decline();
    await expect(askAgain()).rejects.toMatchObject({
      data: { reason: "declined" },
    });

    await accountMerge.adminClearDecline({ emailId, reason });

    expect(await emailRow(emailId)).toMatchObject({
      status: "declined",
      declineClearedByUserId: ids.admin,
      declineClearedReason: reason,
      declineClearedAt: expect.any(String) as string,
    });
    expect((await requestRow(requestId)).status).toBe("declined");
    await expect(askAgain()).resolves.toMatchObject({
      request: { status: "open" },
    });
  });

  it("is refused without a decline, and the second time", async () => {
    const { emailId } = await open("stranger");
    await expect(
      accountMerge.adminClearDecline({ emailId, reason }),
    ).rejects.toMatchObject({ data: { reason: "not_declined" } });

    const declined = await decline();
    await accountMerge.adminClearDecline({
      emailId: declined.emailId,
      reason,
    });
    await expect(
      accountMerge.adminClearDecline({
        emailId: declined.emailId,
        reason: "again",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await emailRow(declined.emailId)).declineClearedReason).toBe(
      reason,
    );
  });
});

describe("lifting a retired email", () => {
  it("records who and why, and the email can be registered again", async () => {
    const email = address("gone");
    await db.insert(retired).values({ email, retiredIntoUserId: ids.kept });
    const register = () => db.insert(schema.users).values({ email });
    await expect(register()).rejects.toThrow();

    await accountMerge.adminLiftRetiredEmail({
      email: email.toUpperCase(),
      reason,
    });

    expect(
      (await db.select().from(retired).where(eq(retired.email, email)))[0],
    ).toMatchObject({
      liftedByUserId: ids.admin,
      liftReason: reason,
      liftedAt: expect.any(String) as string,
    });
    await register();
    const listed = await accountMerge.adminRetiredEmails({ search: email });
    expect(listed).toMatchObject({
      totalCount: 1,
      retiredEmails: [
        {
          email,
          mergedIntoEmail: address("kept"),
          lifted: { by: "admin", reason },
        },
      ],
    });
    await expect(
      accountMerge.adminLiftRetiredEmail({ email, reason: "again" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("listing", () => {
  it("shows one status at a time, with what admins did", async () => {
    const { requestId, emailId } = await open("kept");
    await accountMerge.adminOverrideEmail({ emailId, reason });
    const stale = await open("stranger");
    await db
      .update(requests)
      .set({ expiresAt: sql`${utcNow} - interval '1 second'` })
      .where(eq(requests.id, stale.requestId));

    const shown = await accountMerge.adminList({ status: "open", search: tag });
    expect(shown).toMatchObject({
      totalCount: 1,
      requests: [
        {
          id: requestId,
          status: "open",
          keptEmail: address("kept"),
          keptF3Name: "kept",
          emails: [
            {
              id: emailId,
              email: address("old"),
              status: "override_hold",
              accountExists: true,
              codesSent: 0,
              declinedAt: null,
              override: { by: "admin", reason },
              declineCleared: null,
            },
          ],
        },
      ],
    });
    expect(JSON.stringify(shown)).not.toMatch(/hash/i);
    const expired = await accountMerge.adminList({
      status: "expired",
      search: tag,
    });
    expect(expired.requests.map(({ id }) => id)).toEqual([stale.requestId]);
  });

  it("searches both emails, takes % literally, and pages newest first", async () => {
    const first = await open("kept");
    const second = await open("stranger", "admin");
    const find = async (search: string, page = {}) =>
      (
        await accountMerge.adminList({ status: "open", search, ...page })
      ).requests.map(({ id }) => id);

    expect(await find(address("KEPT"))).toEqual([first.requestId]);
    expect(await find(address("admin"))).toEqual([second.requestId]);
    expect(await find(`${tag}%`)).toEqual([]);
    expect(await find(tag)).toEqual([second.requestId, first.requestId]);
    expect(await find(tag, { pageSize: 1, pageIndex: 1 })).toEqual([
      first.requestId,
    ]);
    await db
      .insert(retired)
      .values({ email: address("gone"), retiredIntoUserId: ids.kept });
    expect(
      await accountMerge.adminRetiredEmails({ search: `${tag}%` }),
    ).toEqual({ totalCount: 0, retiredEmails: [] });
  });
});

describe("who may do it", () => {
  let calls: Record<string, () => Promise<unknown>>;
  let emailId: number;
  beforeEach(async () => {
    ({ emailId } = await open("kept"));
    await db
      .insert(retired)
      .values({ email: address("gone"), retiredIntoUserId: ids.kept });
    calls = {
      list: () => accountMerge.adminList({ status: "open" }),
      retired: () => accountMerge.adminRetiredEmails({}),
      override: () => accountMerge.adminOverrideEmail({ emailId, reason }),
      clear: () => accountMerge.adminClearDecline({ emailId, reason }),
      lift: () =>
        accountMerge.adminLiftRetiredEmail({ email: address("gone"), reason }),
    };
  });
  const expectRefused = async () => {
    for (const call of Object.values(calls))
      await expect(call()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect((await emailRow(emailId)).status).toBe("awaiting_code");
  };

  it("refuses a region admin, the requester and a visitor", async () => {
    await mockAuthWithSession(await createAdminSession());
    await expectRefused();
    await signIn("kept");
    await expectRefused();
    await mockAuthWithSession(null);
    await expectRefused();
  });

  it("refuses someone who was a nation admin when they signed in", async () => {
    await revokeAdmin();
    await expectRefused();
  });

  it("refuses a change with a session cookie alone, and a blank reason", async () => {
    const cookie = createTestClient().accountMerge;
    for (const call of [
      () => cookie.adminOverrideEmail({ emailId, reason }),
      () => cookie.adminClearDecline({ emailId, reason }),
      () => cookie.adminLiftRetiredEmail({ email: address("gone"), reason }),
    ])
      await expect(call()).rejects.toMatchObject({
        code: "UNAUTHORIZED",
        message: expect.stringContaining("Authorization header") as string,
      });
    await expect(
      accountMerge.adminOverrideEmail({ emailId, reason: "  " }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await emailRow(emailId)).status).toBe("awaiting_code");
  });
});
