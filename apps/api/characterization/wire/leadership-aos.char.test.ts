import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db, getOrCreateF3NationOrg, uniqueId } from "@acme/api/testing";
import { eq, schema } from "@acme/db";

import { req, target } from "../transport";

// GET /v1/org-chart/leadership/aos takes regionIds as one query value or a
// repeated key; the router tests pass an array straight in, so only the REST
// wire shows how the query string decodes.
describe.runIf(target.sharesDatabase)("leadership AOs over REST", () => {
  const prefix = `Leadership AOs ${uniqueId()}`;
  const orgIds: number[] = [];
  const regions: { regionId: number; aoId: number }[] = [];
  let requestIndex = 0;

  const get = (query: URLSearchParams) =>
    target.invoke(
      req(`/v1/org-chart/leadership/aos?${query}`, {
        headers: {
          "x-forwarded-for": `10.97.0.${++requestIndex}`,
          client: "characterization",
        },
      }),
    );
  const regionIds = (...ids: (number | string)[]) => {
    const query = new URLSearchParams();
    for (const id of ids) query.append("regionIds", String(id));
    return query;
  };

  beforeAll(async () => {
    const nation = await getOrCreateF3NationOrg();
    for (const n of [1, 2]) {
      const [region] = await db
        .insert(schema.orgs)
        .values({
          name: `${prefix} region ${n}`,
          orgType: "region",
          parentId: nation.id,
          isActive: true,
        })
        .returning();
      orgIds.push(region!.id);
      const [ao] = await db
        .insert(schema.orgs)
        .values({
          name: `${prefix} AO ${n}`,
          orgType: "ao",
          parentId: region!.id,
          isActive: true,
        })
        .returning();
      orgIds.push(ao!.id);
      regions.push({ regionId: region!.id, aoId: ao!.id });
    }
  });

  afterAll(async () => {
    for (const id of [...orgIds].reverse())
      await db.delete(schema.orgs).where(eq(schema.orgs.id, id));
  });

  it("takes one region id", async () => {
    const result = await get(regionIds(regions[0]!.regionId));
    expect(result.status).toBe(200);
    const body = (await result.json()) as { orgs: { id: number }[] };
    expect(body.orgs.map((o) => o.id)).toEqual([regions[0]!.aoId]);
  });

  it("takes repeated region ids", async () => {
    const result = await get(
      regionIds(regions[0]!.regionId, regions[1]!.regionId),
    );
    expect(result.status).toBe(200);
    const body = (await result.json()) as { orgs: { id: number }[] };
    expect(body.orgs.map((o) => o.id).sort((a, b) => a - b)).toEqual(
      regions.map((r) => r.aoId).sort((a, b) => a - b),
    );
  });

  it.each([
    ["no ids", regionIds()],
    ["id 0", regionIds(0)],
    ["an id past the integer range", regionIds(2_147_483_648)],
    ["a non-number", regionIds("abc")],
    // The 1000-id limit is the router tests': a 1001-id query string is over
    // the HTTP server's header limit, so it never reaches validation here.
  ])("rejects %s", async (_, query) => {
    const result = await get(query);
    expect(result.status).toBe(400);
    expect(await result.json()).toMatchObject({ code: "BAD_REQUEST" });
  });
});
