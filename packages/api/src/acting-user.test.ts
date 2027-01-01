import { vi } from "vitest";

const mockLimit = vi.hoisted(() => vi.fn());

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: mockLimit };
  }),
}));

import { randomUUID } from "node:crypto";
import { and, eq, schema, sql } from "@acme/db";
import { userPreferences } from "@acme/db/schema/schema";
import { F3_NATION_ORG_ID } from "@acme/shared/app/constants";
import type { UserRole } from "@acme/shared/app/enums";
import { Permission } from "@acme/shared/app/permissions";
import { createRouterClient } from "@orpc/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import type { Session } from "@acme/auth";

import { delegationCoversRoot, isOrgInDelegationScope } from "./acting-user";
import {
  checkHasPermissionsOnOrg,
  checkHasRoleOnAnyOrg,
  checkHasRoleOnOrg,
} from "./check-has-role-on-org";
import { router } from "./index";
import {
  nationAdminProcedure,
  permissionProcedure,
  personalUserProcedure,
  protectedProcedure,
  userSessionAdminProcedure,
} from "./shared";
import {
  cleanup,
  createAdminSession,
  db,
  getOrCreateF3NationOrg,
  getOrCreateRoles,
  mockAuthWithSession,
  uniqueId,
} from "./__tests__/test-utils";

const createdKeyIds: number[] = [];
const createdUserIds: number[] = [];
const createdOrgIds: number[] = [];
const createdEventInstanceIds: number[] = [];

let nationId: number;
let regionId: number;
let aoId: number;
let otherRegionAoId: number;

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
  orgType: "region" | "ao",
  parentId: number,
): Promise<number> => {
  const [org] = await db
    .insert(schema.orgs)
    .values({
      name: `Acting user ${orgType} ${uniqueId()}`,
      orgType,
      parentId,
      isActive: true,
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
    .values({ email: `acting-${uniqueId()}@example.com`, status })
    .returning({ id: schema.users.id });
  createdUserIds.push(user!.id);
  return user!.id;
};

const grantUser = async (userId: number, role: UserRole, orgId: number) => {
  await db
    .insert(schema.rolesXUsersXOrg)
    .values({ userId, roleId: await roleId(role), orgId });
};

/** Inserts an API key with the given grants and returns its bearer value. */
const createKey = async (
  grants: { role: UserRole; orgId: number }[],
): Promise<{ key: string; id: number }> => {
  const ownerId = await createUser();
  const key = `acting-user-test-${randomUUID()}`;
  const [row] = await db
    .insert(schema.apiKeys)
    .values({ name: "acting user test key", ownerId, key })
    .returning({ id: schema.apiKeys.id });
  createdKeyIds.push(row!.id);
  for (const { role, orgId } of grants) {
    await db.insert(schema.rolesXApiKeysXOrg).values({
      apiKeyId: row!.id,
      roleId: await roleId(role),
      orgId,
    });
  }
  return { key, id: row!.id };
};

const createEventInstance = async (orgId: number): Promise<number> => {
  const [row] = await db
    .insert(schema.eventInstances)
    .values({
      name: `Acting user event ${uniqueId()}`,
      orgId,
      startDate: new Date().toISOString().split("T")[0]!,
      isActive: true,
      highlight: false,
    })
    .returning({ id: schema.eventInstances.id });
  createdEventInstanceIds.push(row!.id);
  return row!.id;
};

const clientWith = (headers: Record<string, string>) =>
  createRouterClient(router, {
    context: { reqHeaders: new Headers(headers) },
  });

const delegatedHeaders = (key: string, actingUserId: number | string) => ({
  authorization: `Bearer ${key}`,
  client: "f3-nation-slack-bot",
  "acting-user-id": String(actingUserId),
});

const plannedAttendance = (eventInstanceId: number, userId: number) =>
  db
    .select({ id: schema.attendance.id })
    .from(schema.attendance)
    .where(
      and(
        eq(schema.attendance.eventInstanceId, eventInstanceId),
        eq(schema.attendance.userId, userId),
        eq(schema.attendance.isPlanned, true),
      ),
    );

beforeAll(async () => {
  await getOrCreateRoles();
  nationId = (await getOrCreateF3NationOrg()).id;
  regionId = await createOrg("region", nationId);
  aoId = await createOrg("ao", regionId);
  otherRegionAoId = await createOrg("ao", await createOrg("region", nationId));
});

beforeEach(async () => {
  // API-key requests carry no cookie session.
  await mockAuthWithSession(null);
  mockLimit.mockResolvedValue({
    success: true,
    limit: 10,
    remaining: 9,
    reset: Date.now() + 60000,
  });
});

afterAll(async () => {
  for (const eventInstanceId of createdEventInstanceIds) {
    const rows = await db
      .select({ id: schema.attendance.id })
      .from(schema.attendance)
      .where(eq(schema.attendance.eventInstanceId, eventInstanceId));
    for (const { id } of rows) {
      await db.delete(schema.attendance).where(eq(schema.attendance.id, id));
    }
    await db
      .delete(schema.eventInstances)
      .where(eq(schema.eventInstances.id, eventInstanceId));
  }
  for (const id of createdKeyIds) await cleanup.apiKey(id);
  for (const id of createdUserIds) await cleanup.user(id);
  for (const id of createdOrgIds.reverse()) await cleanup.org(id);
}, 30000);

describe("a delegated call to attendance.createPlanned", () => {
  it("lets a member HC an event as themself and records them as the actor", async () => {
    const { key } = await createKey([
      { role: "admin", orgId: nationId },
      { role: "act_for_users", orgId: nationId },
    ]);
    const member = await createUser();
    const eventInstanceId = await createEventInstance(aoId);

    await clientWith(delegatedHeaders(key, member)).attendance.createPlanned({
      eventInstanceId,
      userId: member,
      attendanceType: "pax",
    });

    const [attendance] = await plannedAttendance(eventInstanceId, member);
    expect(attendance).toBeDefined();
    const history = await db.execute<{
      changed_by: number | null;
      changed_via: string | null;
    }>(sql`
      SELECT changed_by, changed_via FROM public_history.attendance
      WHERE row_id = ${String(attendance!.id)} AND op = 'I'`);
    expect([...history]).toEqual([{ changed_by: member, changed_via: null }]);
  });
});

describe("the bot's own key signing members up in any region", () => {
  const botCall = async (keyOrgId: number) => {
    const { key } = await createKey([{ role: "editor", orgId: keyOrgId }]);
    return clientWith({
      authorization: `Bearer ${key}`,
      client: "f3-nation-slack-bot",
    }).attendance;
  };
  const plannedTypes = (eventInstanceId: number) =>
    db
      .select({
        userId: schema.attendance.userId,
        attendanceType: schema.attendance.attendanceType,
      })
      .from(schema.attendance)
      .where(eq(schema.attendance.eventInstanceId, eventInstanceId));

  it("lets a nation-wide key take Q and Un-HC for a member", async () => {
    const attendance = await botCall(nationId);
    const leader = await createUser();
    const pax = await createUser();
    const eventInstanceId = await createEventInstance(otherRegionAoId);
    await db.insert(schema.attendance).values({
      eventInstanceId,
      userId: pax,
      isPlanned: true,
      attendanceType: "pax",
    });

    await attendance.takeQ({ eventInstanceId, userId: leader });
    const removed = await attendance.removePlanned({
      eventInstanceId,
      userId: pax,
      expectedType: "pax",
    });

    expect(removed.deletedCount).toBe(1);
    expect(await plannedTypes(eventInstanceId)).toEqual([
      { userId: leader, attendanceType: "q" },
    ]);
  });

  it("refuses a key that edits only another region", async () => {
    const attendance = await botCall(regionId);
    const leader = await createUser();
    const pax = await createUser();
    const eventInstanceId = await createEventInstance(otherRegionAoId);
    await db.insert(schema.attendance).values({
      eventInstanceId,
      userId: pax,
      isPlanned: true,
      attendanceType: "pax",
    });

    await expect(
      attendance.takeQ({ eventInstanceId, userId: leader }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(
      attendance.removePlanned({
        eventInstanceId,
        userId: pax,
        expectedType: "pax",
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });

    expect(await plannedTypes(eventInstanceId)).toEqual([
      { userId: pax, attendanceType: "pax" },
    ]);
  });
});

describe("a delegated call to me.updateProfile", () => {
  it("saves the member's own profile, merges meta and records them as the actor", async () => {
    const { key } = await createKey([
      { role: "act_for_users", orgId: nationId },
    ]);
    const member = await createUser();
    await db
      .update(schema.users)
      .set({ meta: { kept_key: "kept", my_f3_why: "old why" } })
      .where(eq(schema.users.id, member));

    await clientWith(delegatedHeaders(key, member)).me.updateProfile({
      f3Name: "Delegated Pax",
      homeRegionId: regionId,
      emergencyContact: "Contact",
      emergencyPhone: "555-0101",
      emergencyNotes: null,
      avatarUrl: "https://storage.example.com/user-avatars/1.png",
      meta: { my_f3_why: "new why", brought_by: null },
    });

    const [saved] = await db
      .select({
        f3Name: schema.users.f3Name,
        homeRegionId: schema.users.homeRegionId,
        emergencyContact: schema.users.emergencyContact,
        emergencyPhone: schema.users.emergencyPhone,
        emergencyNotes: schema.users.emergencyNotes,
        avatarUrl: schema.users.avatarUrl,
        meta: schema.users.meta,
      })
      .from(schema.users)
      .where(eq(schema.users.id, member));
    expect(saved).toEqual({
      f3Name: "Delegated Pax",
      homeRegionId: regionId,
      emergencyContact: "Contact",
      emergencyPhone: "555-0101",
      emergencyNotes: null,
      avatarUrl: "https://storage.example.com/user-avatars/1.png",
      meta: { kept_key: "kept", my_f3_why: "new why", brought_by: null },
    });
    const history = await db.execute<{
      changed_by: number | null;
      changed_via: string | null;
    }>(sql`
      SELECT changed_by, changed_via FROM public_history.users
      WHERE row_id = ${String(member)} AND op = 'U'
      ORDER BY id DESC LIMIT 1`);
    expect([...history]).toEqual([{ changed_by: member, changed_via: null }]);
  });

  it("changes only the acting member's row and refuses naming another member", async () => {
    const { key } = await createKey([
      { role: "act_for_users", orgId: nationId },
    ]);
    const member = await createUser();
    const other = await createUser();
    const client = clientWith(delegatedHeaders(key, member));

    await expect(
      // @ts-expect-error — `id` is not an accepted field
      client.me.updateProfile({ id: other, f3Name: "Hijacked" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await client.me.updateProfile({ f3Name: "Only Me" });

    const rows = await db
      .select({ id: schema.users.id, f3Name: schema.users.f3Name })
      .from(schema.users)
      .where(sql`${schema.users.id} IN (${member}, ${other})`)
      .orderBy(schema.users.id);
    expect(rows).toEqual([
      { id: member, f3Name: "Only Me" },
      { id: other, f3Name: null },
    ]);
  });
});

describe("a delegated call to the member's preferences", () => {
  const saved = (userId: number) =>
    db
      .select({ key: userPreferences.key, value: userPreferences.value })
      .from(userPreferences)
      .where(eq(userPreferences.userId, userId));
  const choice = { key: "home_region_nudge", value: false } as const;

  it("saves and reads the choice of the member named, under a grant on the nation", async () => {
    const { key } = await createKey([
      { role: "act_for_users", orgId: nationId },
    ]);
    const member = await createUser();
    const client = clientWith(delegatedHeaders(key, member));

    await client.me.setPreference(choice);

    expect(await saved(member)).toEqual([choice]);
    expect(await client.me.preferences()).toEqual({
      preferences: { home_region_nudge: false },
    });
  });

  it("is refused under a grant on a region", async () => {
    const { key } = await createKey([
      { role: "act_for_users", orgId: regionId },
    ]);
    const member = await createUser();
    const client = clientWith(delegatedHeaders(key, member));

    await expect(client.me.setPreference(choice)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(client.me.preferences()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(await saved(member)).toEqual([]);
  });
});

const hc = (
  headers: Record<string, string>,
  eventInstanceId: number,
  userId: number,
) =>
  clientWith(headers).attendance.createPlanned({
    eventInstanceId,
    userId,
    attendanceType: "pax",
  });

describe("who a delegated call may act as", () => {
  it("refuses a member HC-ing someone else without the right, though the key is a nation admin", async () => {
    const { key } = await createKey([
      { role: "admin", orgId: nationId },
      { role: "act_for_users", orgId: nationId },
    ]);
    const member = await createUser();
    const other = await createUser();
    const eventInstanceId = await createEventInstance(aoId);

    await expect(
      hc(delegatedHeaders(key, member), eventInstanceId, other),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(await plannedAttendance(eventInstanceId, other)).toEqual([]);
  });

  it("lets a region editor HC someone else in their region, using the editor's own role", async () => {
    const { key } = await createKey([
      { role: "act_for_users", orgId: nationId },
    ]);
    const editor = await createUser();
    await grantUser(editor, "editor", regionId);
    const other = await createUser();
    const eventInstanceId = await createEventInstance(aoId);

    await hc(delegatedHeaders(key, editor), eventInstanceId, other);
    expect(await plannedAttendance(eventInstanceId, other)).toHaveLength(1);
  });

  it.each([
    ["unknown", () => Promise.resolve(2_000_000_000)],
    ["inactive", () => createUser("inactive")],
  ])("refuses an %s acting user", async (_label, actingUser) => {
    const { key } = await createKey([
      { role: "act_for_users", orgId: nationId },
    ]);
    const userId = await actingUser();
    const eventInstanceId = await createEventInstance(aoId);

    await expect(
      hc(delegatedHeaders(key, userId), eventInstanceId, userId),
    ).rejects.toMatchObject({ code: "ACTING_USER_INVALID", status: 401 });
    expect(await plannedAttendance(eventInstanceId, userId)).toEqual([]);
  });

  it.each(["", "abc", "12abc", "-4", "0", "1.5", "2147483648"])(
    "refuses the malformed header %j",
    async (header) => {
      const { key } = await createKey([
        { role: "act_for_users", orgId: nationId },
      ]);
      const member = await createUser();
      const eventInstanceId = await createEventInstance(aoId);

      await expect(
        hc(delegatedHeaders(key, header), eventInstanceId, member),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(await plannedAttendance(eventInstanceId, member)).toEqual([]);
    },
  );
});

describe("which credentials may send the acting-user header", () => {
  it("refuses a key without the act-for-users grant, even a nation-admin key", async () => {
    const { key } = await createKey([{ role: "admin", orgId: nationId }]);
    const member = await createUser();
    const eventInstanceId = await createEventInstance(aoId);

    await expect(
      hc(delegatedHeaders(key, member), eventInstanceId, member),
    ).rejects.toMatchObject({ code: "ACTING_USER_NOT_ALLOWED", status: 401 });
    expect(await plannedAttendance(eventInstanceId, member)).toEqual([]);
  });

  it("refuses a delegated home-region backfill, even for a nation editor", async () => {
    const { key } = await createKey([
      { role: "act_for_users", orgId: nationId },
    ]);
    const editor = await createUser();
    await grantUser(editor, "editor", nationId);
    const member = await createUser();

    await expect(
      clientWith(delegatedHeaders(key, editor)).user.backfillHomeRegions({
        users: [{ userId: member, fallbackRegionIds: [regionId] }],
      }),
    ).rejects.toMatchObject({ code: "ACTING_USER_NOT_ALLOWED" });

    const [saved] = await db
      .select({ homeRegionId: schema.users.homeRegionId })
      .from(schema.users)
      .where(eq(schema.users.id, member));
    expect(saved).toEqual({ homeRegionId: null });
  });

  it("refuses to find or create users on a user's behalf, even for a nation editor", async () => {
    const { key } = await createKey([
      { role: "act_for_users", orgId: nationId },
    ]);
    const editor = await createUser();
    await grantUser(editor, "editor", nationId);
    const email = `delegated-${randomUUID()}@example.com`;
    const { user } = clientWith(delegatedHeaders(key, editor));

    await expect(user.findOrCreate({ email })).rejects.toMatchObject({
      code: "ACTING_USER_NOT_ALLOWED",
    });
    await expect(
      user.findOrCreateMany({ users: [{ email }] }),
    ).rejects.toMatchObject({ code: "ACTING_USER_NOT_ALLOWED" });

    expect(
      await db
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(eq(schema.users.email, email)),
    ).toEqual([]);
  });

  it("refuses an unknown key", async () => {
    const member = await createUser();
    const eventInstanceId = await createEventInstance(aoId);

    await expect(
      hc(delegatedHeaders("no-such-key", member), eventInstanceId, member),
    ).rejects.toMatchObject({ code: "ACTING_USER_NOT_ALLOWED" });
  });

  it("refuses the header with a signed-in session", async () => {
    await mockAuthWithSession(await createAdminSession());
    const member = await createUser();
    const eventInstanceId = await createEventInstance(aoId);

    await expect(
      hc({ "acting-user-id": String(member) }, eventInstanceId, member),
    ).rejects.toMatchObject({ code: "ACTING_USER_NOT_ALLOWED" });
    expect(await plannedAttendance(eventInstanceId, member)).toEqual([]);
  });

  it("refuses the header with no credential at all", async () => {
    const member = await createUser();
    const eventInstanceId = await createEventInstance(aoId);

    await expect(
      hc({ "acting-user-id": String(member) }, eventInstanceId, member),
    ).rejects.toMatchObject({ code: "ACTING_USER_NOT_ALLOWED" });
  });

  it("treats a key holding only the act-for-users grant as anonymous without the header", async () => {
    const { key } = await createKey([
      { role: "act_for_users", orgId: nationId },
    ]);
    const member = await createUser();
    const eventInstanceId = await createEventInstance(aoId);

    await expect(
      hc(
        { authorization: `Bearer ${key}`, client: "test" },
        eventInstanceId,
        member,
      ),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(await plannedAttendance(eventInstanceId, member)).toEqual([]);
  });
});

describe("the delegation's scope", () => {
  it("covers no org for a caller who isn't acting for anyone, even a nation admin", async () => {
    for (const undelegated of [await createAdminSession(), null]) {
      expect(
        await isOrgInDelegationScope(
          { session: undelegated, db },
          F3_NATION_ORG_ID,
        ),
      ).toBe(false);
      expect(delegationCoversRoot(undelegated)).toBe(false);
    }
  });

  it("only recognizes a delegated Q inside the key's scope", async () => {
    const { key } = await createKey([
      { role: "act_for_users", orgId: regionId },
    ]);
    const leader = await createUser();
    const member = await createUser();
    const inside = await createEventInstance(aoId);
    const outside = await createEventInstance(otherRegionAoId);
    await db.insert(schema.attendance).values(
      [inside, outside].map((eventInstanceId) => ({
        eventInstanceId,
        userId: leader,
        isPlanned: true,
        attendanceType: "q" as const,
      })),
    );
    const client = clientWith(delegatedHeaders(key, leader));
    const assign = (eventInstanceId: number) =>
      client.attendance.createPlanned({
        eventInstanceId,
        userId: member,
        attendanceType: "co_q",
      });
    await expect(assign(outside)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(await plannedAttendance(outside, member)).toEqual([]);
    const { attendanceId } = await assign(inside);
    expect(
      await db
        .select({
          userId: schema.attendance.userId,
          attendanceType: schema.attendance.attendanceType,
          eventInstanceId: schema.attendance.eventInstanceId,
        })
        .from(schema.attendance)
        .where(eq(schema.attendance.id, attendanceId)),
    ).toEqual([
      { userId: member, attendanceType: "co_q", eventInstanceId: inside },
    ]);
  });

  it("lets a member HC an event inside the scope and refuses one outside it", async () => {
    const { key } = await createKey([
      { role: "act_for_users", orgId: regionId },
    ]);
    const member = await createUser();
    const inside = await createEventInstance(aoId);
    const outside = await createEventInstance(otherRegionAoId);

    await hc(delegatedHeaders(key, member), inside, member);
    expect(await plannedAttendance(inside, member)).toHaveLength(1);

    await expect(
      hc(delegatedHeaders(key, member), outside, member),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(await plannedAttendance(outside, member)).toEqual([]);
  });

  it("narrows a nation editor's role to the scope", async () => {
    const { key } = await createKey([
      { role: "act_for_users", orgId: regionId },
    ]);
    const editor = await createUser();
    await grantUser(editor, "editor", nationId);
    const other = await createUser();
    const inside = await createEventInstance(aoId);
    const outside = await createEventInstance(otherRegionAoId);

    await hc(delegatedHeaders(key, editor), inside, other);
    expect(await plannedAttendance(inside, other)).toHaveLength(1);

    await expect(
      hc(delegatedHeaders(key, editor), outside, other),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(await plannedAttendance(outside, other)).toEqual([]);
  });
});

describe("role checks on a delegated session", () => {
  // A session built while the AO was in scope keeps the editor role on the
  // AO itself; an AO outside the scope stands in for one reparented since.
  const delegatedEditorOn = (orgId: number, scopeOrgIds: number[]) => {
    const roles = [{ orgId, orgName: "AO", roleName: "editor" as const }];
    return {
      id: 4242,
      roles,
      user: { id: "4242", roles },
      apiKey: { id: 1 },
      delegation: { apiKeyId: 1, scopeOrgIds },
      expires: new Date(Date.now() + 60_000).toISOString(),
    } as unknown as Session;
  };

  it("refuses a direct role on an org outside the scope", async () => {
    const session = delegatedEditorOn(otherRegionAoId, [regionId]);
    const args = { session, db, orgId: otherRegionAoId };

    await expect(
      checkHasRoleOnOrg({ ...args, roleName: "editor" }),
    ).resolves.toMatchObject({ success: false, mode: "no-permission" });
    await expect(
      checkHasRoleOnAnyOrg({
        session,
        db,
        orgIds: [otherRegionAoId],
        roleName: "editor",
      }),
    ).resolves.toBe(false);
    await expect(
      checkHasPermissionsOnOrg({
        ...args,
        permissions: [Permission.EntitiesManage],
      }),
    ).resolves.toBe(false);
  });

  it("keeps a direct role on an org inside the scope, and the same role without delegation", async () => {
    await expect(
      checkHasRoleOnOrg({
        session: delegatedEditorOn(aoId, [regionId]),
        db,
        orgId: aoId,
        roleName: "editor",
      }),
    ).resolves.toMatchObject({ success: true, mode: "direct-permission" });

    const { delegation: _delegation, ...undelegated } = delegatedEditorOn(
      otherRegionAoId,
      [regionId],
    );
    await expect(
      checkHasRoleOnOrg({
        session: undelegated,
        db,
        orgId: otherRegionAoId,
        roleName: "editor",
      }),
    ).resolves.toMatchObject({ success: true, mode: "direct-permission" });
  });
});

describe("procedures and the acting-user header", () => {
  const probes = {
    notOptedIn: protectedProcedure.handler(() => "reached"),
    optedIn: protectedProcedure
      .meta({ actsForUser: true })
      .handler(({ context }) => ({
        id: context.session!.id,
        roles: context.session!.roles,
      })),
    personal: personalUserProcedure
      .meta({ actsForUser: true })
      .handler(({ context }) => context.session!.id),
    managesKeys: userSessionAdminProcedure
      .meta({ actsForUser: true })
      .handler(() => "reached"),
    nationAdmin: nationAdminProcedure
      .meta({ actsForUser: true })
      .handler(() => "reached"),
    permission: permissionProcedure(Permission.EntitiesManage)
      .meta({ actsForUser: true })
      .input(z.object({ orgId: z.number() }))
      .handler(async ({ context, input }) => {
        await context.assertPermissionsOnOrg(input.orgId);
        return "allowed";
      }),
  };
  const probe = (headers: Record<string, string>) =>
    createRouterClient(probes, {
      context: { reqHeaders: new Headers(headers) },
    });

  it("refuses a procedure that hasn't opted in", async () => {
    const { key } = await createKey([
      { role: "act_for_users", orgId: nationId },
    ]);
    const member = await createUser();
    const eventInstanceId = await createEventInstance(aoId);

    await expect(
      probe(delegatedHeaders(key, member)).notOptedIn(),
    ).rejects.toMatchObject({ code: "ACTING_USER_NOT_ALLOWED" });
    await expect(
      clientWith(delegatedHeaders(key, member)).attendance.removePlanned({
        eventInstanceId,
        userId: member,
      }),
    ).rejects.toMatchObject({ code: "ACTING_USER_NOT_ALLOWED" });
  });

  it("gives the session the acting user's own roles, not the key's", async () => {
    const { key } = await createKey([
      { role: "admin", orgId: nationId },
      { role: "act_for_users", orgId: nationId },
    ]);
    const member = await createUser();
    await grantUser(member, "editor", regionId);

    const session = await probe(delegatedHeaders(key, member)).optedIn();
    expect(session.id).toBe(member);
    expect(
      session.roles?.map(({ orgId, roleName }) => ({ orgId, roleName })),
    ).toEqual([{ orgId: regionId, roleName: "editor" }]);
  });

  it("lets a delegated member reach a personal endpoint only with the grant on the nation", async () => {
    const member = await createUser();
    const nationKey = await createKey([
      { role: "act_for_users", orgId: nationId },
    ]);
    const regionKey = await createKey([
      { role: "act_for_users", orgId: regionId },
    ]);
    const plainKey = await createKey([{ role: "admin", orgId: nationId }]);

    await expect(
      probe(delegatedHeaders(nationKey.key, member)).personal(),
    ).resolves.toBe(member);
    await expect(
      probe(delegatedHeaders(regionKey.key, member)).personal(),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(
      probe({
        authorization: `Bearer ${plainKey.key}`,
        client: "test",
      }).personal(),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("keeps refusing API-key management on a delegated call by a nation admin", async () => {
    const { key } = await createKey([
      { role: "act_for_users", orgId: nationId },
    ]);
    const nationAdmin = await createUser();
    await grantUser(nationAdmin, "admin", nationId);

    await expect(
      probe(delegatedHeaders(key, nationAdmin)).managesKeys(),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("refuses a nation-admin endpoint on a delegated call by a nation admin, even if it opted in", async () => {
    const { key } = await createKey([
      { role: "act_for_users", orgId: nationId },
    ]);
    const nationAdmin = await createUser();
    await grantUser(nationAdmin, "admin", nationId);

    await expect(
      probe(delegatedHeaders(key, nationAdmin)).nationAdmin(),
    ).rejects.toMatchObject({ code: "ACTING_USER_NOT_ALLOWED" });
  });

  it("checks the acting user's permission on the org, within the scope", async () => {
    const { key } = await createKey([
      { role: "act_for_users", orgId: regionId },
    ]);
    const editor = await createUser();
    await grantUser(editor, "editor", nationId);

    await expect(
      probe(delegatedHeaders(key, editor)).permission({ orgId: aoId }),
    ).resolves.toBe("allowed");
    await expect(
      probe(delegatedHeaders(key, editor)).permission({
        orgId: otherRegionAoId,
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});
