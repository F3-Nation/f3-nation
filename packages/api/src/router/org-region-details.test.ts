import { vi } from "vitest";

const { mockLimit, mockNotifyMapDataChange } = vi.hoisted(() => ({
  mockLimit: vi.fn(),
  mockNotifyMapDataChange: vi.fn(),
}));

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: mockLimit };
  }),
}));

vi.mock("../lib/webhook-events", () => ({
  notifyMapDataChange: mockNotifyMapDataChange,
}));

vi.mock("../logger", { spy: true });

import { randomUUID } from "node:crypto";
import { asc, eq, schema, sql } from "@acme/db";
import type { UserRole } from "@acme/shared/app/enums";
import { createRouterClient } from "@orpc/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { router } from "../index";
import { logError } from "../logger";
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
      name: `Region details ${uniqueId()}`,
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
    .values({ email: `region-details-${uniqueId()}@example.com`, status })
    .returning({ id: schema.users.id });
  createdUserIds.push(user!.id);
  return user!.id;
};

const grant = async (userId: number, role: UserRole, orgId: number) => {
  await db
    .insert(schema.rolesXUsersXOrg)
    .values({ userId, roleId: await roleId(role), orgId });
};

const createUserWithRole = async (role: UserRole, orgId: number) => {
  const userId = await createUser();
  await grant(userId, role, orgId);
  return userId;
};

const createKey = async (grants: { role: UserRole; orgId: number }[]) => {
  const key = `region-details-test-${randomUUID()}`;
  const [row] = await db
    .insert(schema.apiKeys)
    .values({ name: "region details key", ownerId: await createUser(), key })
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

const storedOrg = async (id: number) => {
  const [org] = await db
    .select()
    .from(schema.orgs)
    .where(eq(schema.orgs.id, id));
  return org!;
};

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
  for (const id of createdUserIds) await cleanup.user(id);
  for (const id of createdOrgIds.reverse()) await cleanup.org(id);
}, 30000);

describe("org.saveRegionDetails", () => {
  it("stores the details a region admin sends and names them in history", async () => {
    const regionId = await createOrg({ phone: "555-0100" });
    const admin = await createUserWithRole("admin", regionId);
    const details = {
      name: "Synthetic Region",
      description: "Synthetic description",
      website: "https://example.com/region",
      email: "region@example.com",
      twitter: "@synthetic",
      facebook: "synthetic page",
      instagram: "synthetic.ig",
      logoUrl: "https://example.com/logo.png",
    };

    const { org } = await (
      await actingAs(admin)
    ).org.saveRegionDetails({ id: regionId, ...details });

    expect(org).toMatchObject({ id: regionId, ...details });
    expect(await storedOrg(regionId)).toMatchObject({
      ...details,
      phone: "555-0100",
    });
    const history = await db.execute<{ changed_by: number | null }>(sql`
      SELECT changed_by FROM public_history.orgs
      WHERE row_id = ${String(regionId)} AND op = 'U'`);
    expect([...history]).toEqual([{ changed_by: admin }]);
    expect(mockNotifyMapDataChange).toHaveBeenCalledExactlyOnceWith({
      type: "org.updated",
      orgId: regionId,
    });
  });

  describe("who may save", () => {
    const expectRefused = async (
      client: Awaited<ReturnType<typeof actingAs>>,
      id: number,
      code: string,
    ) => {
      const before = await storedOrg(id);
      await expect(
        client.org.saveRegionDetails({ id, name: "Refused" }),
      ).rejects.toMatchObject({ code });
      expect(await storedOrg(id)).toEqual(before);
      expect(mockNotifyMapDataChange).not.toHaveBeenCalled();
    };

    it("accepts an admin of an org above the region", async () => {
      const regionId = await createOrg();
      const admin = await createUserWithRole("admin", nationId);
      await (
        await actingAs(admin)
      ).org.saveRegionDetails({ id: regionId, name: "Saved from above" });
      expect((await storedOrg(regionId)).name).toBe("Saved from above");
    });

    it("accepts a region admin who is signed in themself", async () => {
      const regionId = await createOrg();
      const admin = await createUserWithRole("admin", regionId);
      const roles = [
        { orgId: regionId, orgName: "Region", roleName: "admin" as const },
      ];
      await mockAuthWithSession({
        id: admin,
        email: "signed-in@example.com",
        roles,
        user: { id: String(admin), email: "signed-in@example.com", roles },
        expires: new Date(Date.now() + 60000).toISOString(),
      });
      await createTestClient().org.saveRegionDetails({
        id: regionId,
        name: "Saved while signed in",
      });
      expect((await storedOrg(regionId)).name).toBe("Saved while signed in");
    });

    it("refuses an editor of the region", async () => {
      const regionId = await createOrg();
      const editor = await createUserWithRole("editor", regionId);
      await expectRefused(await actingAs(editor), regionId, "UNAUTHORIZED");
    });

    it("refuses another region's admin", async () => {
      const regionId = await createOrg();
      const outsider = await createUserWithRole("admin", await createOrg());
      await expectRefused(await actingAs(outsider), regionId, "UNAUTHORIZED");
    });

    it("refuses an admin key that names no acting user", async () => {
      const regionId = await createOrg();
      const key = await createKey([
        { role: "admin", orgId: nationId },
        { role: "act_for_users", orgId: nationId },
      ]);
      await expectRefused(clientWith(key), regionId, "UNAUTHORIZED");
    });

    it("refuses a region outside the key's delegation scope", async () => {
      const regionId = await createOrg();
      const admin = await createUserWithRole("admin", regionId);
      await grant(admin, "admin", nationId);
      const key = await createKey([
        { role: "act_for_users", orgId: await createOrg() },
      ]);
      await expectRefused(clientWith(key, admin), regionId, "UNAUTHORIZED");
    });

    it("refuses an org that isn't a region", async () => {
      const aoId = await createOrg({
        orgType: "ao",
        parentId: await createOrg(),
      });
      const admin = await createUserWithRole("admin", aoId);
      await expectRefused(await actingAs(admin), aoId, "BAD_REQUEST");
    });

    it("reports a region that doesn't exist", async () => {
      const admin = await createUserWithRole("admin", await createOrg());
      await expect(
        (await actingAs(admin)).org.saveRegionDetails({
          id: 2_147_483_647,
          name: "Missing",
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });

  it("adds the PAX Vault filter without touching the region's other metadata", async () => {
    const meta = {
      password_vault_enabled: true,
      firstEventNotificationSent: true,
      region_default_pv_filters: "old=1",
    };
    const regionId = await createOrg({ meta });
    const admin = await createUserWithRole("admin", regionId);

    await (
      await actingAs(admin)
    ).org.saveRegionDetails({
      id: regionId,
      meta: { region_default_pv_filters: "year=2026" },
    });

    expect((await storedOrg(regionId)).meta).toEqual({
      ...meta,
      region_default_pv_filters: "year=2026",
    });
  });

  it.each([
    ["no metadata", null],
    ["a JSON null as metadata", sql`'null'::jsonb`],
  ])("stores the PAX Vault filter on a region with %s", async (_, meta) => {
    const regionId = await createOrg();
    await db
      .update(schema.orgs)
      .set({ meta })
      .where(eq(schema.orgs.id, regionId));
    const admin = await createUserWithRole("admin", regionId);
    await (
      await actingAs(admin)
    ).org.saveRegionDetails({
      id: regionId,
      meta: { region_default_pv_filters: "year=2026" },
    });
    expect((await storedOrg(regionId)).meta).toEqual({
      region_default_pv_filters: "year=2026",
    });
  });

  it("refuses any other metadata key", async () => {
    const regionId = await createOrg({ meta: { mapSeed: true } });
    const admin = await createUserWithRole("admin", regionId);
    const meta = {
      region_default_pv_filters: "year=2026",
      password_vault_enabled: true,
    };
    await expect(
      (await actingAs(admin)).org.saveRegionDetails({ id: regionId, meta }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await storedOrg(regionId)).meta).toEqual({ mapSeed: true });
  });

  it("clears blank fields and keeps the ones left out", async () => {
    const kept = { name: "Kept", logoUrl: "https://example.com/kept.png" };
    const regionId = await createOrg({
      ...kept,
      description: "Old",
      website: "https://example.com",
      email: "old@example.com",
      twitter: "@old",
      facebook: "old",
      instagram: "old",
    });
    const admin = await createUserWithRole("admin", regionId);
    await (
      await actingAs(admin)
    ).org.saveRegionDetails({
      id: regionId,
      description: " ",
      website: "",
      email: " ",
      twitter: null,
      facebook: null,
    });
    expect(await storedOrg(regionId)).toMatchObject({
      ...kept,
      description: null,
      website: null,
      email: null,
      twitter: null,
      facebook: null,
      instagram: "old",
    });
  });

  describe("the admin list", () => {
    it("changes only the managed users' admin role", async () => {
      const regionId = await createOrg();
      const [acting, removed, kept, elsewhere] = [
        await createUserWithRole("admin", regionId),
        await createUserWithRole("admin", regionId),
        await createUserWithRole("admin", regionId),
        await createUserWithRole("admin", regionId),
      ];
      await grant(removed, "editor", regionId);
      const otherRegionId = await createOrg();
      await grant(removed, "admin", otherRegionId);
      const added = await createUser();

      const { adminUserIds } = await (
        await actingAs(acting)
      ).org.saveRegionDetails({
        id: regionId,
        admins: {
          managedUserIds: [acting, removed, kept, added],
          adminUserIds: [acting, kept, added],
        },
      });

      expect(adminUserIds).toEqual([acting, kept, elsewhere, added]);
      expect(await storedRoles(regionId)).toEqual([
        `admin:${acting}`,
        `editor:${removed}`,
        `admin:${kept}`,
        `admin:${elsewhere}`,
        `admin:${added}`,
      ]);
      expect(await storedRoles(otherRegionId)).toEqual([`admin:${removed}`]);
      const history = await db.execute<{
        op: string;
        changed_by: number | null;
      }>(sql`
        SELECT op, changed_by FROM public_history.roles_x_users_x_org
        WHERE changed_by = ${acting} ORDER BY op`);
      expect([...history]).toEqual([
        { op: "D", changed_by: acting },
        { op: "I", changed_by: acting },
      ]);
    });

    it("leaves the list alone when it isn't sent", async () => {
      const regionId = await createOrg();
      const admin = await createUserWithRole("admin", regionId);
      await (
        await actingAs(admin)
      ).org.saveRegionDetails({ id: regionId, name: "Renamed" });
      expect(await storedRoles(regionId)).toEqual([`admin:${admin}`]);
    });

    it("lets the acting admin remove themself, even as the last admin", async () => {
      const regionId = await createOrg();
      const admin = await createUserWithRole("admin", regionId);
      await (
        await actingAs(admin)
      ).org.saveRegionDetails({
        id: regionId,
        admins: { managedUserIds: [admin], adminUserIds: [] },
      });
      expect(await storedRoles(regionId)).toEqual([]);
    });

    it("saves nothing when a new admin doesn't exist", async () => {
      const regionId = await createOrg({ name: "Unchanged" });
      const admin = await createUserWithRole("admin", regionId);
      await expect(
        (await actingAs(admin)).org.saveRegionDetails({
          id: regionId,
          name: "Half saved",
          admins: {
            managedUserIds: [admin, 2_147_483_647],
            adminUserIds: [2_147_483_647],
          },
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect((await storedOrg(regionId)).name).toBe("Unchanged");
      expect(await storedRoles(regionId)).toEqual([`admin:${admin}`]);
      expect(mockNotifyMapDataChange).not.toHaveBeenCalled();
    });

    it("refuses to add an inactive user but keeps one who is already an admin", async () => {
      const regionId = await createOrg();
      const admin = await createUserWithRole("admin", regionId);
      const inactiveAdmin = await createUser("inactive");
      await grant(inactiveAdmin, "admin", regionId);
      const inactive = await createUser("inactive");
      const client = await actingAs(admin);
      const save = (ids: number[]) =>
        client.org.saveRegionDetails({
          id: regionId,
          admins: { managedUserIds: ids, adminUserIds: ids },
        });

      await expect(
        save([admin, inactiveAdmin, inactive]),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(await storedRoles(regionId)).toEqual([
        `admin:${admin}`,
        `admin:${inactiveAdmin}`,
      ]);
      await save([admin, inactiveAdmin]);
      expect(await storedRoles(regionId)).toEqual([
        `admin:${admin}`,
        `admin:${inactiveAdmin}`,
      ]);
    });

    it("refuses an admin outside the managed users", async () => {
      const regionId = await createOrg();
      const admin = await createUserWithRole("admin", regionId);
      const unmanaged = await createUser();
      await expect(
        (await actingAs(admin)).org.saveRegionDetails({
          id: regionId,
          admins: {
            managedUserIds: [admin],
            adminUserIds: [admin, unmanaged],
          },
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(await storedRoles(regionId)).toEqual([`admin:${admin}`]);
    });

    it("never gives the act-for-users role or changes one already held", async () => {
      const regionId = await createOrg();
      const admin = await createUserWithRole("admin", regionId);
      const target = await createUserWithRole("act_for_users", regionId);
      const added = await createUser();
      const smuggled = {
        managedUserIds: [target, added],
        adminUserIds: [added],
        roleName: "act_for_users",
        roleId: await roleId("act_for_users"),
      };

      await (
        await actingAs(admin)
      ).org.saveRegionDetails({ id: regionId, admins: smuggled });

      expect(await storedRoles(regionId)).toEqual([
        `admin:${admin}`,
        `act_for_users:${target}`,
        `admin:${added}`,
      ]);
    });
  });

  it("trims the email and refuses one that isn't an address", async () => {
    const regionId = await createOrg();
    const client = await actingAs(await createUserWithRole("admin", regionId));
    await client.org.saveRegionDetails({
      id: regionId,
      email: " region@example.com ",
    });
    await expect(
      client.org.saveRegionDetails({ id: regionId, email: "region@" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await storedOrg(regionId)).email).toBe("region@example.com");
  });

  it.each([
    ["a website with text after it", { website: "https://a.example.com and" }],
    ["a blank name", { name: " " }],
    ["a logo that isn't on the web", { logoUrl: "ftp://example.com/a.png" }],
  ])("refuses %s", async (_, details) => {
    const regionId = await createOrg();
    const client = await actingAs(await createUserWithRole("admin", regionId));
    const before = await storedOrg(regionId);
    await expect(
      client.org.saveRegionDetails({ id: regionId, ...details }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await storedOrg(regionId)).toEqual(before);
  });

  describe("while another change is being committed", () => {
    type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

    const waitingForLock = async () => {
      const [row] = await db.execute<{ waiting: number }>(sql`
        SELECT count(*)::integer AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`);
      return row!.waiting;
    };

    /**
     * Runs `next` and commits `change` only once `save` is blocked by it, then
     * returns the save's outcome.
     */
    const saveDuring = async <T>(
      change: (tx: Tx) => Promise<unknown>,
      save: () => Promise<T>,
      next?: (tx: Tx) => Promise<unknown>,
    ) => {
      let outcome!: Promise<PromiseSettledResult<T>[]>;
      await db.transaction(async (tx) => {
        await change(tx);
        outcome = Promise.allSettled([save()]);
        await vi.waitFor(async () => expect(await waitingForLock()).toBe(1), {
          timeout: 3000,
          interval: 20,
        });
        await next?.(tx);
      });
      return (await outcome)[0]!;
    };

    it("checks permission again after the region moves away from the admin's area", async () => {
      const areaId = await createOrg({ orgType: "area" });
      const otherAreaId = await createOrg({ orgType: "area" });
      const regionId = await createOrg({ parentId: areaId, name: "Moving" });
      const client = await actingAs(await createUserWithRole("admin", areaId));

      const outcome = await saveDuring(
        (tx) =>
          tx
            .update(schema.orgs)
            .set({ parentId: otherAreaId })
            .where(eq(schema.orgs.id, regionId)),
        () => client.org.saveRegionDetails({ id: regionId, name: "Too late" }),
      );

      expect(outcome).toMatchObject({
        status: "rejected",
        reason: { code: "UNAUTHORIZED" },
      });
      expect((await storedOrg(regionId)).name).toBe("Moving");
    });

    it("accepts a new admin who was just given the role elsewhere", async () => {
      const regionId = await createOrg();
      const admin = await createUserWithRole("admin", regionId);
      const added = await createUser();
      const adminRoleId = await roleId("admin");
      const client = await actingAs(admin);

      const outcome = await saveDuring(
        (tx) =>
          tx
            .insert(schema.rolesXUsersXOrg)
            .values({ userId: added, roleId: adminRoleId, orgId: regionId }),
        () =>
          client.org.saveRegionDetails({
            id: regionId,
            admins: { managedUserIds: [added], adminUserIds: [added] },
          }),
      );

      expect(outcome).toMatchObject({
        status: "fulfilled",
        value: { adminUserIds: [admin, added] },
      });
    });

    it("doesn't deadlock with an edit that locks the new admin and then grants a role", async () => {
      const regionId = await createOrg();
      const admin = await createUserWithRole("admin", regionId);
      const added = await createUser();
      const adminRoleId = await roleId("admin");
      const client = await actingAs(admin);

      const outcome = await saveDuring(
        (tx) =>
          tx
            .select({ id: schema.users.id })
            .from(schema.users)
            .where(eq(schema.users.id, added))
            .for("update"),
        () =>
          client.org.saveRegionDetails({
            id: regionId,
            admins: { managedUserIds: [added], adminUserIds: [added] },
          }),
        (tx) =>
          tx
            .insert(schema.rolesXUsersXOrg)
            .values({ userId: added, roleId: adminRoleId, orgId: regionId }),
      );

      expect(outcome).toMatchObject({ status: "fulfilled" });
      expect(await storedRoles(regionId)).toEqual([
        `admin:${admin}`,
        `admin:${added}`,
      ]);
    });

    it("asks to try again when it loses a deadlock with the new admin changing their home region", async () => {
      const regionId = await createOrg({ name: "Unchanged" });
      const admin = await createUserWithRole("admin", regionId);
      const added = await createUser();
      const client = await actingAs(admin);

      const outcome = await saveDuring(
        (tx) =>
          tx
            .select({ id: schema.users.id })
            .from(schema.users)
            .where(eq(schema.users.id, added))
            .for("update"),
        () =>
          client.org.saveRegionDetails({
            id: regionId,
            name: "Half saved",
            admins: { managedUserIds: [added], adminUserIds: [added] },
          }),
        (tx) =>
          tx
            .select({ id: schema.orgs.id })
            .from(schema.orgs)
            .where(eq(schema.orgs.id, regionId))
            .for("share"),
      );

      expect(outcome).toMatchObject({
        status: "rejected",
        reason: { code: "CONFLICT" },
      });
      expect(logError).not.toHaveBeenCalled();
      expect((await storedOrg(regionId)).name).toBe("Unchanged");
      expect(await storedRoles(regionId)).toEqual([`admin:${admin}`]);
    });

    it("asks to try again when the other change holds the region for too long", async () => {
      const regionId = await createOrg({ name: "Unchanged" });
      const client = await actingAs(
        await createUserWithRole("admin", regionId),
      );
      const settled = vi.fn();

      const outcome = await saveDuring(
        (tx) =>
          tx
            .select({ id: schema.orgs.id })
            .from(schema.orgs)
            .where(eq(schema.orgs.id, regionId))
            .for("update"),
        () =>
          client.org
            .saveRegionDetails({ id: regionId, name: "Too late" })
            .finally(settled),
        // The save has to give up while the region is still locked.
        () =>
          vi.waitFor(() => expect(settled).toHaveBeenCalled(), {
            timeout: 4000,
          }),
      );

      expect(outcome).toMatchObject({
        status: "rejected",
        reason: { code: "CONFLICT" },
      });
      expect(logError).not.toHaveBeenCalled();
      expect((await storedOrg(regionId)).name).toBe("Unchanged");
    }, 10_000);

    it.each([
      [
        "deactivated",
        (tx: Tx, id: number) =>
          tx
            .update(schema.users)
            .set({ status: "inactive" })
            .where(eq(schema.users.id, id)),
      ],
      [
        "deleted",
        (tx: Tx, id: number) =>
          tx.delete(schema.users).where(eq(schema.users.id, id)),
      ],
    ])("saves nothing when a new admin's account is %s", async (_, change) => {
      const regionId = await createOrg({ name: "Unchanged" });
      const admin = await createUserWithRole("admin", regionId);
      const added = await createUser();
      const client = await actingAs(admin);

      const outcome = await saveDuring(
        (tx) => change(tx, added),
        () =>
          client.org.saveRegionDetails({
            id: regionId,
            name: "Half saved",
            admins: { managedUserIds: [added], adminUserIds: [added] },
          }),
      );

      expect(outcome).toMatchObject({
        status: "rejected",
        reason: { code: "BAD_REQUEST" },
      });
      expect((await storedOrg(regionId)).name).toBe("Unchanged");
      expect(await storedRoles(regionId)).toEqual([`admin:${admin}`]);
    });
  });

  it("reports a database fault without its details", async () => {
    const regionId = await createOrg({ name: "Unchanged" });
    const admin = await createUserWithRole("admin", regionId);
    await expect(
      (await actingAs(admin)).org.saveRegionDetails({
        id: regionId,
        name: "Lost",
        // Postgres refuses a NUL character in text.
        description: "nul \u0000 character",
      }),
    ).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "Unable to save the region",
    });
    expect((await storedOrg(regionId)).name).toBe("Unchanged");
    expect(mockNotifyMapDataChange).not.toHaveBeenCalled();
    expect(logError).toHaveBeenCalledExactlyOnceWith(
      "api.org.save_region_details_failed",
      { orgId: regionId, code: "22021" },
    );
  });
});
