import { vi } from "vitest";

const mockLimit = vi.hoisted(() => vi.fn());

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: mockLimit };
  }),
}));

import type { Session } from "@acme/auth";
import { and, eq, schema, sql } from "@acme/db";
import { db as appDb } from "@acme/db/client";
import { F3_NATION_ORG_ID } from "@acme/shared/app/constants";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  cleanup,
  createAdminSession,
  createNationAdminSession,
  createTestClient,
  db,
  getOrCreateRoles,
  mockAuthWithSession,
  uniqueId,
} from "../__tests__/test-utils";

const createdKeyIds: number[] = [];
const createdUserIds: number[] = [];
const createdOrgIds: number[] = [];
let regionId: number;

const createKey = async (): Promise<number> => {
  const [owner] = await db
    .insert(schema.users)
    .values({ email: `act-for-${uniqueId()}@example.com` })
    .returning({ id: schema.users.id });
  createdUserIds.push(owner!.id);
  const [key] = await db
    .insert(schema.apiKeys)
    .values({
      name: "act-for-users grant test",
      ownerId: owner!.id,
      key: `act-for-${uniqueId()}`,
    })
    .returning({ id: schema.apiKeys.id });
  createdKeyIds.push(key!.id);
  return key!.id;
};

const actForGrants = (apiKeyId: number) =>
  db
    .select({ orgId: schema.rolesXApiKeysXOrg.orgId })
    .from(schema.rolesXApiKeysXOrg)
    .innerJoin(
      schema.roles,
      eq(schema.roles.id, schema.rolesXApiKeysXOrg.roleId),
    )
    .where(
      and(
        eq(schema.rolesXApiKeysXOrg.apiKeyId, apiKeyId),
        eq(schema.roles.name, "act_for_users"),
      ),
    );

const regionAdminSession = async (): Promise<Session> => {
  const session = await createAdminSession();
  const roles = [
    { orgId: regionId, orgName: "Region", roleName: "admin" as const },
  ];
  return { ...session, roles, user: { ...session.user, roles } };
};

beforeAll(async () => {
  await getOrCreateRoles();
  const [region] = await db
    .insert(schema.orgs)
    .values({
      name: `Act-for region ${uniqueId()}`,
      orgType: "region",
      parentId: F3_NATION_ORG_ID,
      isActive: true,
    })
    .returning({ id: schema.orgs.id });
  regionId = region!.id;
  createdOrgIds.push(regionId);
});

beforeEach(() => {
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
  for (const id of createdOrgIds) await cleanup.org(id);
});

describe("apiKey.grantActForUsers and apiKey.revokeActForUsers", () => {
  it("lets a nation admin grant the role on an org and remove it again", async () => {
    await mockAuthWithSession(await createNationAdminSession());
    const client = createTestClient();
    const apiKeyId = await createKey();

    await expect(
      client.apiKey.grantActForUsers({ id: apiKeyId, orgId: F3_NATION_ORG_ID }),
    ).resolves.toEqual({ apiKeyId, orgId: F3_NATION_ORG_ID });
    // Granting twice leaves one grant.
    await client.apiKey.grantActForUsers({
      id: apiKeyId,
      orgId: F3_NATION_ORG_ID,
    });
    expect(await actForGrants(apiKeyId)).toEqual([{ orgId: F3_NATION_ORG_ID }]);

    await expect(
      client.apiKey.revokeActForUsers({
        id: apiKeyId,
        orgId: F3_NATION_ORG_ID,
      }),
    ).resolves.toEqual({ apiKeyId, orgId: F3_NATION_ORG_ID, removed: true });
    expect(await actForGrants(apiKeyId)).toEqual([]);
    await expect(
      client.apiKey.revokeActForUsers({
        id: apiKeyId,
        orgId: F3_NATION_ORG_ID,
      }),
    ).resolves.toMatchObject({ removed: false });
  });

  // Other test files may create the role first, so whether a grant creates
  // it would otherwise depend on file order. Here the grant runs in a
  // transaction that first removes the role, then rolls back, so the shared
  // database keeps its own role row.
  it("creates the act-for-users role on the first grant when it doesn't exist", async () => {
    await mockAuthWithSession(await createNationAdminSession());
    const apiKeyId = await createKey();
    const roleRows = () =>
      db
        .select({ id: schema.roles.id, description: schema.roles.description })
        .from(schema.roles)
        .where(eq(schema.roles.name, "act_for_users"));
    const before = await roleRows();

    const rollback = new Error("roll back the role-creation test");
    let created: { id: number; description: string | null }[] = [];
    let grants: { orgId: number }[] = [];
    void appDb.transaction;
    const client = globalThis.db!;
    const realTransaction = client.transaction.bind(client);
    const transaction = vi.spyOn(client, "transaction");
    transaction.mockImplementationOnce((callback, config) =>
      realTransaction(async (tx) => {
        const existing = await tx
          .select({ id: schema.roles.id })
          .from(schema.roles)
          .where(eq(schema.roles.name, "act_for_users"));
        for (const { id } of existing) {
          await tx
            .delete(schema.rolesXApiKeysXOrg)
            .where(eq(schema.rolesXApiKeysXOrg.roleId, id));
          await tx.delete(schema.roles).where(eq(schema.roles.id, id));
        }
        await callback(tx);
        created = await tx
          .select({
            id: schema.roles.id,
            description: schema.roles.description,
          })
          .from(schema.roles)
          .where(eq(schema.roles.name, "act_for_users"));
        grants = await tx
          .select({ orgId: schema.rolesXApiKeysXOrg.orgId })
          .from(schema.rolesXApiKeysXOrg)
          .where(
            and(
              eq(schema.rolesXApiKeysXOrg.apiKeyId, apiKeyId),
              eq(schema.rolesXApiKeysXOrg.roleId, created[0]?.id ?? -1),
            ),
          );
        throw rollback;
      }, config).catch((error: unknown) => {
        if (error !== rollback) throw error;
      }),
    );
    try {
      await expect(
        createTestClient().apiKey.grantActForUsers({
          id: apiKeyId,
          orgId: regionId,
        }),
      ).resolves.toEqual({ apiKeyId, orgId: regionId });
    } finally {
      transaction.mockRestore();
    }

    expect(created.map((role) => role.description)).toEqual([
      "Lets an API key call the API on behalf of an F3 user",
    ]);
    expect(before.map((role) => role.id)).not.toContain(created[0]!.id);
    expect(grants).toEqual([{ orgId: regionId }]);
    expect(await roleRows()).toEqual(before);
    expect(await actForGrants(apiKeyId)).toEqual([]);
  });

  it("refuses an admin who isn't a nation admin, leaving no grant", async () => {
    await mockAuthWithSession(await regionAdminSession());
    const client = createTestClient();
    const apiKeyId = await createKey();

    await expect(
      client.apiKey.grantActForUsers({ id: apiKeyId, orgId: regionId }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(await actForGrants(apiKeyId)).toEqual([]);
  });

  it("refuses a region admin removing a grant, leaving it in place", async () => {
    await mockAuthWithSession(await createNationAdminSession());
    const apiKeyId = await createKey();
    await createTestClient().apiKey.grantActForUsers({
      id: apiKeyId,
      orgId: regionId,
    });

    await mockAuthWithSession(await regionAdminSession());
    await expect(
      createTestClient().apiKey.revokeActForUsers({
        id: apiKeyId,
        orgId: regionId,
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(await actForGrants(apiKeyId)).toEqual([{ orgId: regionId }]);
  });

  it("refuses an API-key session, even one a nation admin owns", async () => {
    const nationAdmin = await createNationAdminSession();
    await mockAuthWithSession({
      ...nationAdmin,
      apiKey: {
        id: 1,
        key: "f3_x...x",
        ownerId: 1,
        revokedAt: null,
        expiresAt: null,
        orgIds: [F3_NATION_ORG_ID],
      },
    });
    const apiKeyId = await createKey();

    await expect(
      createTestClient().apiKey.grantActForUsers({
        id: apiKeyId,
        orgId: F3_NATION_ORG_ID,
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(await actForGrants(apiKeyId)).toEqual([]);
  });

  it("leaves a revoked key that acts for users revoked when a region admin tries to restore it", async () => {
    await mockAuthWithSession(await createNationAdminSession());
    const apiKeyId = await createKey();
    await createTestClient().apiKey.grantActForUsers({
      id: apiKeyId,
      orgId: regionId,
    });
    await createTestClient().apiKey.revoke({ id: apiKeyId });

    await mockAuthWithSession(await regionAdminSession());
    await expect(
      createTestClient().apiKey.revoke({ id: apiKeyId, revoke: false }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const [row] = await db
      .select({ revokedAt: schema.apiKeys.revokedAt })
      .from(schema.apiKeys)
      .where(eq(schema.apiKeys.id, apiKeyId));
    expect(row!.revokedAt).not.toBeNull();

    // A nation admin may restore it.
    await mockAuthWithSession(await createNationAdminSession());
    await createTestClient().apiKey.revoke({ id: apiKeyId, revoke: false });
    const [restored] = await db
      .select({ revokedAt: schema.apiKeys.revokedAt })
      .from(schema.apiKeys)
      .where(eq(schema.apiKeys.id, apiKeyId));
    expect(restored!.revokedAt).toBeNull();
  });

  it("removes only the act-for-users grant on the named org", async () => {
    await mockAuthWithSession(await createNationAdminSession());
    const client = createTestClient();
    const apiKeyId = await createKey();
    const [admin] = await db
      .select({ id: schema.roles.id })
      .from(schema.roles)
      .where(eq(schema.roles.name, "admin"));
    await db.insert(schema.rolesXApiKeysXOrg).values({
      apiKeyId,
      roleId: admin!.id,
      orgId: F3_NATION_ORG_ID,
    });
    await client.apiKey.grantActForUsers({
      id: apiKeyId,
      orgId: F3_NATION_ORG_ID,
    });
    await client.apiKey.grantActForUsers({ id: apiKeyId, orgId: regionId });

    await client.apiKey.revokeActForUsers({
      id: apiKeyId,
      orgId: F3_NATION_ORG_ID,
    });

    expect(await actForGrants(apiKeyId)).toEqual([{ orgId: regionId }]);
    const adminGrants = await db
      .select({ orgId: schema.rolesXApiKeysXOrg.orgId })
      .from(schema.rolesXApiKeysXOrg)
      .where(
        and(
          eq(schema.rolesXApiKeysXOrg.apiKeyId, apiKeyId),
          eq(schema.rolesXApiKeysXOrg.roleId, admin!.id),
        ),
      );
    expect(adminGrants).toEqual([{ orgId: F3_NATION_ORG_ID }]);
  });

  it("makes concurrent grants wait for the act-for-users lock, leaving one role row", async () => {
    await mockAuthWithSession(await createNationAdminSession());
    const client = createTestClient();
    const [keyA, keyB] = [await createKey(), await createKey()];

    let lockHeld!: () => void;
    let releaseLock!: () => void;
    const held = new Promise<void>((resolve) => (lockHeld = resolve));
    const released = new Promise<void>((resolve) => (releaseLock = resolve));
    const holder = db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${"roles:act_for_users"}))`,
      );
      lockHeld();
      await released;
    });
    await held;

    let settled = 0;
    // Two grants for the same key and org, and one for a different key.
    const grants = [keyA, keyA, keyB].map((id) =>
      client.apiKey
        .grantActForUsers({ id, orgId: regionId })
        .finally(() => settled++),
    );
    try {
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(settled).toBe(0);
    } finally {
      releaseLock();
      await holder;
    }

    await expect(Promise.all(grants)).resolves.toEqual([
      { apiKeyId: keyA, orgId: regionId },
      { apiKeyId: keyA, orgId: regionId },
      { apiKeyId: keyB, orgId: regionId },
    ]);
    const roleRows = await db
      .select({ id: schema.roles.id })
      .from(schema.roles)
      .where(eq(schema.roles.name, "act_for_users"));
    expect(roleRows).toHaveLength(1);
    expect(await actForGrants(keyA)).toEqual([{ orgId: regionId }]);
    expect(await actForGrants(keyB)).toEqual([{ orgId: regionId }]);
  });

  it("refuses a grant on an inactive org, leaving no grant", async () => {
    await mockAuthWithSession(await createNationAdminSession());
    const apiKeyId = await createKey();
    const [inactive] = await db
      .insert(schema.orgs)
      .values({
        name: `Act-for inactive region ${uniqueId()}`,
        orgType: "region",
        parentId: F3_NATION_ORG_ID,
        isActive: false,
      })
      .returning({ id: schema.orgs.id });
    createdOrgIds.push(inactive!.id);

    await expect(
      createTestClient().apiKey.grantActForUsers({
        id: apiKeyId,
        orgId: inactive!.id,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await actForGrants(apiKeyId)).toEqual([]);
  });

  it("returns NOT_FOUND for a missing key or org", async () => {
    await mockAuthWithSession(await createNationAdminSession());
    const client = createTestClient();
    const apiKeyId = await createKey();

    await expect(
      client.apiKey.grantActForUsers({
        id: 2_000_000_000,
        orgId: F3_NATION_ORG_ID,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      client.apiKey.grantActForUsers({ id: apiKeyId, orgId: 2_000_000_000 }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await actForGrants(apiKeyId)).toEqual([]);
  });
});
