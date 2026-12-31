import type { Session } from "@acme/auth";
import { and, asc, inArray, isNull, schema, sql } from "@acme/db";
import type { AppDb } from "@acme/db/client";
import { ORG_TREE_MAX_DEPTH } from "@acme/shared/app/org-hierarchy";
import { Permission } from "@acme/shared/app/permissions";

import { getOrgIdsWithPermission } from "../check-has-role-on-org";
import { lockHomeRegions } from "./lock-home-region";

export const HOME_REGION_BACKFILL_MAX_USERS = 500;
export const HOME_REGION_BACKFILL_MAX_FALLBACKS = 20;

export const HOME_REGION_SOURCES = ["attendance", "fallback"] as const;

interface BackfillUser {
  userId: number;
  fallbackRegionIds?: number[];
}

interface Assignment {
  userId: number;
  homeRegionId: number;
  source: (typeof HOME_REGION_SOURCES)[number];
}

/**
 * Each user's region from their earliest event, planned or attended: its own org
 * when it is a region, else the nearest region above it. An event held above
 * the region level names no region, so the next earliest event is used.
 * Start times are stored as HHMM text, some without zero-padding ("530"), so
 * they are compared as hour and minute; a missing or malformed time sorts last.
 */
const regionsFromAttendance = async (db: AppDb, userIds: number[]) => {
  const rows = await db.execute<{ userId: number; regionId: number }>(sql`
    WITH RECURSIVE attended AS (
      SELECT a.user_id, e.id AS event_id, e.org_id, e.start_date, e.start_time
      FROM ${schema.attendance} AS a
      INNER JOIN ${schema.eventInstances} AS e ON e.id = a.event_instance_id
      WHERE a.user_id IN ${userIds}
    ),
    climb(event_org_id, id, parent_id, org_type, depth, path) AS (
      SELECT o.id, o.id, o.parent_id, o.org_type, 0, ARRAY[o.id]
      FROM ${schema.orgs} AS o
      WHERE o.id IN (SELECT org_id FROM attended)

      UNION ALL

      SELECT climb.event_org_id, parent.id, parent.parent_id, parent.org_type,
        climb.depth + 1, climb.path || parent.id
      FROM ${schema.orgs} AS parent
      INNER JOIN climb ON parent.id = climb.parent_id
      WHERE climb.org_type <> 'region'
        AND climb.depth < ${ORG_TREE_MAX_DEPTH}
        AND NOT parent.id = ANY(climb.path)
    )
    SELECT DISTINCT ON (attended.user_id)
      attended.user_id AS "userId", climb.id AS "regionId"
    FROM attended
    INNER JOIN climb
      ON climb.event_org_id = attended.org_id AND climb.org_type = 'region'
    ORDER BY attended.user_id, attended.start_date,
      regexp_match(
        attended.start_time,
        '^([01]?[0-9]|2[0-3])([0-5][0-9])$'
      )::int[],
      attended.event_id
  `);
  return new Map(rows.map((row) => [row.userId, row.regionId]));
};

/**
 * Gives a home region to each listed user who has none: from their attendance,
 * else the first of the caller's fallbacks that is an eligible home region.
 * A home region decides who may read a member's contact details, so only
 * regions where the caller manages entities are given. A user whose attendance
 * names another region is skipped, not given a fallback.
 * Commits all of the assignments or none.
 */
export const backfillHomeRegions = (
  db: AppDb,
  users: BackfillUser[],
  session: Session | null,
) =>
  db.transaction(async (transaction) => {
    const tx = transaction as unknown as AppDb;
    const nothing = {
      assigned: [],
      ineligibleFallbackUserIds: [],
      unauthorizedRegionUserIds: [],
    };
    if (!users.length) return nothing;

    const missing = await tx
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(
        and(
          inArray(
            schema.users.id,
            users.map(({ userId }) => userId),
          ),
          isNull(schema.users.homeRegionId),
        ),
      );
    if (!missing.length) return nothing;

    const needsRegion = new Set(missing.map(({ id }) => id));
    const attended = await regionsFromAttendance(tx, [...needsRegion]);

    const fallbacks = users.flatMap(({ userId, fallbackRegionIds = [] }) =>
      needsRegion.has(userId) &&
      !attended.has(userId) &&
      fallbackRegionIds.length
        ? [{ userId, fallbackRegionIds }]
        : [],
    );
    // One ordered pass locks every candidate, so the permission check below
    // still holds when the assignments commit. An attendance region may be inactive.
    const states = await lockHomeRegions(tx, [
      ...new Set([
        ...attended.values(),
        ...fallbacks.flatMap((user) => user.fallbackRegionIds),
      ]),
    ]);
    const held = [...states.keys()].filter((id) =>
      ["eligible", "ineligible"].includes(states.get(id)!),
    );

    const authorized = await getOrgIdsWithPermission({
      session,
      db: tx,
      orgIds: held,
      permission: Permission.EntitiesManage,
    });

    const fromFallback: Assignment[] = [];
    const refused: number[] = [];
    for (const { userId, fallbackRegionIds } of fallbacks) {
      const homeRegionId = fallbackRegionIds.find(
        (id) => states.get(id) === "eligible" && authorized.has(id),
      );
      if (homeRegionId === undefined) refused.push(userId);
      else fromFallback.push({ userId, homeRegionId, source: "fallback" });
    }

    const fromAttendance: Assignment[] = [];
    const unauthorized: number[] = [];
    for (const [userId, homeRegionId] of attended) {
      if (authorized.has(homeRegionId))
        fromAttendance.push({ userId, homeRegionId, source: "attendance" });
      else unauthorized.push(userId);
    }
    const planned = [...fromAttendance, ...fromFallback];

    // Ordered locks keep overlapping backfills from deadlocking. A home region
    // saved since the read above wins, and its user is not reported as left without one.
    const locked = await tx
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(
        and(
          inArray(schema.users.id, [
            ...planned.map(({ userId }) => userId),
            ...refused,
            ...unauthorized,
          ]),
          isNull(schema.users.homeRegionId),
        ),
      )
      .orderBy(asc(schema.users.id))
      .for("no key update");
    const lockedIds = new Set(locked.map(({ id }) => id));
    const assigned = planned.filter(({ userId }) => lockedIds.has(userId));

    const usersByRegion = new Map<number, number[]>();
    for (const { userId, homeRegionId } of assigned)
      usersByRegion.set(homeRegionId, [
        ...(usersByRegion.get(homeRegionId) ?? []),
        userId,
      ]);

    for (const [homeRegionId, userIds] of usersByRegion)
      await tx
        .update(schema.users)
        .set({ homeRegionId })
        .where(inArray(schema.users.id, userIds));

    return {
      assigned,
      ineligibleFallbackUserIds: refused.filter((id) => lockedIds.has(id)),
      unauthorizedRegionUserIds: unauthorized.filter((id) => lockedIds.has(id)),
    };
  });
