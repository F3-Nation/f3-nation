import { vi } from "vitest";

const mockLimit = vi.hoisted(() => vi.fn());

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: mockLimit };
  }),
}));

import { randomUUID } from "node:crypto";
import { asc, eq, schema, sql } from "@acme/db";
import type { UserRole } from "@acme/shared/app/enums";
import { createRouterClient } from "@orpc/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { router } from "../index";
import {
  cleanup,
  createTestClient,
  db,
  getOrCreateF3NationOrg,
  getOrCreateRoles,
  mockAuthWithSession,
  uniqueId,
} from "../__tests__/test-utils";

const createdKeyIds: number[] = [];
const createdUserIds: number[] = [];
const createdOrgIds: number[] = [];
const createdTeamIds: string[] = [];

let nationId: number;

const roleId = async (name: UserRole): Promise<number> => {
  const [existing] = await db
    .select({ id: schema.roles.id })
    .from(schema.roles)
    .where(eq(schema.roles.name, name));
  if (existing) return existing.id;
  const [created] = await db
    .insert(schema.roles)
    .values({ name })
    .returning({ id: schema.roles.id });
  return created!.id;
};

const createOrg = async (
  values: Partial<typeof schema.orgs.$inferInsert> = {},
): Promise<number> => {
  const [org] = await db
    .insert(schema.orgs)
    .values({
      name: `First admin ${uniqueId()}`,
      orgType: "region",
      parentId: nationId,
      isActive: true,
      ...values,
    })
    .returning({ id: schema.orgs.id });
  createdOrgIds.push(org!.id);
  return org!.id;
};

const createUser = async (
  status: "active" | "inactive" = "active",
): Promise<number> => {
  const [user] = await db
    .insert(schema.users)
    .values({ email: `first-admin-${uniqueId()}@example.com`, status })
    .returning({ id: schema.users.id });
  createdUserIds.push(user!.id);
  return user!.id;
};

const grant = async (userId: number, role: UserRole, orgId: number) => {
  await db
    .insert(schema.rolesXUsersXOrg)
    .values({ userId, roleId: await roleId(role), orgId });
};

/** A Slack workspace, connected to the org when one is given. */
const createWorkspace = async (orgId?: number): Promise<string> => {
  const teamId = `T${randomUUID().replaceAll("-", "").toUpperCase()}`;
  const [space] = await db
    .insert(schema.slackSpaces)
    .values({ teamId })
    .returning({ id: schema.slackSpaces.id });
  createdTeamIds.push(teamId);
  if (orgId !== undefined) {
    await db
      .insert(schema.orgsXSlackSpaces)
      .values({ orgId, slackSpaceId: space!.id });
  }
  return teamId;
};

/** An F3 user with a linked Slack account in the workspace. */
const createMember = async (
  slackTeamId: string,
  status?: "active" | "inactive",
): Promise<number> => {
  const userId = await createUser(status);
  await db.insert(schema.slackUsers).values({
    slackId: `U${uniqueId()}`,
    slackTeamId,
    userId,
    userName: "Synthetic member",
    email: `first-admin-slack-${uniqueId()}@example.com`,
    isAdmin: false,
    isOwner: false,
    isBot: false,
  });
  return userId;
};

const createKey = async (grants: { role: UserRole; orgId: number }[]) => {
  const key = `first-admin-test-${randomUUID()}`;
  const [row] = await db
    .insert(schema.apiKeys)
    .values({ name: "first admin key", ownerId: await createUser(), key })
    .returning({ id: schema.apiKeys.id });
  createdKeyIds.push(row!.id);
  for (const { role, orgId } of grants) {
    await db
      .insert(schema.rolesXApiKeysXOrg)
      .values({ apiKeyId: row!.id, roleId: await roleId(role), orgId });
  }
  return key;
};

const clientWith = (key: string, actingUserId?: number) =>
  createRouterClient(router, {
    context: {
      reqHeaders: new Headers({
        authorization: `Bearer ${key}`,
        client: "f3-nation-slack-bot",
        ...(actingUserId !== undefined && {
          "acting-user-id": String(actingUserId),
        }),
      }),
    },
  });

/** The bot's call for one member, with a key that may act for users nationwide. */
const actingAs = async (userId: number) =>
  clientWith(
    await createKey([{ role: "act_for_users", orgId: nationId }]),
    userId,
  );

/** Every role held on the org, as `role:userId`. */
const storedRoles = async (orgId: number) => {
  const rows = await db
    .select({
      userId: schema.rolesXUsersXOrg.userId,
      role: schema.roles.name,
    })
    .from(schema.rolesXUsersXOrg)
    .innerJoin(schema.roles, eq(schema.roles.id, schema.rolesXUsersXOrg.roleId))
    .where(eq(schema.rolesXUsersXOrg.orgId, orgId))
    .orderBy(asc(schema.rolesXUsersXOrg.userId), asc(schema.roles.name));
  return rows.map(({ role, userId }) => `${role}:${userId}`);
};

/** Role changes history attributes to the person. */
const roleChangesBy = async (userId: number) => [
  ...(await db.execute<{ op: string }>(sql`
    SELECT op FROM public_history.roles_x_users_x_org
    WHERE changed_by = ${userId}`)),
];

beforeAll(async () => {
  await getOrCreateRoles();
  nationId = (await getOrCreateF3NationOrg()).id;
});

beforeEach(async () => {
  vi.clearAllMocks();
  await mockAuthWithSession(null);
  mockLimit.mockResolvedValue({
    success: true,
    limit: 10,
    remaining: 9,
    reset: Date.now() + 60000,
  });
});

afterAll(async () => {
  for (const id of createdKeyIds) await cleanup.apiKey(id);
  for (const teamId of createdTeamIds) {
    await db
      .delete(schema.slackUsers)
      .where(eq(schema.slackUsers.slackTeamId, teamId));
    const [space] = await db
      .select({ id: schema.slackSpaces.id })
      .from(schema.slackSpaces)
      .where(eq(schema.slackSpaces.teamId, teamId));
    await db
      .delete(schema.orgsXSlackSpaces)
      .where(eq(schema.orgsXSlackSpaces.slackSpaceId, space!.id));
    await db
      .delete(schema.slackSpaces)
      .where(eq(schema.slackSpaces.id, space!.id));
  }
  for (const id of createdUserIds) await cleanup.user(id);
  for (const id of createdOrgIds.reverse()) await cleanup.org(id);
}, 30000);

describe("org.claimFirstAdmin", () => {
  it("makes a member of the connected workspace the region's admin and names them in history", async () => {
    const regionId = await createOrg();
    const member = await createMember(await createWorkspace(regionId));

    const result = await (
      await actingAs(member)
    ).org.claimFirstAdmin({ id: regionId });

    expect(result).toEqual({ adminUserIds: [member] });
    expect(await storedRoles(regionId)).toEqual([`admin:${member}`]);
    expect(await roleChangesBy(member)).toEqual([{ op: "I" }]);
  });

  describe("who may claim it", () => {
    const expectRefused = async (
      client: Awaited<ReturnType<typeof actingAs>>,
      id: number,
      code: string,
    ) => {
      const before = await storedRoles(id);
      await expect(client.org.claimFirstAdmin({ id })).rejects.toMatchObject({
        code,
      });
      expect(await storedRoles(id)).toEqual(before);
    };

    it("refuses someone in the workspace when the region already has an admin", async () => {
      const regionId = await createOrg();
      const member = await createMember(await createWorkspace(regionId));
      await grant(await createUser(), "admin", regionId);
      await expectRefused(await actingAs(member), regionId, "CONFLICT");
    });

    it("accepts a region whose only admins are above it or hold another role", async () => {
      const areaId = await createOrg({ orgType: "area" });
      const regionId = await createOrg({ parentId: areaId });
      const member = await createMember(await createWorkspace(regionId));
      const editor = await createUser();
      await grant(await createUser(), "admin", areaId);
      await grant(editor, "editor", regionId);

      await (await actingAs(member)).org.claimFirstAdmin({ id: regionId });

      expect(await storedRoles(regionId)).toEqual([
        `admin:${member}`,
        `editor:${editor}`,
      ]);
    });

    it("changes nothing for someone who already is an admin", async () => {
      const regionId = await createOrg();
      const member = await createMember(await createWorkspace(regionId));
      const other = await createUser();
      await grant(member, "admin", regionId);
      await grant(other, "admin", regionId);

      expect(
        await (await actingAs(member)).org.claimFirstAdmin({ id: regionId }),
      ).toEqual({ adminUserIds: [member, other] });
      expect(await roleChangesBy(member)).toEqual([]);
    });

    it("refuses someone with no Slack account", async () => {
      const regionId = await createOrg();
      await createMember(await createWorkspace(regionId));
      await expectRefused(
        await actingAs(await createUser()),
        regionId,
        "UNAUTHORIZED",
      );
    });

    it("refuses someone whose workspace is connected to another region", async () => {
      const regionId = await createOrg();
      await createMember(await createWorkspace(regionId));
      const outsider = await createMember(
        await createWorkspace(await createOrg()),
      );
      await expectRefused(await actingAs(outsider), regionId, "UNAUTHORIZED");
    });

    it("refuses someone whose workspace isn't connected", async () => {
      const regionId = await createOrg();
      const member = await createMember(await createWorkspace());
      await expectRefused(await actingAs(member), regionId, "UNAUTHORIZED");
    });

    it("refuses an inactive account", async () => {
      const regionId = await createOrg();
      const member = await createMember(
        await createWorkspace(regionId),
        "inactive",
      );
      await expectRefused(
        await actingAs(member),
        regionId,
        "ACTING_USER_INVALID",
      );
    });

    it("refuses a member who signs in themself instead of acting through the bot", async () => {
      const regionId = await createOrg();
      const member = await createMember(await createWorkspace(regionId));
      await mockAuthWithSession({
        id: member,
        email: "signed-in@example.com",
        roles: [],
        user: { id: String(member), email: "signed-in@example.com", roles: [] },
        expires: new Date(Date.now() + 60000).toISOString(),
      });
      await expectRefused(createTestClient(), regionId, "UNAUTHORIZED");
    });

    it("refuses an admin key that names no acting user", async () => {
      const regionId = await createOrg();
      await createWorkspace(regionId);
      const key = await createKey([
        { role: "admin", orgId: nationId },
        { role: "act_for_users", orgId: nationId },
      ]);
      await expectRefused(clientWith(key), regionId, "UNAUTHORIZED");
    });

    it("refuses a region outside the key's delegation scope", async () => {
      const regionId = await createOrg();
      const member = await createMember(await createWorkspace(regionId));
      const key = await createKey([
        { role: "act_for_users", orgId: await createOrg() },
      ]);
      await expectRefused(clientWith(key, member), regionId, "UNAUTHORIZED");
    });

    it("refuses an org that isn't a region", async () => {
      const aoId = await createOrg({
        orgType: "ao",
        parentId: await createOrg(),
      });
      const member = await createMember(await createWorkspace(aoId));
      await expectRefused(await actingAs(member), aoId, "BAD_REQUEST");
    });

    it("reports a region that doesn't exist", async () => {
      const member = await createMember(await createWorkspace());
      await expectRefused(await actingAs(member), 2_147_483_647, "NOT_FOUND");
    });
  });

  const waitingForLock = async () => {
    const [row] = await db.execute<{ waiting: number }>(sql`
      SELECT count(*)::integer AS waiting FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`);
    return row!.waiting;
  };

  it("lets only one of two people claim it at the same time", async () => {
    const regionId = await createOrg();
    const teamId = await createWorkspace(regionId);
    const clients = [
      await actingAs(await createMember(teamId)),
      await actingAs(await createMember(teamId)),
    ];

    let outcome!: Promise<PromiseSettledResult<unknown>[]>;
    await db.transaction(async (tx) => {
      await tx
        .select({ id: schema.orgs.id })
        .from(schema.orgs)
        .where(eq(schema.orgs.id, regionId))
        .for("no key update");
      outcome = Promise.allSettled(
        clients.map((client) => client.org.claimFirstAdmin({ id: regionId })),
      );
      await vi.waitFor(async () => expect(await waitingForLock()).toBe(2), {
        timeout: 1500,
        interval: 20,
      });
    });

    const results = await outcome;
    expect(results.map(({ status }) => status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(results.find(({ status }) => status === "rejected")).toMatchObject({
      reason: { code: "CONFLICT" },
    });
    expect(await storedRoles(regionId)).toHaveLength(1);
  });

  it("asks to try again when another change holds the region for too long", async () => {
    const regionId = await createOrg();
    const member = await createMember(await createWorkspace(regionId));
    const client = await actingAs(member);

    await db.transaction(async (tx) => {
      await tx
        .select({ id: schema.orgs.id })
        .from(schema.orgs)
        .where(eq(schema.orgs.id, regionId))
        .for("no key update");
      await expect(
        client.org.claimFirstAdmin({ id: regionId }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    });
    expect(await storedRoles(regionId)).toEqual([]);
  });
});
