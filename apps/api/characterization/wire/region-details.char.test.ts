import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db, getOrCreateF3NationOrg, uniqueId } from "@acme/api/testing";
import { eq, schema } from "@acme/db";

import type { FixtureApiKey } from "../fixtures/api-keys";
import { createApiKey } from "../fixtures/api-keys";
import type { FixtureUser } from "../fixtures/users";
import { createFixtureUser } from "../fixtures/users";
import { req, target } from "../transport";

/**
 * The region id arrives as text in the URL and the acting user in a header, so
 * only a real request shows that the endpoint accepts both.
 *
 * Needs fixtures the server can see, so it runs in-process and on the CI
 * bundle leg (CHAR_TEST_SHARED_DB=1), never against Staging.
 */
describe.runIf(target.sharesDatabase)("region details over REST", () => {
  const undo: (() => Promise<unknown>)[] = [];
  let regionId: number;
  let apiKey: FixtureApiKey;
  let admin: FixtureUser;

  beforeAll(async () => {
    const nation = await getOrCreateF3NationOrg();
    const [region] = await db
      .insert(schema.orgs)
      .values({
        name: `Region details ${uniqueId()}`,
        orgType: "region",
        parentId: nation.id,
        isActive: true,
      })
      .returning({ id: schema.orgs.id });
    regionId = region!.id;
    undo.push(() => db.delete(schema.orgs).where(eq(schema.orgs.id, regionId)));

    admin = await createFixtureUser({
      roles: [{ orgId: regionId, roleName: "admin" }],
    });
    undo.push(admin.cleanup);

    let [role] = await db
      .select({ id: schema.roles.id })
      .from(schema.roles)
      .where(eq(schema.roles.name, "act_for_users"));
    if (!role) {
      [role] = await db
        .insert(schema.roles)
        .values({ name: "act_for_users" })
        .returning({ id: schema.roles.id });
      undo.push(() =>
        db.delete(schema.roles).where(eq(schema.roles.id, role!.id)),
      );
    }
    apiKey = await createApiKey();
    undo.push(apiKey.cleanup);
    await db.insert(schema.rolesXApiKeysXOrg).values({
      roleId: role!.id,
      apiKeyId: apiKey.apiKeyId,
      orgId: nation.id,
    });
  });

  afterAll(async () => {
    for (const fn of undo.reverse()) await fn();
  });

  it("saves a region named in the URL on behalf of its admin", async () => {
    const res = await target.invoke(
      req(`/v1/org/region/${regionId}`, {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${apiKey.key}`,
          client: "characterization",
          "acting-user-id": String(admin.userId),
          "content-type": "application/json",
          "x-forwarded-for": "10.99.1.1",
        },
        body: JSON.stringify({
          description: "Saved over REST",
          admins: {
            managedUserIds: [admin.userId],
            adminUserIds: [admin.userId],
          },
        }),
      }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      org: { id: regionId, description: "Saved over REST" },
      adminUserIds: [admin.userId],
    });
    const [stored] = await db
      .select({ description: schema.orgs.description })
      .from(schema.orgs)
      .where(eq(schema.orgs.id, regionId));
    expect(stored?.description).toBe("Saved over REST");
  });
  it("makes a member of the connected workspace the first admin of a region named in the URL", async () => {
    const [region] = await db
      .insert(schema.orgs)
      .values({
        name: `First admin ${uniqueId()}`,
        orgType: "region",
        parentId: (await getOrCreateF3NationOrg()).id,
        isActive: true,
      })
      .returning({ id: schema.orgs.id });
    const id = region!.id;
    undo.push(() => db.delete(schema.orgs).where(eq(schema.orgs.id, id)));
    const teamId = `T${uniqueId()}`;
    const [space] = await db
      .insert(schema.slackSpaces)
      .values({ teamId })
      .returning({ id: schema.slackSpaces.id });
    undo.push(() =>
      db
        .delete(schema.slackSpaces)
        .where(eq(schema.slackSpaces.teamId, teamId)),
    );
    await db
      .insert(schema.orgsXSlackSpaces)
      .values({ orgId: id, slackSpaceId: space!.id });
    undo.push(() =>
      db
        .delete(schema.orgsXSlackSpaces)
        .where(eq(schema.orgsXSlackSpaces.orgId, id)),
    );
    const member = await createFixtureUser({ roles: [] });
    undo.push(member.cleanup);
    await db.insert(schema.slackUsers).values({
      slackId: `U${uniqueId()}`,
      slackTeamId: teamId,
      userId: member.userId,
      userName: "Synthetic member",
      email: `first-admin-${uniqueId()}@example.com`,
      isAdmin: false,
      isOwner: false,
      isBot: false,
    });
    undo.push(() =>
      db
        .delete(schema.slackUsers)
        .where(eq(schema.slackUsers.slackTeamId, teamId)),
    );
    undo.push(() =>
      db
        .delete(schema.rolesXUsersXOrg)
        .where(eq(schema.rolesXUsersXOrg.orgId, id)),
    );

    const res = await target.invoke(
      req(`/v1/org/region/${id}/first-admin`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey.key}`,
          client: "characterization",
          "acting-user-id": String(member.userId),
          "content-type": "application/json",
          "x-forwarded-for": "10.99.1.2",
        },
        body: "{}",
      }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ adminUserIds: [member.userId] });
    const stored = await db
      .select({ userId: schema.rolesXUsersXOrg.userId })
      .from(schema.rolesXUsersXOrg)
      .where(eq(schema.rolesXUsersXOrg.orgId, id));
    expect(stored).toEqual([{ userId: member.userId }]);
  });
});
