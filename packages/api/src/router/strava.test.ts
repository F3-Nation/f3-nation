import { createRouterClient, ORPCError } from "@orpc/server";
import { vi } from "vitest";

const mockLimit = vi.hoisted(() => vi.fn());

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: mockLimit };
  }),
}));

import type { Session } from "@acme/auth";
import { and, eq, schema } from "@acme/db";
import { F3_NATION_ORG_ID } from "@acme/shared/app/constants";
import { Client, Header } from "@acme/shared/common/enums";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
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
import { router } from "../index";
import * as logger from "../logger";
import * as stravaCredentials from "../lib/strava-credentials";

const sessionWithStrava = (orgId: number, apiKey: boolean): Session => {
  const roles = [
    { orgId, orgName: `org ${orgId}`, roleName: "strava_credentials" as const },
  ];
  return {
    ...(apiKey ? { apiKey: { id: 1 } } : {}),
    id: 6161,
    email: "strava-key@example.com",
    user: {
      id: "6161",
      email: "strava-key@example.com",
      name: "Strava Key",
      roles,
    },
    roles,
    expires: new Date(Date.now() + 60_000).toISOString(),
  } as Session;
};

describe("Strava connection endpoints", () => {
  let regionId: number;
  const createdOrgIds: number[] = [];

  beforeAll(async () => {
    await getOrCreateRoles();
    const [region] = await db
      .insert(schema.orgs)
      .values({
        name: `Strava region ${uniqueId()}`,
        orgType: "region",
        parentId: F3_NATION_ORG_ID,
        isActive: true,
      })
      .returning({ id: schema.orgs.id });
    if (!region) throw new Error("region insert failed");
    regionId = region.id;
    createdOrgIds.push(regionId);
  });

  beforeEach(() => {
    mockLimit.mockResolvedValue({
      success: true,
      limit: 10,
      remaining: 9,
      reset: Date.now() + 60000,
    });
    vi.spyOn(stravaCredentials, "readStravaConfig").mockReturnValue({
      clientId: "synthetic-id",
      clientSecret: "synthetic-secret",
    });
    vi.spyOn(
      stravaCredentials,
      "saveStravaConnectionFromCode",
    ).mockResolvedValue();
    vi.spyOn(stravaCredentials, "getStravaAccessToken").mockResolvedValue(
      "synthetic-access",
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    for (const id of createdOrgIds) await cleanup.org(id);
  });

  it("refuses a caller with no Strava role", async () => {
    await mockAuthWithSession(await createAdminSession());
    await expect(
      createTestClient().strava.saveConnection({ userId: 1, code: "c" }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("refuses a signed-in person who holds the role", async () => {
    await mockAuthWithSession(sessionWithStrava(F3_NATION_ORG_ID, false));
    await expect(
      createTestClient().strava.saveConnection({ userId: 1, code: "c" }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it.each(["save", "token"] as const)(
    "refuses a key whose role is on a region (%s)",
    async (endpoint) => {
      await mockAuthWithSession(sessionWithStrava(regionId, true));
      const client = createTestClient();
      const call =
        endpoint === "save"
          ? client.strava.saveConnection({ userId: 1, code: "c" })
          : client.strava.accessToken({ userId: 1 });
      await expect(call).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(
        stravaCredentials.saveStravaConnectionFromCode,
      ).not.toHaveBeenCalled();
      expect(stravaCredentials.getStravaAccessToken).not.toHaveBeenCalled();
    },
  );

  it("refuses a call made for another user", async () => {
    await mockAuthWithSession({
      ...sessionWithStrava(F3_NATION_ORG_ID, true),
      delegation: { apiKeyId: 1, scopeOrgIds: [F3_NATION_ORG_ID] },
    });
    await expect(
      createTestClient().strava.saveConnection({ userId: 1, code: "c" }),
    ).rejects.toMatchObject({ code: "ACTING_USER_NOT_ALLOWED" });
  });

  it("stores a connection for a nation key and returns no token", async () => {
    await mockAuthWithSession(sessionWithStrava(F3_NATION_ORG_ID, true));
    await expect(
      createTestClient().strava.saveConnection({
        userId: 12,
        code: "auth-code",
      }),
    ).resolves.toEqual({ userId: 12 });
    expect(stravaCredentials.saveStravaConnectionFromCode).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 12, code: "auth-code" }),
    );
  });

  it("returns only the access token a nation key asked for", async () => {
    await mockAuthWithSession(sessionWithStrava(F3_NATION_ORG_ID, true));
    await expect(
      createTestClient().strava.accessToken({ userId: 12 }),
    ).resolves.toEqual({ accessToken: "synthetic-access" });
  });

  it("fails closed when Strava is not configured", async () => {
    vi.spyOn(stravaCredentials, "readStravaConfig").mockImplementation(() => {
      throw new ORPCError("INTERNAL_SERVER_ERROR", {
        message: "strava_not_configured",
      });
    });
    await mockAuthWithSession(sessionWithStrava(F3_NATION_ORG_ID, true));
    await expect(
      createTestClient().strava.saveConnection({ userId: 12, code: "c" }),
    ).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "strava_not_configured",
    });
  });

  it("does not echo a provider failure body", async () => {
    vi.spyOn(
      stravaCredentials,
      "saveStravaConnectionFromCode",
    ).mockRejectedValue(
      new ORPCError("BAD_GATEWAY", { message: "strava_provider_failed" }),
    );
    await mockAuthWithSession(sessionWithStrava(F3_NATION_ORG_ID, true));
    await expect(
      createTestClient().strava.saveConnection({
        userId: 12,
        code: "synthetic-secret-code",
      }),
    ).rejects.toMatchObject({
      code: "BAD_GATEWAY",
      message: "strava_provider_failed",
    });
  });

  it("wraps an unexpected failure and leaves the code out of the log", async () => {
    vi.spyOn(
      stravaCredentials,
      "saveStravaConnectionFromCode",
    ).mockRejectedValue(new Error("synthetic-secret-boom"));
    const errorLog = vi.spyOn(logger, "logError");
    await mockAuthWithSession(sessionWithStrava(F3_NATION_ORG_ID, true));

    await expect(
      createTestClient().strava.saveConnection({
        userId: 12,
        code: "synthetic-secret-code",
      }),
    ).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "Strava credential storage failed",
    });
    const logged = JSON.stringify(errorLog.mock.calls);
    expect(logged).not.toContain("synthetic-secret-boom");
    expect(logged).not.toContain("synthetic-secret-code");
  });

  it("exchanges the code with the client the router just read", async () => {
    const exchange = vi
      .spyOn(stravaCredentials, "exchangeStravaCode")
      .mockResolvedValue({
        accessToken: "synthetic-access",
        refreshToken: "synthetic-refresh",
        expiresAt: 400,
        athleteId: 35,
      });
    vi.spyOn(
      stravaCredentials,
      "saveStravaConnectionFromCode",
    ).mockImplementation(async ({ exchange: exchangeCode, code }) => {
      await exchangeCode(code);
    });
    await mockAuthWithSession(sessionWithStrava(F3_NATION_ORG_ID, true));

    await expect(
      createTestClient().strava.saveConnection({
        userId: 12,
        code: "auth-code",
      }),
    ).resolves.toEqual({ userId: 12 });
    expect(exchange).toHaveBeenCalledWith("auth-code", {
      clientId: "synthetic-id",
      clientSecret: "synthetic-secret",
    });
  });

  it("refreshes through the client the router just read", async () => {
    const refresh = vi
      .spyOn(stravaCredentials, "refreshStravaToken")
      .mockResolvedValue({
        accessToken: "synthetic-rotated-access",
        refreshToken: "synthetic-rotated-refresh",
        expiresAt: 500,
      });
    vi.spyOn(stravaCredentials, "getStravaAccessToken").mockImplementation(
      async ({ refresh: refreshToken }) => {
        const bundle = await refreshToken("synthetic-refresh-old");
        return bundle.accessToken;
      },
    );
    await mockAuthWithSession(sessionWithStrava(F3_NATION_ORG_ID, true));

    await expect(
      createTestClient().strava.accessToken({ userId: 12 }),
    ).resolves.toEqual({ accessToken: "synthetic-rotated-access" });
    expect(refresh).toHaveBeenCalledWith("synthetic-refresh-old", {
      clientId: "synthetic-id",
      clientSecret: "synthetic-secret",
    });
  });

  it("accepts a bearer key that holds the Strava role next to admin", async () => {
    const [owner] = await db
      .insert(schema.users)
      .values({ email: `strava-bearer-${uniqueId()}@example.com` })
      .returning({ id: schema.users.id });
    if (!owner) throw new Error("owner insert failed");
    const rawKey = `strava-bearer-${uniqueId()}`;
    const [key] = await db
      .insert(schema.apiKeys)
      .values({ name: "strava bearer", ownerId: owner.id, key: rawKey })
      .returning({ id: schema.apiKeys.id });
    if (!key) throw new Error("key insert failed");
    try {
      const [adminRole] = await db
        .select({ id: schema.roles.id })
        .from(schema.roles)
        .where(eq(schema.roles.name, "admin"))
        .limit(1);
      if (!adminRole) throw new Error("admin role missing");
      await db.insert(schema.rolesXApiKeysXOrg).values({
        apiKeyId: key.id,
        roleId: adminRole.id,
        orgId: F3_NATION_ORG_ID,
      });
      await mockAuthWithSession(await createNationAdminSession());
      await createTestClient().apiKey.grantStravaCredentials({
        id: key.id,
        orgId: F3_NATION_ORG_ID,
      });

      await mockAuthWithSession(null);
      const client = createRouterClient(router, {
        context: () => ({
          reqHeaders: new Headers({
            [Header.Client]: Client.ORPC,
            [Header.Authorization]: `Bearer ${rawKey}`,
          }),
        }),
      });
      await expect(
        client.strava.saveConnection({ userId: 12, code: "c" }),
      ).resolves.toEqual({ userId: 12 });
    } finally {
      await cleanup.apiKey(key.id);
      await cleanup.user(owner.id);
    }
  });

  /**
   * A real key with `grants` on F3 Nation or the test region, plus the Strava
   * grant on F3 Nation made through the endpoint, and a client that sends it
   * as a bearer token. Runs `use`, then removes the key and its owner.
   */
  const withStravaBearerKey = async (
    grants: { roleName: "admin" | "editor"; orgId: number }[],
    use: (client: ReturnType<typeof bearerClient>) => Promise<void>,
  ) => {
    const [owner] = await db
      .insert(schema.users)
      .values({ email: `strava-bearer-${uniqueId()}@example.com` })
      .returning({ id: schema.users.id });
    if (!owner) throw new Error("owner insert failed");
    const rawKey = `strava-bearer-${uniqueId()}`;
    const [key] = await db
      .insert(schema.apiKeys)
      .values({ name: "strava bearer", ownerId: owner.id, key: rawKey })
      .returning({ id: schema.apiKeys.id });
    if (!key) throw new Error("key insert failed");
    try {
      for (const grant of grants) {
        const [role] = await db
          .select({ id: schema.roles.id })
          .from(schema.roles)
          .where(eq(schema.roles.name, grant.roleName))
          .limit(1);
        if (!role) throw new Error(`${grant.roleName} role missing`);
        await db.insert(schema.rolesXApiKeysXOrg).values({
          apiKeyId: key.id,
          roleId: role.id,
          orgId: grant.orgId,
        });
      }
      await mockAuthWithSession(await createNationAdminSession());
      await createTestClient().apiKey.grantStravaCredentials({
        id: key.id,
        orgId: F3_NATION_ORG_ID,
      });
      await mockAuthWithSession(null);
      await use(bearerClient(rawKey));
    } finally {
      await cleanup.apiKey(key.id);
      await cleanup.user(owner.id);
    }
  };

  const bearerClient = (rawKey: string) =>
    createRouterClient(router, {
      context: () => ({
        reqHeaders: new Headers({
          [Header.Client]: Client.ORPC,
          [Header.Authorization]: `Bearer ${rawKey}`,
        }),
      }),
    });

  it("lets a key with only the Strava role reach Strava and nothing else", async () => {
    await withStravaBearerKey([], async (client) => {
      await expect(
        client.strava.saveConnection({ userId: 12, code: "c" }),
      ).resolves.toEqual({ userId: 12 });
      await expect(client.strava.accessToken({ userId: 12 })).resolves.toEqual({
        accessToken: "synthetic-access",
      });
      // protectedProcedure: the key's session has no `user`.
      await expect(client.eventTag.byId({ id: 1 })).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
      // editorProcedure: strava_credentials is not editor or admin.
      await expect(client.user.byId({ id: 1 })).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
    });
  });

  it("keeps a region editor key with the Strava role inside its region", async () => {
    await withStravaBearerKey(
      [{ roleName: "editor", orgId: regionId }],
      async (client) => {
        await expect(
          client.strava.accessToken({ userId: 12 }),
        ).resolves.toEqual({ accessToken: "synthetic-access" });

        const mine = await client.org.mine();
        expect(mine.orgs.map((org) => org.id)).toEqual([regionId]);

        const accessible = await client.org.accessible();
        expect(accessible.orgs.map((org) => org.id)).toEqual([regionId]);
      },
    );
  });
});

describe("granting the Strava role", () => {
  const createdKeyIds: number[] = [];
  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  let regionId: number;

  const createKey = async () => {
    const [owner] = await db
      .insert(schema.users)
      .values({ email: `strava-grant-${uniqueId()}@example.com` })
      .returning({ id: schema.users.id });
    if (!owner) throw new Error("owner insert failed");
    createdUserIds.push(owner.id);
    const [key] = await db
      .insert(schema.apiKeys)
      .values({
        name: "strava grant test",
        ownerId: owner.id,
        key: `strava-${uniqueId()}`,
      })
      .returning({ id: schema.apiKeys.id });
    if (!key) throw new Error("key insert failed");
    createdKeyIds.push(key.id);
    return key.id;
  };

  const grants = (apiKeyId: number) =>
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
          eq(schema.roles.name, "strava_credentials"),
        ),
      );

  beforeAll(async () => {
    await getOrCreateRoles();
    const [region] = await db
      .insert(schema.orgs)
      .values({
        name: `Strava grant region ${uniqueId()}`,
        orgType: "region",
        parentId: F3_NATION_ORG_ID,
        isActive: true,
      })
      .returning({ id: schema.orgs.id });
    if (!region) throw new Error("region insert failed");
    regionId = region.id;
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

  it("lets a nation admin grant and revoke the role on F3 Nation", async () => {
    await mockAuthWithSession(await createNationAdminSession());
    const apiKeyId = await createKey();
    const client = createTestClient();

    await expect(
      client.apiKey.revokeStravaCredentials({
        id: apiKeyId,
        orgId: F3_NATION_ORG_ID,
      }),
    ).resolves.toEqual({
      apiKeyId,
      orgId: F3_NATION_ORG_ID,
      removed: false,
    });
    await expect(
      client.apiKey.grantStravaCredentials({
        id: apiKeyId,
        orgId: F3_NATION_ORG_ID,
      }),
    ).resolves.toEqual({ apiKeyId, orgId: F3_NATION_ORG_ID });
    await expect(
      client.apiKey.grantStravaCredentials({
        id: apiKeyId,
        orgId: F3_NATION_ORG_ID,
      }),
    ).resolves.toEqual({ apiKeyId, orgId: F3_NATION_ORG_ID });
    expect(await grants(apiKeyId)).toEqual([{ orgId: F3_NATION_ORG_ID }]);

    const [adminRole] = await db
      .select({ id: schema.roles.id })
      .from(schema.roles)
      .where(eq(schema.roles.name, "admin"))
      .limit(1);
    if (!adminRole) throw new Error("admin role missing");
    await db.insert(schema.rolesXApiKeysXOrg).values({
      apiKeyId,
      roleId: adminRole.id,
      orgId: F3_NATION_ORG_ID,
    });

    await expect(
      client.apiKey.revokeStravaCredentials({
        id: apiKeyId,
        orgId: F3_NATION_ORG_ID,
      }),
    ).resolves.toEqual({ apiKeyId, orgId: F3_NATION_ORG_ID, removed: true });
    expect(await grants(apiKeyId)).toEqual([]);
    const [adminGrant] = await db
      .select({ roleId: schema.rolesXApiKeysXOrg.roleId })
      .from(schema.rolesXApiKeysXOrg)
      .where(
        and(
          eq(schema.rolesXApiKeysXOrg.apiKeyId, apiKeyId),
          eq(schema.rolesXApiKeysXOrg.roleId, adminRole.id),
          eq(schema.rolesXApiKeysXOrg.orgId, F3_NATION_ORG_ID),
        ),
      )
      .limit(1);
    expect(adminGrant).toEqual({ roleId: adminRole.id });
  });

  it("refuses the role on a region", async () => {
    await mockAuthWithSession(await createNationAdminSession());
    const apiKeyId = await createKey();
    const client = createTestClient();
    await expect(
      client.apiKey.grantStravaCredentials({
        id: apiKeyId,
        orgId: regionId,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      client.apiKey.revokeStravaCredentials({
        id: apiKeyId,
        orgId: regionId,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await grants(apiKeyId)).toEqual([]);
  });

  it("refuses a region admin", async () => {
    const apiKeyId = await createKey();
    await mockAuthWithSession(await createNationAdminSession());
    await createTestClient().apiKey.grantStravaCredentials({
      id: apiKeyId,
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
      client.apiKey.revokeStravaCredentials({
        id: apiKeyId,
        orgId: F3_NATION_ORG_ID,
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(
      client.apiKey.grantStravaCredentials({
        id: apiKeyId,
        orgId: F3_NATION_ORG_ID,
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(await grants(apiKeyId)).toEqual([{ orgId: F3_NATION_ORG_ID }]);
  });
});
