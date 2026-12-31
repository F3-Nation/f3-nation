/**
 * Who may send Slack messages through the API: the messages.send permission
 * on the target org, from a role there or on an ancestor.
 */

import { vi } from "vitest";

const mockLimit = vi.hoisted(() => vi.fn());

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: mockLimit };
  }),
}));

import type { Session } from "@acme/auth";
import type { UserRole } from "@acme/shared/app/enums";
import { eq, inArray, schema } from "@acme/db";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import type { MockInstance } from "vitest";

import {
  createMixedOrgTree,
  createTestClient,
  db,
  getOrCreateRoles,
  mockAuthWithSession,
  uniqueId,
} from "../__tests__/test-utils";

const sessionWithRole = (
  orgId: number,
  roleName: UserRole,
  apiKey = false,
): Session => {
  const roles = [{ orgId, orgName: `org ${orgId}`, roleName }];
  return {
    ...(apiKey ? { apiKey: { id: 1 } } : {}),
    id: 5151,
    email: "slack-sender@example.com",
    user: {
      id: "5151",
      email: "slack-sender@example.com",
      name: "Slack Sender",
      roles,
    },
    roles,
    expires: new Date(Date.now() + 60_000).toISOString(),
  } as Session;
};

describe("Slack message authorization", () => {
  const createdOrgIds: number[] = [];
  let orgs: Awaited<ReturnType<typeof createMixedOrgTree>>;
  let regionId: number;
  let slackSpaceId: number;
  let fetchSpy: MockInstance<typeof fetch>;

  beforeAll(async () => {
    await getOrCreateRoles();
    orgs = await createMixedOrgTree(createdOrgIds);
    regionId = orgs.directBranch.region.id;

    const [space] = await db
      .insert(schema.slackSpaces)
      .values({ teamId: `T-PERM-${uniqueId()}`, botToken: "xoxb-test-token" })
      .returning({ id: schema.slackSpaces.id });
    if (!space) throw new Error("Failed to create Slack space");
    slackSpaceId = space.id;
    await db
      .insert(schema.orgsXSlackSpaces)
      .values({ orgId: regionId, slackSpaceId });
  });

  afterAll(async () => {
    await db
      .delete(schema.orgsXSlackSpaces)
      .where(eq(schema.orgsXSlackSpaces.slackSpaceId, slackSpaceId));
    await db
      .delete(schema.slackSpaces)
      .where(eq(schema.slackSpaces.id, slackSpaceId));
    await db
      .update(schema.orgs)
      .set({ parentId: null })
      .where(inArray(schema.orgs.id, createdOrgIds));
    await db.delete(schema.orgs).where(inArray(schema.orgs.id, createdOrgIds));
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockLimit.mockResolvedValue({
      success: true,
      limit: 10,
      remaining: 9,
      reset: Date.now() + 60000,
    });
    fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ ok: true, channel: "C1", ts: "1.2" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  const post = () =>
    createTestClient().slack.postMessage({
      regionOrgId: regionId,
      slackChannelId: "C1",
      text: "PRTEST hello",
    });

  const update = () =>
    createTestClient().slack.updateMessage({
      regionOrgId: regionId,
      slackChannelId: "C1",
      ts: "1700000000.000100",
      text: "PRTEST edited",
    });

  it("lets an admin of the region post and update messages", async () => {
    await mockAuthWithSession(sessionWithRole(regionId, "admin"));

    await expect(post()).resolves.toEqual({
      ok: true,
      action: "posted",
      channel: "C1",
      ts: "1.2",
    });
    await expect(update()).resolves.toEqual({
      ok: true,
      action: "updated",
      channel: "C1",
      ts: "1.2",
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("lets an admin of an ancestor org post and update messages", async () => {
    await mockAuthWithSession(sessionWithRole(orgs.sector.id, "admin"));
    await expect(post()).resolves.toMatchObject({ action: "posted" });
    await expect(update()).resolves.toMatchObject({ action: "updated" });
  });

  it("lets an API key with admin on the region post", async () => {
    await mockAuthWithSession(sessionWithRole(regionId, "admin", true));
    await expect(post()).resolves.toMatchObject({ action: "posted" });
  });

  it("rejects an API key with admin on another org", async () => {
    await mockAuthWithSession(
      sessionWithRole(orgs.unrelatedSector.id, "admin", true),
    );

    await expect(post()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(update()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects an admin of an org below the region", async () => {
    await mockAuthWithSession(
      sessionWithRole(orgs.directBranch.ao.id, "admin"),
    );

    await expect(post()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(update()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each(["editor", "user"] as const)(
    "rejects an %s of the region",
    async (roleName) => {
      await mockAuthWithSession(sessionWithRole(regionId, roleName));

      await expect(post()).rejects.toMatchObject({
        code: "UNAUTHORIZED",
        message: "This action needs this permission: Send messages",
      });
      await expect(update()).rejects.toMatchObject({
        code: "UNAUTHORIZED",
        message: "This action needs this permission: Send messages",
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it("rejects an admin of another org", async () => {
    await mockAuthWithSession(
      sessionWithRole(orgs.unrelatedSector.id, "admin"),
    );

    await expect(post()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
      message: "This action needs this permission on the org: Send messages",
    });
    await expect(update()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
      message: "This action needs this permission on the org: Send messages",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  describe("message content", () => {
    /** One string inside `levels` arrays. */
    const nested = (levels: number) =>
      JSON.parse(
        `${"[".repeat(levels)}"leaf"${"]".repeat(levels)}`,
      ) as string[];
    const postWith = (
      content: Partial<
        Parameters<
          ReturnType<typeof createTestClient>["slack"]["postMessage"]
        >[0]
      >,
    ) =>
      createTestClient().slack.postMessage({
        regionOrgId: regionId,
        slackChannelId: "C1",
        text: "PRTEST hello",
        ...content,
      });

    beforeEach(async () => {
      await mockAuthWithSession(sessionWithRole(regionId, "admin"));
    });

    it("sends blocks and metadata at the nesting limit unchanged", async () => {
      const blocks = [{ type: "section", value: nested(32) }];
      const metadata = {
        event_type: "preblast",
        event_payload: {
          eventId: 7,
          tags: ["a", null, true],
          deep: nested(32),
        },
      };

      await postWith({ blocks, metadata });

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const body = fetchSpy.mock.calls[0]?.[1]?.body;
      expect(JSON.parse(body as string)).toMatchObject({ blocks, metadata });
    });

    it.each([
      [
        "blocks nested past the limit",
        { blocks: [{ type: "section", value: nested(33) }] },
      ],
      [
        "metadata nested past the limit",
        {
          metadata: {
            event_type: "preblast",
            event_payload: { deep: nested(33) },
          },
        },
      ],
      [
        "a blank metadata event type",
        { metadata: { event_type: "  ", event_payload: {} } },
      ],
      ["blank text", { text: "  " }],
      ["a blank username", { username: "  " }],
    ])("rejects %s without calling Slack", async (_name, content) => {
      await expect(postWith(content)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe("after Slack revokes the token mid-request", () => {
    const setBotToken = (botToken: string) =>
      db
        .update(schema.slackSpaces)
        .set({ botToken })
        .where(eq(schema.slackSpaces.id, slackSpaceId));

    afterEach(async () => {
      await setBotToken("xoxb-test-token");
    });

    it.each([
      ["postMessage", post],
      ["updateMessage", update],
    ] as const)(
      "%s retries once with the token stored after a refresh",
      async (_name, send) => {
        await mockAuthWithSession(sessionWithRole(regionId, "admin"));
        // The first call sees a token another process just refreshed and revoked.
        fetchSpy.mockImplementationOnce(async () => {
          await setBotToken("xoxb-refreshed-token");
          return new Response(
            JSON.stringify({ ok: false, error: "token_revoked" }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        });

        await expect(send()).resolves.toMatchObject({ ok: true });

        expect(fetchSpy).toHaveBeenCalledTimes(2);
        const retryHeaders = new Headers(fetchSpy.mock.calls[1]?.[1]?.headers);
        expect(retryHeaders.get("Authorization")).toBe(
          "Bearer xoxb-refreshed-token",
        );
      },
    );
  });
});
