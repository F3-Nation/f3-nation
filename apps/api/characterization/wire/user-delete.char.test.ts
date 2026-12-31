import { describe, expect, it, onTestFinished } from "vitest";

import { db } from "@acme/api/testing";
import { eq, schema } from "@acme/db";

import { sessionCookie } from "../fixtures/cookies";
import { createFixtureUser } from "../fixtures/users";
import { rpcResponse } from "../rpc-client";
import { req, target } from "../transport";

describe.runIf(target.inProcess)("user deletion ids", () => {
  const deleteOverRest = (id: string, cookie: string) =>
    target.invoke(
      req(`/v1/user/delete/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: {
          client: "characterization",
          cookie,
          "x-forwarded-for": "10.96.1.1",
        },
      }),
    );

  const userRows = (id: number) =>
    db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.id, id));

  it("deletes by a digits-only REST path or a numeric RPC input, and by no other spelling", async () => {
    // user.delete looks the nation up by this exact name, which the seeded
    // nation doesn't have.
    const [nation] = await db
      .insert(schema.orgs)
      .values({ name: "F3 Nation", orgType: "nation", isActive: true })
      .returning({ id: schema.orgs.id });
    if (!nation) throw new Error("failed to insert fixture nation");
    onTestFinished(async () => {
      await db.delete(schema.orgs).where(eq(schema.orgs.id, nation.id));
    });
    const cookie = await sessionCookie({
      roles: [{ orgId: nation.id, orgName: "F3 Nation", roleName: "admin" }],
    });
    const restUser = await createFixtureUser();
    onTestFinished(restUser.cleanup);
    const rpcUser = await createFixtureUser();
    onTestFinished(rpcUser.cleanup);

    for (const id of [
      `${restUser.userId}.0`,
      `${restUser.userId}.0000000000000001`,
      `${restUser.userId}e0`,
      ` ${restUser.userId}`,
    ]) {
      const res = await deleteOverRest(id, cookie);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(await userRows(restUser.userId)).toHaveLength(1);

    const rest = await deleteOverRest(`${restUser.userId}`, cookie);
    expect(rest.status).toBe(200);
    expect(await rest.json()).toEqual({ userId: restUser.userId });
    expect(await userRows(restUser.userId)).toHaveLength(0);

    const rpc = await rpcResponse(
      (client) => client.user.delete({ id: rpcUser.userId }),
      { cookie, "x-forwarded-for": "10.96.1.2" },
    );
    expect(rpc.status).toBe(200);
    expect(await rpc.json()).toEqual({ json: { userId: rpcUser.userId } });
    expect(await userRows(rpcUser.userId)).toHaveLength(0);
  });
});
