import { asc, inArray } from "drizzle-orm";
import { schema, sql } from "@acme/db";
import type { AppDb } from "@acme/db/client";
import { ORG_TREE_MAX_DEPTH } from "@acme/shared/app/org-hierarchy";
import { ORPCError } from "@orpc/server";

interface Ancestor extends Record<string, unknown> {
  regionId: number;
  id: number;
  parentId: number | null;
  orgType: string;
  isActive: boolean;
  depth: number;
}

type HomeRegionState = "eligible" | "ineligible" | "missing" | "changed";

const readAncestry = (db: AppDb, regionIds: number[]) =>
  db.execute<Ancestor>(sql`
  WITH RECURSIVE ancestors AS (
    SELECT id AS "regionId", id, parent_id AS "parentId", org_type AS "orgType", is_active AS "isActive", 0 AS depth, ARRAY[id] AS path
    FROM ${schema.orgs} WHERE ${inArray(schema.orgs.id, regionIds)}
    UNION ALL
    SELECT ancestors."regionId", parent.id, parent.parent_id, parent.org_type, parent.is_active, ancestors.depth + 1, ancestors.path || parent.id
    FROM ${schema.orgs} AS parent JOIN ancestors ON parent.id = ancestors."parentId"
    WHERE ancestors.depth < ${ORG_TREE_MAX_DEPTH} AND NOT parent.id = ANY(ancestors.path)
  ) SELECT "regionId", id, "parentId", "orgType", "isActive", depth FROM ancestors ORDER BY depth
`);

/** Lock every region with its ancestors until the transaction ends, and report each region's state. */
async function lockHomeRegions(
  db: AppDb,
  regionIds: number[],
): Promise<Map<number, HomeRegionState>> {
  if (!regionIds.length) return new Map();
  const discovered = await readAncestry(db, regionIds);
  const discoveredRegions = new Set(discovered.map((row) => row.regionId));
  if (!discovered.length)
    return new Map(regionIds.map((id) => [id, "missing"]));
  // One globally ordered lock acquisition avoids inversions between profile saves.
  // SHARE also blocks non-key activity updates, unlike KEY SHARE.
  const locked = await db
    .select({ id: schema.orgs.id })
    .from(schema.orgs)
    .where(
      inArray(schema.orgs.id, [...new Set(discovered.map((row) => row.id))]),
    )
    .orderBy(asc(schema.orgs.id))
    .for("share");
  // A separate statement sees commits that finished while row locks were waiting.
  const fresh = await readAncestry(db, regionIds);
  const lockedIds = new Set(locked.map((row) => row.id));
  const freshByRegion = new Map<number, Ancestor[]>();
  for (const row of fresh) {
    const rows = freshByRegion.get(row.regionId);
    if (rows) rows.push(row);
    else freshByRegion.set(row.regionId, [row]);
  }

  const stateOf = (regionId: number): HomeRegionState => {
    if (!discoveredRegions.has(regionId)) return "missing";
    const rows = freshByRegion.get(regionId) ?? [];
    // Never acquire newly discovered rows out of order.
    if (!rows.length || rows.some((row) => !lockedIds.has(row.id)))
      return "changed";
    // A non-root terminal means the bounded walk was truncated or encountered a cycle.
    return rows[0]?.orgType === "region" &&
      rows.every((row) => row.isActive) &&
      rows.at(-1)?.parentId === null
      ? "eligible"
      : "ineligible";
  };
  return new Map(regionIds.map((id) => [id, stateOf(id)]));
}

/** Hold destination eligibility stable until the surrounding profile transaction commits. */
export async function lockHomeRegion(
  db: AppDb,
  regionId: number,
): Promise<void> {
  const state = (await lockHomeRegions(db, [regionId])).get(regionId);
  if (state === "missing")
    throw new ORPCError("NOT_FOUND", { message: "Home region not found" });
  if (state === "changed")
    throw new ORPCError("CONFLICT", {
      message:
        "The home region hierarchy changed. Reload the profile and home regions and try again.",
    });
  if (state !== "eligible")
    throw new ORPCError("BAD_REQUEST", {
      message: "Home region must be an active region with active ancestors",
    });
}

/**
 * The regions a user may be given as a home region, held eligible until the
 * surrounding transaction ends. A region is skipped if its refreshed
 * ancestry includes a row the transaction did not lock.
 */
export async function lockEligibleHomeRegions(
  db: AppDb,
  regionIds: number[],
): Promise<Set<number>> {
  const states = await lockHomeRegions(db, regionIds);
  return new Set(regionIds.filter((id) => states.get(id) === "eligible"));
}
