import { vi } from "vitest";

const mockLimit = vi.hoisted(() => vi.fn());

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: mockLimit };
  }),
}));

import { eq, schema } from "@acme/db";
import { F3_NATION_ORG_ID } from "@acme/shared/app/constants";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";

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
import * as logger from "../logger";

describe("granting the achievement awards role", () => {
  const createdKeyIds: number[] = [];
  const createdUserIds: number[] = [];
  let regionId: number;

  const createKey = async () => {
    const [owner] = await db
      .insert(schema.users)
      .values({ email: `awards-grant-${uniqueId()}@example.com` })
      .returning({ id: schema.users.id });
    if (!owner) throw new Error("owner insert failed");
    createdUserIds.push(owner.id);
    const [key] = await db
      .insert(schema.apiKeys)
      .values({
        name: "awards grant test",
        ownerId: owner.id,
        key: `awards-${uniqueId()}`,
      })
      .returning({ id: schema.apiKeys.id });
    if (!key) throw new Error("key insert failed");
    createdKeyIds.push(key.id);
    return key.id;
  };

  /** Every grant the key holds, by role name and org. */
  const grants = (apiKeyId: number) =>
    db
      .select({
        roleName: schema.roles.name,
        orgId: schema.rolesXApiKeysXOrg.orgId,
      })
      .from(schema.rolesXApiKeysXOrg)
      .innerJoin(
        schema.roles,
        eq(schema.roles.id, schema.rolesXApiKeysXOrg.roleId),
      )
      .where(eq(schema.rolesXApiKeysXOrg.apiKeyId, apiKeyId));

  const awardsRoleRows = () =>
    db
      .select({ id: schema.roles.id })
      .from(schema.roles)
      .where(eq(schema.roles.name, "achievement_awards"));

  /** Removes the role's row and its grants, as before its first use. */
  const removeAwardsRole = async () => {
    for (const { id } of await awardsRoleRows()) {
      await db
        .delete(schema.rolesXApiKeysXOrg)
        .where(eq(schema.rolesXApiKeysXOrg.roleId, id));
      await db.delete(schema.roles).where(eq(schema.roles.id, id));
    }
  };

  const awardsGrant = {
    roleName: "achievement_awards" as const,
    orgId: F3_NATION_ORG_ID,
  };

  beforeAll(async () => {
    await getOrCreateRoles();
    const [region] = await db
      .insert(schema.orgs)
      .values({
        name: `Awards grant region ${uniqueId()}`,
        orgType: "region",
        parentId: F3_NATION_ORG_ID,
        isActive: true,
      })
      .returning({ id: schema.orgs.id });
    if (!region) throw new Error("region insert failed");
    regionId = region.id;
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
    await cleanup.org(regionId);
  });

  it("lets a nation admin grant it once and revoke it, leaving the key's other roles", async () => {
    await mockAuthWithSession(await createNationAdminSession());
    const id = await createKey();
    const input = { id, orgId: F3_NATION_ORG_ID };
    const client = createTestClient();

    await expect(client.apiKey.revokeAchievementAwards(input)).resolves.toEqual(
      { apiKeyId: id, orgId: F3_NATION_ORG_ID, removed: false },
    );
    await client.apiKey.grantStravaCredentials(input);
    for (let i = 0; i < 2; i++) {
      await expect(
        client.apiKey.grantAchievementAwards(input),
      ).resolves.toEqual({ apiKeyId: id, orgId: F3_NATION_ORG_ID });
    }
    const stravaGrant = { ...awardsGrant, roleName: "strava_credentials" };
    const held = await grants(id);
    expect(held).toHaveLength(2);
    expect(held).toEqual(expect.arrayContaining([awardsGrant, stravaGrant]));

    await expect(client.apiKey.revokeAchievementAwards(input)).resolves.toEqual(
      { apiKeyId: id, orgId: F3_NATION_ORG_ID, removed: true },
    );
    expect(await grants(id)).toEqual([stravaGrant]);
  });

  it("lets a nation admin create a key that holds only this role", async () => {
    await mockAuthWithSession(await createNationAdminSession());
    await removeAwardsRole();
    const info = vi.spyOn(logger, "logInfo");
    onTestFinished(() => info.mockRestore());

    const key = await createTestClient().apiKey.create({
      name: "award job",
      roles: [awardsGrant],
    });
    createdKeyIds.push(key.id);

    expect(await grants(key.id)).toEqual([awardsGrant]);
    expect(info).toHaveBeenCalledWith(
      "api.api_key.achievement_awards_granted",
      { apiKeyId: key.id, orgId: F3_NATION_ORG_ID },
    );
  });

  it("logs only the award role when a key is created with other roles too", async () => {
    await mockAuthWithSession(await createNationAdminSession());
    const info = vi.spyOn(logger, "logInfo");
    onTestFinished(() => info.mockRestore());

    const key = await createTestClient().apiKey.create({
      name: "award job and editor",
      roles: [awardsGrant, { orgId: regionId, roleName: "editor" }],
    });
    createdKeyIds.push(key.id);

    expect(
      info.mock.calls.filter(
        ([event]) => event === "api.api_key.achievement_awards_granted",
      ),
    ).toEqual([
      [
        "api.api_key.achievement_awards_granted",
        { apiKeyId: key.id, orgId: F3_NATION_ORG_ID },
      ],
    ]);
  });

  it("refuses to create a key with it on a region, or for a region admin", async () => {
    const name = `refused ${uniqueId()}`;
    const create = (orgId: number) =>
      createTestClient().apiKey.create({
        name,
        roles: [{ orgId, roleName: "achievement_awards" }],
      });
    const session = await createNationAdminSession();
    await mockAuthWithSession(session);
    await expect(create(regionId)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });

    const roles = [
      { orgId: regionId, orgName: "Region", roleName: "admin" as const },
    ];
    await mockAuthWithSession({
      ...session,
      roles,
      user: { ...session.user, roles },
    });
    await expect(create(F3_NATION_ORG_ID)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(create(regionId)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(
      await db
        .select()
        .from(schema.apiKeys)
        .where(eq(schema.apiKeys.name, name)),
    ).toEqual([]);
  });

  it("creates the role's one row when two first grants arrive together", async () => {
    await mockAuthWithSession(await createNationAdminSession());
    const ids = [await createKey(), await createKey()];
    await removeAwardsRole();

    await Promise.all(
      ids.map((id) =>
        createTestClient().apiKey.grantAchievementAwards({
          id,
          orgId: F3_NATION_ORG_ID,
        }),
      ),
    );

    expect(await awardsRoleRows()).toHaveLength(1);
    for (const id of ids) expect(await grants(id)).toEqual([awardsGrant]);
  });

  it("refuses the role on a region", async () => {
    await mockAuthWithSession(await createNationAdminSession());
    const id = await createKey();
    const client = createTestClient();

    await expect(
      client.apiKey.grantAchievementAwards({ id, orgId: regionId }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      client.apiKey.revokeAchievementAwards({ id, orgId: regionId }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await grants(id)).toEqual([]);
  });

  it("returns NOT_FOUND for a missing key", async () => {
    await mockAuthWithSession(await createNationAdminSession());

    await expect(
      createTestClient().apiKey.grantAchievementAwards({
        id: 2147483000,
        orgId: F3_NATION_ORG_ID,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("refuses a region admin and leaves the grant alone", async () => {
    const id = await createKey();
    const ungranted = await createKey();
    await mockAuthWithSession(await createNationAdminSession());
    await createTestClient().apiKey.grantAchievementAwards({
      id,
      orgId: F3_NATION_ORG_ID,
    });

    const session = await createAdminSession();
    const roles = [
      { orgId: regionId, orgName: "Region", roleName: "admin" as const },
    ];
    await mockAuthWithSession({
      ...session,
      roles,
      user: { ...session.user, roles },
    });
    const client = createTestClient();
    await expect(
      client.apiKey.revokeAchievementAwards({ id, orgId: F3_NATION_ORG_ID }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(
      client.apiKey.grantAchievementAwards({
        id: ungranted,
        orgId: F3_NATION_ORG_ID,
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(await grants(id)).toEqual([awardsGrant]);
    expect(await grants(ungranted)).toEqual([]);
  });

  it("refuses an API key, even one with admin on F3 Nation", async () => {
    const id = await createKey();
    const granted = await createKey();
    await mockAuthWithSession(await createNationAdminSession());
    await createTestClient().apiKey.grantAchievementAwards({
      id: granted,
      orgId: F3_NATION_ORG_ID,
    });
    await mockAuthWithSession({
      ...(await createNationAdminSession()),
      apiKey: { id: 1 },
    } as never);

    await expect(
      createTestClient().apiKey.grantAchievementAwards({
        id,
        orgId: F3_NATION_ORG_ID,
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(
      createTestClient().apiKey.revokeAchievementAwards({
        id: granted,
        orgId: F3_NATION_ORG_ID,
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(await grants(id)).toEqual([]);
    expect(await grants(granted)).toEqual([awardsGrant]);
  });

  it("can't be given to a person, even by a nation admin", async () => {
    await mockAuthWithSession(await createNationAdminSession());
    const [user] = await db
      .insert(schema.users)
      .values({ email: `awards-person-${uniqueId()}@example.com` })
      .returning({ id: schema.users.id });
    onTestFinished(() => cleanup.user(user!.id));

    await expect(
      createTestClient().user.crupdate({
        id: user!.id,
        roles: [{ orgId: F3_NATION_ORG_ID, roleName: "achievement_awards" }],
      }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "The achievement_awards role can only be given to an API key",
    });
    expect(
      await db
        .select()
        .from(schema.rolesXUsersXOrg)
        .where(eq(schema.rolesXUsersXOrg.userId, user!.id)),
    ).toEqual([]);
  });
});
