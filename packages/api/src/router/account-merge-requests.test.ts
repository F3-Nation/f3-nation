import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { and, eq, inArray, schema, sql } from "@acme/db";
import { env } from "@acme/env";
import { mail, Templates } from "@acme/mail";
import type { TemplateType } from "@acme/mail";

import {
  createMergeRequest,
  sendMergeCode,
  verifyMergeCode,
} from "../lib/account-merge-requests";
import * as logger from "../logger";
import { API_KEY_SESSION_USER_ID } from "../shared";
import {
  createNationAdminSession,
  createTestClient,
  createUserSession,
  db,
  mockAuthWithSession,
} from "../__tests__/test-utils";

vi.mock("@acme/env", async (importOriginal) => {
  const actual: { env: object } = await importOriginal();
  return { env: { ...actual.env } };
});

// AC-1 to AC-13 of docs/specs/account-merge.md.
const tag = `merge-request-${randomUUID()}`;
const address = (name: string) => `${tag}-${name}@example.test`;
const { accountMerge } = createTestClient();
const originalEnv = { ...env };
const requests = schema.accountMergeRequests;
const emails = schema.accountMergeRequestEmails;

const names = ["kept", "old", "second", "stranger"] as const;
let ids: Record<(typeof names)[number], number>;

const signIn = (name: (typeof names)[number]) =>
  mockAuthWithSession(
    createUserSession({ userId: ids[name], email: address(name) }),
  );

// eslint-disable-next-line @typescript-eslint/unbound-method -- a mock, never called unbound
const sendMail = vi.mocked(mail.sendTemplateMessages);
type Sent<T extends Templates> = TemplateType[T] & { to: string | string[] };
const sent = <T extends Templates>(template: T) =>
  sendMail.mock.calls
    .filter(([name]) => name === template)
    .map(([, message]) => message as unknown as Sent<T>);
const lastCode = () => sent(Templates.accountMergeCode).at(-1)!;
const tokenOf = (message: { declineUrl: string }) =>
  new URL(message.declineUrl).hash.replace("#token=", "");
const wrongCode = (code: string) => (code === "123456" ? "654321" : "123456");

const create = async (oldEmails = [address("old")]) =>
  (await accountMerge.create({ oldEmails })).request;
const send = (requestId: number, name = "old") =>
  accountMerge.sendCode({ requestId, email: address(name) });
const verify = (requestId: number, code: string, name = "old") =>
  accountMerge.verifyCode({ requestId, email: address(name), code });

const emailRow = async (requestId: number, name = "old") => {
  const [row] = await db
    .select()
    .from(emails)
    .where(
      and(eq(emails.requestId, requestId), eq(emails.oldEmail, address(name))),
    );
  return row!;
};
const requestCount = async () =>
  (
    await db
      .select({ id: requests.id })
      .from(requests)
      .where(inArray(requests.keptUserId, Object.values(ids)))
  ).length;
const expire = (requestId: number) =>
  db
    .update(requests)
    .set({ expiresAt: sql`timezone('utc', now()) - interval '1 second'` })
    .where(eq(requests.id, requestId));

const openRequest = async (keptUserId: number) => {
  const [row] = await db
    .insert(requests)
    .values({ keptUserId, expiresAt: "2999-01-01" })
    .returning();
  return row!;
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
  await signIn("kept");
});

afterEach(async () => {
  vi.restoreAllMocks();
  Object.assign(env, originalEnv);
  await db
    .delete(schema.apiKeys)
    .where(inArray(schema.apiKeys.ownerId, Object.values(ids)));
  await db
    .delete(requests)
    .where(inArray(requests.keptUserId, Object.values(ids)));
  await db
    .delete(schema.users)
    .where(sql`btrim(${schema.users.email}::text) LIKE ${`${tag}%`}`);
});

describe("asking for a merge", () => {
  it("opens a 14-day request pinned to the accounts, and changes no account", async () => {
    const before = await db
      .select()
      .from(schema.users)
      .where(inArray(schema.users.id, Object.values(ids)))
      .orderBy(schema.users.id);

    const request = await create([
      address("old").toUpperCase(),
      address("second"),
    ]);

    expect(request).toEqual({
      id: request.id,
      status: "open",
      expiresAt: request.expiresAt,
      slackCheckedAt: request.slackCheckedAt,
      emails: ["old", "second"].map((name) => ({
        email: address(name),
        status: "awaiting_code",
        codeExpiresAt: null,
        holdUntil: null,
        slack: null,
      })),
      summary: null,
    });
    const days = (Date.parse(request.expiresAt) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(13.99);
    expect(days).toBeLessThan(14.01);
    expect((await emailRow(request.id)).oldUserId).toBe(ids.old);
    expect(
      await db
        .select()
        .from(schema.users)
        .where(inArray(schema.users.id, Object.values(ids)))
        .orderBy(schema.users.id),
    ).toEqual(before);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it.each([
    ["no account", ["nobody"], "email_not_found"],
    ["the caller's own account", ["kept"], "kept_email_listed_as_old"],
  ])("refuses an email of %s", async (_name, listed, reason) => {
    await expect(
      create([address("old"), ...listed.map((name) => address(name))]),
    ).rejects.toMatchObject({ code: "BAD_REQUEST", data: { reason } });
    expect(await requestCount()).toBe(0);
  });

  it("refuses an email that is busy in someone else's request", async () => {
    await signIn("stranger");
    const { id } = await create([address("old")]);
    await send(id);
    await verify(id, lastCode().code);

    await signIn("kept");
    await expect(create([address("old")])).rejects.toMatchObject({
      code: "BAD_REQUEST",
      data: { reason: "email_in_open_request" },
    });
    await expect(create([address("stranger")])).rejects.toMatchObject({
      code: "BAD_REQUEST",
      data: { reason: "email_has_open_request" },
    });
    expect(await requestCount()).toBe(1);
  });

  it("refuses a caller with an open request, or proven in one", async () => {
    const { id } = await create([address("old")]);
    await send(id);
    await verify(id, lastCode().code);
    await expect(create([address("second")])).rejects.toMatchObject({
      code: "CONFLICT",
      data: { reason: "request_open" },
    });

    await signIn("old");
    await expect(create([address("second")])).rejects.toMatchObject({
      code: "CONFLICT",
      data: { reason: "listed_in_open_request" },
    });
    expect(await requestCount()).toBe(1);
  });

  it("opens only one of two requests that list each other", async () => {
    const results = await Promise.allSettled([
      createMergeRequest(db, ids.kept, [address("old")]),
      createMergeRequest(db, ids.old, [address("kept")]),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({
      reason: { data: { reason: "email_has_open_request" } },
    });
    expect(await requestCount()).toBe(1);
  });

  it("isn't blocked by a request that lists an email without proving it", async () => {
    await signIn("stranger");
    await create([address("kept"), address("old")]);

    await signIn("kept");
    await expect(create([address("old")])).resolves.toMatchObject({
      status: "open",
    });
  });

  it("is blocked by an override only once its hold ends", async () => {
    await signIn("stranger");
    const { id } = await create();
    const hold = (until: string) =>
      db
        .update(emails)
        .set({
          status: "override_hold",
          overrideByUserId: ids.second,
          overrideAt: "2020-01-01",
          overrideReason: "test",
          overrideHoldUntil: until,
        })
        .where(eq(emails.requestId, id));

    await signIn("kept");
    await hold("2020-01-02");
    await expect(create()).rejects.toMatchObject({
      data: { reason: "email_in_open_request" },
    });
    await hold("2999-01-01");
    await expect(create()).resolves.toMatchObject({ status: "open" });
  });

  it("refuses a proven email that someone else has registered since", async () => {
    const { id } = await create();
    await send(id);
    await verify(id, lastCode().code);
    await db
      .update(schema.users)
      .set({ email: address("moved") })
      .where(eq(schema.users.id, ids.old));
    await db
      .update(schema.users)
      .set({ email: address("old") })
      .where(eq(schema.users.id, ids.second));

    await signIn("stranger");
    await expect(create()).rejects.toMatchObject({
      code: "BAD_REQUEST",
      data: { reason: "email_in_open_request" },
    });
  });

  it("limits how often one user can try emails", async () => {
    for (let i = 0; i < 20; i++)
      await expect(create([address("nobody")])).rejects.toMatchObject({
        data: { reason: "email_not_found" },
      });
    await expect(create()).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
      data: { reason: "too_many_requests" },
    });
    await signIn("stranger");
    await expect(create()).resolves.toMatchObject({ status: "open" });
  });
});

describe("reading a request", () => {
  it("returns the latest request, or null without one", async () => {
    expect(await accountMerge.get()).toEqual({ request: null });
    const first = await create();
    await accountMerge.cancel({ requestId: first.id });
    const second = await create();

    expect((await accountMerge.get()).request?.id).toBe(second.id);
    expect(
      (await accountMerge.get({ requestId: first.id })).request,
    ).toMatchObject({ id: first.id, status: "cancelled" });
  });

  it("shows an old account's data only once its email is proven", async () => {
    await db.insert(schema.apiKeys).values(
      (["old", "second"] as const).map((name) => ({
        key: `${tag}-${name}`,
        name: `${name} key`,
        ownerId: ids[name],
      })),
    );
    const { id } = await create([address("old"), address("second")]);
    expect((await accountMerge.get()).request?.summary).toBeNull();

    await send(id);
    const { request } = await verify(id, lastCode().code);

    expect(request.summary?.oldAccounts.map((old) => old.userId)).toEqual([
      ids.old,
    ]);
    expect(request.summary?.apiKeys.moving).toEqual([
      { userId: ids.old, label: "old key", count: 1 },
    ]);
    expect(JSON.stringify(request)).not.toContain("second key");
  });

  it("works for accounts stored with padded emails", async () => {
    await db.transaction(async (tx) => {
      // Stands in for rows older than the trigger that trims emails.
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      for (const name of ["kept", "old"] as const)
        await tx
          .update(schema.users)
          .set({ email: `  ${address(name)} ` })
          .where(eq(schema.users.id, ids[name]));
    });
    await expect(create([address("kept")])).rejects.toMatchObject({
      data: { reason: "kept_email_listed_as_old" },
    });

    const request = await create();
    await send(request.id);
    expect(lastCode().to).toBe(address("old"));
    const { request: verified } = await verify(request.id, lastCode().code);

    expect(verified.emails).toMatchObject([
      { email: address("old"), status: "verified" },
    ]);
    expect(verified.summary?.oldAccounts).toMatchObject([{ userId: ids.old }]);

    // The proven email is matched to its padded account in other requests too.
    await db.insert(emails).values({
      requestId: (await openRequest(ids.stranger)).id,
      oldUserId: null,
      oldEmail: address("kept"),
      status: "verified",
      verifiedAt: "2026-01-01",
    });
    await accountMerge.cancel({ requestId: request.id });
    await expect(create()).rejects.toMatchObject({
      data: { reason: "listed_in_open_request" },
    });
  });

  it("hides an old account again once the request closes", async () => {
    const { id } = await create();
    await send(id);
    const { request } = await verify(id, lastCode().code);
    expect(request.summary).not.toBeNull();

    const { request: closed } = await accountMerge.cancel({ requestId: id });
    expect(closed).toMatchObject({
      summary: null,
      emails: [{ status: "verified" }],
    });
  });

  it("hides an account whose email changed after it was proven", async () => {
    const { id } = await create();
    await send(id);
    await verify(id, lastCode().code);
    await db
      .update(schema.users)
      .set({ email: address("renamed") })
      .where(eq(schema.users.id, ids.old));

    expect((await accountMerge.get()).request?.summary).toBeNull();
  });
});

describe("Slack", () => {
  const profile = (email: string) =>
    Response.json({ ok: true, user: { profile: { email } } });
  const allowRefresh = (requestId: number) =>
    db
      .update(requests)
      .set({
        slackCheckedAt: sql`timezone('utc', now()) - interval '61 seconds'`,
      })
      .where(eq(requests.id, requestId));

  beforeEach(async () => {
    await db.insert(schema.slackSpaces).values({
      teamId: tag,
      workspaceName: "F3 Test",
      botToken: "xoxb-test",
    });
    await db.insert(schema.slackUsers).values({
      slackId: "U1",
      slackTeamId: tag,
      userName: "old.pax",
      email: address("old"),
      isAdmin: false,
      isOwner: false,
      isBot: false,
    });
  });
  afterEach(async () => {
    await db
      .delete(schema.slackUsers)
      .where(eq(schema.slackUsers.slackTeamId, tag));
    await db
      .delete(schema.slackSpaces)
      .where(eq(schema.slackSpaces.teamId, tag));
  });

  it("checks when the request is made, and shows it once the email is proven", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(profile(address("old")));

    const { id, emails: listed, slackCheckedAt } = await create();
    expect(Date.now() - Date.parse(slackCheckedAt!)).toBeLessThan(60_000);
    expect(listed[0]?.slack).toBeNull();

    await send(id);
    const { request } = await verify(id, lastCode().code);
    expect(request.emails[0]?.slack).toEqual([
      { workspace: "F3 Test", userName: "old.pax", status: "holds_email" },
    ]);
  });

  it("checks again on refresh, at most once a minute", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(profile(address("old")));
    const { id } = await create();
    await send(id);
    await verify(id, lastCode().code);
    const refresh = () => accountMerge.refreshSlack({ requestId: id });

    await expect(refresh()).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
      data: { reason: "slack_checked_recently" },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await allowRefresh(id);
    fetchMock.mockResolvedValue(profile("new@example.test"));
    const results = await Promise.allSettled([refresh(), refresh()]);
    expect(results.map((result) => result.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect((await accountMerge.get()).request?.emails[0]?.slack).toMatchObject([
      { status: "clear" },
    ]);
  });

  it("still checks an old email whose account was deleted", async () => {
    const { id } = await create();
    await db.delete(schema.users).where(eq(schema.users.id, ids.old));
    await allowRefresh(id);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(profile(address("old")));

    await accountMerge.refreshSlack({ requestId: id });

    expect(await emailRow(id)).toMatchObject({
      oldUserId: null,
      slackResult: [{ userName: "old.pax", status: "holds_email" }],
    });
  });

  it("refuses to refresh a closed request", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(profile(address("old")));
    const { id } = await create();
    await allowRefresh(id);
    await accountMerge.cancel({ requestId: id });
    await expect(
      accountMerge.refreshSlack({ requestId: id }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      data: { reason: "request_closed", status: "cancelled" },
    });
  });
});

describe("proving an email", () => {
  it("sends nothing while the server has no secret to protect a code with", async () => {
    const { id } = await create();
    Object.assign(env, { AUTH_SECRET: undefined });

    await expect(send(id)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("emails a code to that address only, saying what it does", async () => {
    const { id } = await create([address("old"), address("second")]);

    const { request } = await send(id);

    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(lastCode()).toEqual({
      to: address("old"),
      code: expect.stringMatching(/^\d{6}$/) as string,
      minutes: 10,
      oldEmail: address("old"),
      keptEmail: address("kept"),
      keptF3Name: "kept",
      declineUrl: expect.stringMatching(
        /\/account-merge\/decline#token=[\w-]{43}$/,
      ) as string,
    });
    const minutes =
      (Date.parse(request.emails[0]!.codeExpiresAt!) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(9.9);
    expect(minutes).toBeLessThan(10.1);
  });

  it("verifies the email with the right code, once", async () => {
    const { id } = await create();
    await send(id);
    const { code } = lastCode();

    const { request } = await verify(id, code);

    expect(request.emails[0]).toMatchObject({
      status: "verified",
      codeExpiresAt: null,
    });
    expect((await emailRow(id)).verifiedAt).not.toBeNull();
    const again = {
      code: "CONFLICT",
      data: { reason: "email_already_verified" },
    };
    await expect(verify(id, code)).rejects.toMatchObject(again);
    await expect(send(id)).rejects.toMatchObject(again);
  });

  it("stops accepting a code when a new one is sent", async () => {
    const { id } = await create();
    await send(id);
    const first = lastCode();
    let second = first;
    // Two random codes can be equal, so send until they differ.
    while (second.code === first.code) {
      await send(id);
      second = lastCode();
    }

    await expect(verify(id, first.code)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      data: { reason: "code_wrong" },
    });
    expect((await verify(id, second.code)).request.emails[0]?.status).toBe(
      "verified",
    );
    // The link in the first email still works.
    expect(tokenOf(second)).toBe(tokenOf(first));
  });

  it("refuses a code after 10 minutes", async () => {
    const { id } = await create();
    await send(id);
    await db
      .update(emails)
      .set({ codeExpiresAt: sql`timezone('utc', now())` })
      .where(eq(emails.requestId, id));

    await expect(verify(id, lastCode().code)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      data: { reason: "code_expired" },
    });
    expect((await emailRow(id)).status).toBe("awaiting_code");
  });

  it("kills a code after five wrong entries", async () => {
    const { id } = await create();
    await send(id);
    const { code } = lastCode();
    for (let i = 0; i < 5; i++)
      await expect(verify(id, wrongCode(code))).rejects.toMatchObject({
        data: { reason: "code_wrong" },
      });

    await expect(verify(id, code)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      data: { reason: "code_expired" },
    });

    // A new code allows five more.
    await send(id);
    await expect(verify(id, wrongCode(lastCode().code))).rejects.toMatchObject({
      data: { reason: "code_wrong" },
    });
    expect((await verify(id, lastCode().code)).request.emails[0]?.status).toBe(
      "verified",
    );
  });

  it("rejects the code of another request, email or session", async () => {
    const { id } = await create([address("old"), address("second")]);
    await send(id);
    const { code } = lastCode();

    // Another old email of the same request, which has a code of its own.
    await send(id, "second");
    if (lastCode().code !== code)
      await expect(verify(id, code, "second")).rejects.toMatchObject({
        data: { reason: "code_wrong" },
      });
    await signIn("stranger");
    await expect(verify(id, code)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await emailRow(id)).status).toBe("awaiting_code");
  });

  it("sends at most five codes a day to an email, across requests", async () => {
    let { id } = await create();
    for (let i = 0; i < 3; i++) await send(id);
    await accountMerge.cancel({ requestId: id });
    ({ id } = await create());
    for (let i = 0; i < 2; i++) await send(id);
    sendMail.mockClear();

    await expect(send(id)).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
      data: { reason: "too_many_codes" },
    });
    expect(sendMail).not.toHaveBeenCalled();

    // A day later the first three no longer count.
    await db
      .update(emails)
      .set({
        codeSentAt: sql`ARRAY(SELECT at - interval '1 day' FROM unnest(${emails.codeSentAt}) at)`,
      })
      .where(eq(emails.oldEmail, address("old")));
    await expect(send(id)).resolves.toBeDefined();
  });

  it("counts codes that couldn't be emailed", async () => {
    const logError = vi.spyOn(logger, "logError").mockReturnValue(undefined);
    const { id } = await create();
    sendMail.mockRejectedValue(new Error(`refused ${address("old")}`));

    for (let i = 0; i < 5; i++)
      await expect(send(id)).rejects.toMatchObject({ code: "BAD_GATEWAY" });
    await expect(send(id)).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });

    const row = await emailRow(id);
    expect(logError.mock.calls[0]).toEqual([
      "api.account_merge.code_send_failed",
      { requestId: id, emailId: row.id },
    ]);
  });

  it("sends and takes no code once the old account is gone", async () => {
    const { id } = await create();
    await send(id);
    const { code } = lastCode();
    sendMail.mockClear();
    await db.delete(schema.users).where(eq(schema.users.id, ids.old));

    const gone = { code: "CONFLICT", data: { reason: "account_gone" } };
    await expect(verify(id, code)).rejects.toMatchObject(gone);
    await expect(send(id)).rejects.toMatchObject(gone);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("lets only the first request prove an email", async () => {
    const first = await create();
    await send(first.id);
    const firstCode = lastCode().code;
    await signIn("stranger");
    const second = await create();
    await send(second.id);
    const secondCode = lastCode().code;

    // Both calls have passed their code check and wait for the email's lock.
    const input = { email: address("old") };
    const calls = await db.transaction(async (tx) => {
      const key = sql`hashtext(${`account-merge:${input.email}`})`;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${key})`);
      const started = Promise.allSettled([
        verifyMergeCode(db, ids.kept, {
          ...input,
          requestId: first.id,
          code: firstCode,
        }),
        verifyMergeCode(db, ids.stranger, {
          ...input,
          requestId: second.id,
          code: secondCode,
        }),
      ]);
      await vi.waitFor(async () => {
        const [waiting] = await db.execute<{ count: number }>(sql`
          SELECT count(*)::int AS count FROM pg_locks
          WHERE locktype = 'advisory' AND NOT granted
            AND objid = (${key}::bigint & 4294967295)::oid`);
        expect(waiting?.count).toBe(2);
      });
      // Wrapped, because a promise returned here would hold the lock forever.
      return { started };
    });
    const results = await calls.started;

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({
      reason: { code: "CONFLICT", data: { reason: "email_in_open_request" } },
    });

    // Its code still works once the other request closes.
    const [won, lost] =
      results[0].status === "fulfilled"
        ? ([
            ["kept", first.id],
            ["stranger", second.id, secondCode],
          ] as const)
        : ([
            ["stranger", second.id],
            ["kept", first.id, firstCode],
          ] as const);
    await signIn(won[0]);
    await accountMerge.cancel({ requestId: won[1] });
    await signIn(lost[0]);
    await expect(verify(lost[1], lost[2])).resolves.toBeDefined();
  });

  it("shares the daily limit between requests that send at the same time", async () => {
    const first = await create();
    await signIn("stranger");
    const second = await create();
    const input = { email: address("old") };

    const sends = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) =>
        i % 2
          ? sendMergeCode(db, ids.kept, { ...input, requestId: first.id })
          : sendMergeCode(db, ids.stranger, { ...input, requestId: second.id }),
      ),
    );
    expect(sends.filter((r) => r.status === "fulfilled")).toHaveLength(5);
  });

  it("holds its limits when calls run at the same time", async () => {
    const { id } = await create();
    const sends = await Promise.allSettled(
      Array.from({ length: 8 }, () => send(id)),
    );
    expect(sends.filter((r) => r.status === "fulfilled")).toHaveLength(5);

    const { codeHash } = await emailRow(id);
    expect(codeHash).not.toBeNull();
    const codes = sent(Templates.accountMergeCode).map(({ code }) => code);
    const wrong = ["111111", "222222", "333333", "444444", "555555", "666666"]
      .concat("777777", "888888", "999999", "121212", "131313")
      .filter((code) => !codes.includes(code))
      .slice(0, 6);
    const guesses = await Promise.allSettled(
      wrong.map((code) => verify(id, code)),
    );
    const reasons = guesses.map(
      (r) =>
        r.status === "rejected" &&
        (r.reason as { data: { reason: string } }).data.reason,
    );
    expect(reasons.sort()).toEqual([
      "code_expired",
      ...Array.from({ length: 5 }, () => "code_wrong"),
    ]);
  });

  it("keeps codes and tokens out of the database, responses and logs", async () => {
    const logged = vi.spyOn(logger, "logInfo").mockReturnValue(undefined);
    const { id } = await create();
    const response = await send(id);
    const { code } = lastCode();
    const token = tokenOf(lastCode());
    const row = await emailRow(id);
    await expect(verify(id, wrongCode(code))).rejects.toBeDefined();
    const verified = await verify(id, code);
    const page = await accountMerge.getDecline({ token });
    await accountMerge.decline({ token });

    const seen = JSON.stringify([
      row,
      response,
      verified,
      page,
      logged.mock.calls,
    ]);
    expect(row.codeHash).toMatch(/^[\da-f]{64}$/);
    expect(row.declineTokenHash).toMatch(/^[\da-f]{64}$/);
    expect(seen).not.toContain(`"${code}"`);
    expect(seen).not.toContain(token);
    const shown = JSON.stringify([response, verified, page, logged.mock.calls]);
    expect(shown).not.toContain(row.codeHash);
    expect(shown).not.toContain(row.declineTokenHash);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(tag);
  });
});

describe("cancelling and expiry", () => {
  it("cancels, kills codes, and tells only the addresses that got one", async () => {
    const { id } = await create([address("old"), address("second")]);
    await send(id);
    const message = lastCode();

    const { request } = await accountMerge.cancel({ requestId: id });

    expect(request.status).toBe("cancelled");
    expect(sent(Templates.accountMergeCancelled)).toEqual([
      {
        to: address("old"),
        oldEmail: address("old"),
        keptEmail: address("kept"),
        keptF3Name: "kept",
      },
    ]);
    const closed = {
      code: "CONFLICT",
      data: { reason: "request_closed", status: "cancelled" },
    };
    await expect(verify(id, message.code)).rejects.toMatchObject(closed);
    await expect(send(id)).rejects.toMatchObject(closed);
    await expect(accountMerge.cancel({ requestId: id })).rejects.toMatchObject(
      closed,
    );
    const token = tokenOf(message);
    expect(await accountMerge.getDecline({ token })).toEqual({
      status: "cancelled",
      keptEmail: null,
      keptF3Name: null,
    });
    await expect(accountMerge.decline({ token })).rejects.toMatchObject(closed);
  });

  it("refuses everything on an expired request, and allows a new one", async () => {
    const { id } = await create();
    await send(id);
    const { code, declineUrl } = lastCode();
    await expire(id);
    const closed = {
      code: "CONFLICT",
      data: { reason: "request_closed", status: "expired" },
    };

    // Each call has to notice the expiry by itself.
    for (const call of [
      () => send(id),
      () => verify(id, code),
      () => accountMerge.cancel({ requestId: id }),
      () => accountMerge.decline({ token: tokenOf({ declineUrl }) }),
    ]) {
      await db
        .update(requests)
        .set({ status: "open" })
        .where(eq(requests.id, id));
      await expect(call()).rejects.toMatchObject(closed);
    }
    expect((await accountMerge.get()).request?.status).toBe("expired");
    expect((await create()).status).toBe("open");
  });

  it("frees an email whose earlier request expired unread", async () => {
    const { id } = await create();
    await send(id);
    await verify(id, lastCode().code);
    await expire(id);
    await signIn("stranger");
    await expect(create([address("old")])).resolves.toMatchObject({
      status: "open",
    });
  });
});

describe("declining", () => {
  const openWithToken = async () => {
    const { id } = await create([address("old"), address("second")]);
    await send(id);
    return { id, token: tokenOf(lastCode()) };
  };

  it("shows who asked, without signing in and without changing anything", async () => {
    const { id, token } = await openWithToken();
    await mockAuthWithSession(null);

    expect(await accountMerge.getDecline({ token })).toEqual({
      status: "open",
      keptEmail: address("kept"),
      keptF3Name: "kept",
    });
    await signIn("kept");
    expect((await accountMerge.get({ requestId: id })).request?.status).toBe(
      "open",
    );
  });

  it("declines the whole request and tells all three recipients", async () => {
    Object.assign(env, {
      EMAIL_IT_DESTINATIONS: "it@example.test, it2@example.test",
    });
    const { id, token } = await openWithToken();
    const { code } = lastCode();
    await mockAuthWithSession(null);

    expect(await accountMerge.decline({ token })).toEqual({
      status: "declined",
    });

    const notices = sent(Templates.accountMergeDeclined);
    expect(notices.map(({ audience, to }) => [audience, to])).toEqual([
      ["requester", address("kept")],
      ["oldEmail", address("old")],
      ["it", ["it@example.test", "it2@example.test"]],
    ]);
    expect(notices[0]).toMatchObject({
      requestId: id,
      oldEmail: address("old"),
      keptEmail: address("kept"),
    });
    await signIn("kept");
    const { request } = await accountMerge.get();
    expect(request).toMatchObject({
      status: "declined",
      summary: null,
      emails: [{ status: "declined" }, { status: "awaiting_code" }],
    });
    await expect(verify(id, code)).rejects.toMatchObject({
      data: { reason: "request_closed" },
    });
    await expect(accountMerge.decline({ token })).rejects.toMatchObject({
      data: { reason: "request_closed", status: "declined" },
    });
  });

  it("tells the site admins when no IT address is set", async () => {
    Object.assign(env, {
      EMAIL_IT_DESTINATIONS: undefined,
      EMAIL_ADMIN_DESTINATIONS: "admins@example.test",
    });
    const { token } = await openWithToken();

    await accountMerge.decline({ token });

    expect(sent(Templates.accountMergeDeclined).at(-1)).toMatchObject({
      audience: "it",
      to: ["admins@example.test"],
    });
  });

  it("stays declined and tells the others when one email fails", async () => {
    const logError = vi.spyOn(logger, "logError").mockReturnValue(undefined);
    const { id, token } = await openWithToken();
    sendMail.mockRejectedValueOnce(new Error("refused"));

    await accountMerge.decline({ token });

    expect(sent(Templates.accountMergeDeclined)).toHaveLength(3);
    expect(logError.mock.calls).toEqual([
      [
        "api.account_merge.notice_failed",
        { requestId: id, notice: "declined", failed: 1, sent: 2 },
      ],
    ]);
  });

  it("blocks the same requester until the decline is cleared", async () => {
    const { id, token } = await openWithToken();
    await accountMerge.decline({ token });

    await expect(create([address("old")])).rejects.toMatchObject({
      code: "FORBIDDEN",
      data: { reason: "declined" },
    });
    // Only the declined email, and only for that requester.
    const other = await create([address("second")]);
    await accountMerge.cancel({ requestId: other.id });
    await signIn("stranger");
    const theirs = await create([address("old")]);
    await accountMerge.cancel({ requestId: theirs.id });

    await db
      .update(emails)
      .set({
        declineClearedAt: sql`timezone('utc', now())`,
        declineClearedReason: "asked",
        declineClearedByUserId: ids.stranger,
      })
      .where(eq(emails.requestId, id));
    await signIn("kept");
    await expect(create([address("old")])).resolves.toMatchObject({
      status: "open",
    });
  });

  it("refuses a token it never sent", async () => {
    const token = "x".repeat(43);
    const missing = { code: "NOT_FOUND" };
    await expect(accountMerge.getDecline({ token })).rejects.toMatchObject(
      missing,
    );
    await expect(accountMerge.decline({ token })).rejects.toMatchObject(
      missing,
    );
  });
});

describe("authorization", () => {
  const everyCall = (requestId: number) => [
    () => accountMerge.get({ requestId }),
    () => accountMerge.cancel({ requestId }),
    () => accountMerge.refreshSlack({ requestId }),
    () => send(requestId),
    () => verify(requestId, "123456"),
  ];

  it("hides a request from everyone else, nation admins included", async () => {
    const { id } = await create();
    const { roles } = await createNationAdminSession();
    const stranger = createUserSession({
      userId: ids.stranger,
      email: address("stranger"),
    });
    for (const session of [stranger, { ...stranger, roles }]) {
      await mockAuthWithSession(session);
      for (const call of everyCall(id))
        await expect(call()).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    expect((await emailRow(id)).codeSentAt).toEqual([]);
  });

  it("refuses callers who aren't signed in as a person", async () => {
    const { id } = await create();
    const refused = { code: "UNAUTHORIZED" };
    const key = createUserSession({
      userId: API_KEY_SESSION_USER_ID,
      email: address("key"),
    });
    for (const session of [
      null,
      { ...key, apiKey: { id: 1, name: "key" } } as unknown as typeof key,
    ]) {
      await mockAuthWithSession(session);
      await expect(create()).rejects.toMatchObject(refused);
      for (const call of everyCall(id))
        await expect(call()).rejects.toMatchObject(refused);
    }
  });
});
