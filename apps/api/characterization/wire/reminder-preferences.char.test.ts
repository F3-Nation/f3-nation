import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db, getOrCreateF3NationOrg } from "@acme/api/testing";
import { eq } from "@acme/db";
import { userPreferences } from "@acme/db/schema/schema";

import type { FixtureApiKey } from "../fixtures/api-keys";
import { createApiKey } from "../fixtures/api-keys";
import { sessionCookie } from "../fixtures/cookies";
import type { FixtureUser } from "../fixtures/users";
import { createFixtureUser } from "../fixtures/users";
import { req, target } from "../transport";

/**
 * Path parameters reach these endpoints as strings, which only a real Request shows: the in-process RPC client already
 * passes numbers.
 */
describe.runIf(target.sharesDatabase)("preferences over REST", () => {
  let member: FixtureUser;
  let apiKey: FixtureApiKey;

  beforeAll(async () => {
    const nation = await getOrCreateF3NationOrg();
    member = await createFixtureUser();
    apiKey = await createApiKey({
      roles: [{ orgId: nation.id, roleName: "admin" }],
    });
  });

  afterAll(async () => {
    await apiKey.cleanup();
    // Deletes the member's preferences too.
    await member.cleanup();
  });

  const readAsKey = (userId: number | string) =>
    target.invoke(
      req(`/v1/reminder/preferences/${userId}`, {
        headers: {
          authorization: `Bearer ${apiKey.key}`,
          client: "characterization",
          "x-forwarded-for": "10.89.0.1",
        },
      }),
    );

  it("reads a member's preferences by the id in the path", async () => {
    const res = await readAsKey(member.userId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      userId: member.userId,
      preferences: { home_region_nudge: true },
    });
  });

  it("rejects an id that isn't a number", async () => {
    const res = await readAsKey("abc");
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "BAD_REQUEST",
      data: { issues: [{ path: ["userId"] }] },
    });
  });

  it("saves the preference named in the path from the body's value", async () => {
    const res = await target.invoke(
      req("/v1/me/preferences/home_region_nudge", {
        method: "PUT",
        headers: {
          cookie: await sessionCookie({ id: String(member.userId) }),
          client: "characterization",
          "content-type": "application/json",
          "x-forwarded-for": "10.89.0.2",
        },
        body: JSON.stringify({ value: false }),
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      preferences: { home_region_nudge: false },
    });
    expect(
      await db
        .select({ key: userPreferences.key, value: userPreferences.value })
        .from(userPreferences)
        .where(eq(userPreferences.userId, member.userId)),
    ).toEqual([{ key: "home_region_nudge", value: false }]);
  });
});
