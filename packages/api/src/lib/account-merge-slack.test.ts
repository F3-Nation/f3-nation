import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { eq, schema, sql } from "@acme/db";
import { db } from "@acme/db/client";

import * as logger from "../logger";
import { checkSlack, isSlackClear } from "./account-merge-slack";

// AC-14 of docs/specs/account-merge.md, with Slack's answers mocked.
const tag = `slack-check-${randomUUID()}`;
const email = `${tag}@example.test`;
let userId: number;

const fetchMock = vi.fn<typeof fetch>();
const answer = (body: unknown, status = 200) => Response.json(body, { status });
const member = (user: object) => answer({ ok: true, user });
const tokens = () =>
  fetchMock.mock.calls.map(([, init]) =>
    new Headers(init?.headers).get("Authorization"),
  );

const setToken = (botToken: string | null) =>
  db
    .update(schema.slackSpaces)
    .set({ botToken })
    .where(eq(schema.slackSpaces.teamId, tag));
const addProfile = (values: Partial<typeof schema.slackUsers.$inferInsert>) =>
  db.insert(schema.slackUsers).values({
    slackId: "U1",
    slackTeamId: tag,
    userName: "pax",
    email: "other@example.test",
    isAdmin: false,
    isOwner: false,
    isBot: false,
    ...values,
  });
const check = async () =>
  (await checkSlack(db, [{ userId, email }])).results[0];

beforeEach(async () => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(logger, "logWarn").mockReturnValue(undefined);
  const [user] = await db
    .insert(schema.users)
    .values({ email })
    .returning({ id: schema.users.id });
  userId = user!.id;
  await db
    .insert(schema.slackSpaces)
    .values({ teamId: tag, workspaceName: "F3 Test", botToken: "xoxb-1" });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await db
    .delete(schema.slackUsers)
    .where(sql`${schema.slackUsers.slackTeamId} LIKE ${`${tag}%`}`);
  await db.delete(schema.slackSpaces).where(eq(schema.slackSpaces.teamId, tag));
  await db.delete(schema.users).where(eq(schema.users.id, userId));
});

describe("checkSlack", () => {
  it("matches a profile to an account stored with a padded email", async () => {
    await addProfile({ email: email.toUpperCase() });
    fetchMock.mockImplementation(() =>
      Promise.resolve(member({ profile: { email } })),
    );
    const { results } = await checkSlack(db, [
      { userId, email: `  ${email} ` },
    ]);
    expect(results).toEqual([
      [{ workspace: "F3 Test", userName: "pax", status: "holds_email" }],
    ]);
  });

  it.each([
    [
      "the old email",
      { profile: { email: email.toUpperCase() } },
      "holds_email",
    ],
    ["another email", { profile: { email: "new@example.test" } }, "clear"],
    [
      "been deactivated with the old email",
      { deleted: true, profile: { email } },
      "clear",
    ],
    ["an email we may not read", { profile: {} }, "could_not_check"],
    ["no profile we may read", {}, "could_not_check"],
  ])("handles a profile that has %s", async (_name, user, status) => {
    await addProfile({ userId });
    fetchMock.mockResolvedValue(member(user));
    expect(await check()).toEqual([
      { workspace: "F3 Test", userName: "pax", status },
    ]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://slack.com/api/users.info?user=U1",
    );
    expect(tokens()).toEqual(["Bearer xoxb-1"]);
  });

  it.each([
    ["user_not_found", "clear"],
    ["account_inactive", "could_not_check"],
    ["token_revoked", "could_not_check"],
    ["ratelimited", "check_failed"],
    ["internal_error", "check_failed"],
  ])("reads Slack's error %s as %s", async (error, status) => {
    await addProfile({ userId });
    fetchMock.mockImplementation(() =>
      Promise.resolve(answer({ ok: false, error })),
    );
    expect(await check()).toMatchObject([{ status }]);
  });

  it("fails the check when Slack can't be reached or answers nonsense", async () => {
    await addProfile({ userId });
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect(await check()).toMatchObject([{ status: "check_failed" }]);
    fetchMock.mockResolvedValueOnce(new Response("<html>", { status: 502 }));
    expect(await check()).toMatchObject([{ status: "check_failed" }]);
    // Neither a member nor an error: nothing to clear the profile by.
    fetchMock.mockResolvedValueOnce(answer({ ok: true }));
    expect(await check()).toMatchObject([{ status: "check_failed" }]);
    expect(logger.logWarn).toHaveBeenLastCalledWith(
      "api.account_merge.slack_check_failed",
      { slackTeamId: tag, reason: "unknown_error" },
    );
  });

  it.each([null, " "])("doesn't ask with the token %j", async (token) => {
    await setToken(token);
    await addProfile({ userId });
    expect(await check()).toMatchObject([{ status: "could_not_check" }]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks again when the token was replaced meanwhile", async () => {
    await addProfile({ userId });
    fetchMock.mockImplementationOnce(async () => {
      await setToken("xoxb-2");
      return answer({ ok: false, error: "token_revoked" });
    });
    fetchMock.mockResolvedValueOnce(member({ profile: { email } }));
    expect(await check()).toMatchObject([{ status: "holds_email" }]);
    expect(tokens()).toEqual(["Bearer xoxb-1", "Bearer xoxb-2"]);
  });

  it("blocks when one old account's profile has another old account's email", async () => {
    await addProfile({ userId });
    fetchMock.mockResolvedValue(
      member({ profile: { email: "SECOND@example.test" } }),
    );
    const { results } = await checkSlack(db, [
      { userId, email },
      { userId: -1, email: "second@example.test" },
    ]);
    expect(results).toMatchObject([[{ status: "holds_email" }], []]);
  });

  it("finds linked profiles, and unlinked ones stored with the old email", async () => {
    await addProfile({ userId });
    await addProfile({ slackId: "U2", email: ` ${email.toUpperCase()}` });
    await addProfile({ slackId: "U3" });
    // A workspace we have no record of.
    await addProfile({ slackId: "U4", slackTeamId: `${tag}-gone`, email });
    fetchMock.mockImplementation(() =>
      Promise.resolve(member({ profile: { email } })),
    );
    const result = await check();
    expect(result?.map(({ workspace, status }) => [workspace, status])).toEqual(
      [
        ["F3 Test", "holds_email"],
        ["F3 Test", "holds_email"],
        [null, "could_not_check"],
      ],
    );
  });
});

describe("isSlackClear", () => {
  it.each([
    ["clear", true],
    ["could_not_check", true],
    ["holds_email", false],
    ["check_failed", false],
  ] as const)("treats %s as %s", (status, clear) => {
    const ok = { workspace: null, userName: "a", status: "clear" as const };
    expect(isSlackClear([ok, { ...ok, status }])).toBe(clear);
  });
});
