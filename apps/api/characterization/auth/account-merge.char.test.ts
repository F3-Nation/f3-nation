import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { db, getOrCreateF3NationOrg } from "@acme/api/testing";
import { eq, schema } from "@acme/db";
import { F3_NATION_ORG_ID } from "@acme/shared/app/constants";

import { sessionCookie } from "../fixtures/cookies";
import { signFixtureJwt } from "../fixtures/jwt";
import type { FixtureUser } from "../fixtures/users";
import { createFixtureUser } from "../fixtures/users";
import { req, target } from "../transport";
import { expectUnauthorized } from "./verdict";

/**
 * Which credential a direct account merge is recorded with. The unit tests mock
 * the session, so only real requests show it.
 */
describe.runIf(target.inProcess)("the admin a merge is recorded with", () => {
  let cookieAdmin: FixtureUser;
  let tokenAdmin: FixtureUser;
  let kept: FixtureUser;
  let old: FixtureUser;
  let nationName: string;

  const renameNation = (name: string) =>
    db
      .update(schema.orgs)
      .set({ name })
      .where(eq(schema.orgs.id, F3_NATION_ORG_ID));

  beforeEach(async () => {
    // A token's roles come from the database, and only an admin of an org with
    // this name is a nation admin. The seed names it something else.
    const nation = await getOrCreateF3NationOrg();
    nationName = nation.name!;
    await renameNation("F3 Nation");
    const roles = [{ roleName: "admin" as const }];
    cookieAdmin = await createFixtureUser({ roles });
    tokenAdmin = await createFixtureUser({ roles });
    kept = await createFixtureUser();
    old = await createFixtureUser();
  });

  afterEach(async () => {
    await renameNation(nationName);
    await db
      .delete(schema.retiredEmails)
      .where(eq(schema.retiredEmails.email, old.email));
    for (const user of [cookieAdmin, tokenAdmin, kept, old])
      await user.cleanup();
  });

  const cookie = () =>
    sessionCookie({
      id: String(cookieAdmin.userId),
      roles: [
        { orgId: F3_NATION_ORG_ID, orgName: "F3 Nation", roleName: "admin" },
      ],
    });
  const token = async () =>
    `Bearer ${await signFixtureJwt({ sub: tokenAdmin.userId })}`;

  const merge = (headers: Record<string, string>) =>
    target.invoke(
      req("/v1/account-merge/admin-direct-merge", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "10.68.1.1",
          ...headers,
        },
        body: JSON.stringify({
          keptEmail: kept.email,
          oldEmails: [old.email],
          reason: "test",
          commit: true,
        }),
      }),
    );
  const recordedAdmins = async () =>
    (
      await db
        .select({
          adminId: schema.accountMergeRequestEmails.overrideByUserId,
        })
        .from(schema.accountMergeRequestEmails)
        .where(eq(schema.accountMergeRequestEmails.oldEmail, old.email))
    ).map((row) => row.adminId);

  it("is the cookie's user beside an invalid token", async () => {
    const res = await merge({
      cookie: await cookie(),
      authorization: "Bearer not-a-real-token",
    });
    expect(res.status).toBe(200);
    expect(await recordedAdmins()).toEqual([cookieAdmin.userId]);
  });

  it("is the cookie's user beside another admin's token", async () => {
    const res = await merge({
      cookie: await cookie(),
      authorization: await token(),
    });
    expect(res.status).toBe(200);
    expect(await recordedAdmins()).toEqual([cookieAdmin.userId]);
  });

  it("is the token's user without a cookie", async () => {
    const res = await merge({ authorization: await token() });
    expect(res.status).toBe(200);
    expect(await recordedAdmins()).toEqual([tokenAdmin.userId]);
  });

  it("is nobody for a cookie whose user isn't an admin, beside an admin's token", async () => {
    const res = await merge({
      cookie: await sessionCookie({ id: String(kept.userId) }),
      authorization: await token(),
    });
    await expectUnauthorized(res);
    expect(await recordedAdmins()).toEqual([]);
  });
});
