import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db, getOrCreateF3NationOrg, uniqueId } from "@acme/api/testing";
import {
  thresholdDate,
  deactivationDate,
  campaignStart,
} from "@acme/shared/app/annual-review";
import { inArray, schema } from "@acme/db";

import { req, target } from "../transport";

interface LastReviewedList {
  rows: { entityType: string; id: number; name: string }[];
  total: number;
}

/**
 * Signed-out REST calls go through Hono dispatch and the OpenAPI query
 * parser, which read every value as text. Shared-database gating keeps the
 * fixtures out of remote data.
 */
describe.runIf(target.sharesDatabase)("last-reviewed over REST", () => {
  const prefix = `Last reviewed wire ${uniqueId()}`;
  const orgIds: number[] = [];
  let regionId: number;
  let aoIds: number[];
  let requestIndex = 0;

  const get = (query: Record<string, string>, path = "") =>
    target.invoke(
      req(`/v1/last-reviewed${path}?${new URLSearchParams(query).toString()}`, {
        headers: { "x-forwarded-for": `10.96.0.${++requestIndex}` },
      }),
    );

  beforeAll(async () => {
    const nation = await getOrCreateF3NationOrg();
    const [region] = await db
      .insert(schema.orgs)
      .values({
        name: `${prefix} region`,
        orgType: "region",
        parentId: nation.id,
        isActive: true,
        // New rows default to reviewed today; never reviewed makes them due.
        lastAnnualReview: null,
      })
      .returning({ id: schema.orgs.id });
    regionId = region!.id;
    orgIds.push(regionId);
    const aos = await db
      .insert(schema.orgs)
      .values(
        ["A", "B"].map((label) => ({
          name: `${prefix} AO ${label}`,
          orgType: "ao" as const,
          parentId: regionId,
          isActive: true,
          lastAnnualReview: null,
        })),
      )
      .returning({ id: schema.orgs.id });
    aoIds = aos.map((ao) => ao.id);
    orgIds.push(...aoIds);
  });

  afterAll(async () => {
    if (orgIds.length > 0) {
      await db
        .delete(schema.orgs)
        .where(inArray(schema.orgs.id, [...orgIds].reverse()));
    }
  });

  it("reads text query values for scope, sort and page", async () => {
    const all = await get({
      orgId: String(regionId),
      includeDescendants: "true",
      sortBy: "name",
      sortDir: "asc",
      limit: "2",
      offset: "1",
    });
    expect(all.status).toBe(200);
    const page = (await all.json()) as LastReviewedList;
    expect(page.total).toBe(3);
    // Names sort "… AO A", "… AO B", "… region"; offset 1 skips AO A.
    expect(page.rows.map((row) => row.id)).toEqual([aoIds[1], regionId]);

    const alone = await get({
      orgId: String(regionId),
      includeDescendants: "0",
    });
    expect(alone.status).toBe(200);
    const own = (await alone.json()) as LastReviewedList;
    expect(own.rows.map((row) => [row.entityType, row.id])).toEqual([
      ["org", regionId],
    ]);
  });

  it("serves only summary fields anonymously and parses false as direct ownership", async () => {
    const query = { orgId: String(regionId), includeDescendants: "false" };
    const progress = await get(query, "/progress");
    expect(await progress.json()).toEqual({
      thresholdDate,
      deactivationDate,
      asOf: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/) as unknown,
      groups: [{ type: "region", total: 1, qualifying: 0 }],
    });
    const activity = await get(query, "/activity");
    expect(await activity.json()).toEqual({
      thresholdDate,
      deactivationDate,
      asOf: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/) as unknown,
      campaignStart,
      campaign: null,
      weeks: Array(7).fill(null),
    });
  });

  it.each(["/progress", "/activity"])(
    "rejects invalid geography on %s",
    async (path) => {
      expect((await get({}, path)).status).toBe(200);
      for (const key of ["includeDescendants", "orgId"]) {
        const blank = await get({ [key]: "" }, path);
        expect(blank.status).toBe(400);
        expect(await blank.json()).toMatchObject({ code: "BAD_REQUEST" });
      }
      const response = await get({ orgId: "0" }, path);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "BAD_REQUEST" });
    },
  );

  it("answers 400 for a limit above 100", async () => {
    const result = await get({ orgId: String(regionId), limit: "101" });
    expect(result.status).toBe(400);
    expect(await result.json()).toMatchObject({ code: "BAD_REQUEST" });
  });
});
