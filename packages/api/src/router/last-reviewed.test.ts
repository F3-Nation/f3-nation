/**
 * Tests for the public last-reviewed endpoint. Tests scope their calls to orgs
 * they create, or compare totals before and after their own inserts, so seeded
 * rows never decide an assertion.
 */

import { vi } from "vitest";

import type * as orgTree from "../org-tree";

const mockDepthScan = vi.hoisted(() => vi.fn());
vi.mock("../org-tree", async (importOriginal) => {
  const original = await importOriginal<typeof orgTree>();
  return {
    ...original,
    logIfOrgTreeExceedsMaxDepth: mockDepthScan.mockImplementation(
      original.logIfOrgTreeExceedsMaxDepth,
    ),
  };
});

// Use vi.hoisted to ensure mockLimit is available when vi.mock runs (mocks are hoisted)
const mockLimit = vi.hoisted(() => vi.fn());

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: mockLimit };
  }),
}));

import { eq, schema } from "@acme/db";
import {
  deactivationDate,
  thresholdDate,
} from "@acme/shared/app/annual-review";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cleanup,
  createOrgTree,
  createTestClient,
  db,
  getOrCreateF3NationOrg,
  mockAuthWithSession,
  uniqueId,
} from "../__tests__/test-utils";

import type { OrgType } from "@acme/shared/app/enums";

type Review = string | null;
type Input = Parameters<
  ReturnType<typeof createTestClient>["lastReviewed"]["all"]
>[0];

const DAY_BEFORE_THRESHOLD = new Date(
  Date.parse(`${thresholdDate}T00:00:00Z`) - 86_400_000,
)
  .toISOString()
  .slice(0, 10);

describe("Last Reviewed Router", () => {
  const tree = createOrgTree();
  const createdLocationIds: number[] = [];
  const createdEventIds: number[] = [];

  beforeEach(async () => {
    vi.clearAllMocks();
    mockLimit.mockResolvedValue({
      success: true,
      limit: 10,
      remaining: 9,
      reset: Date.now() + 60000,
    });
    await mockAuthWithSession(null);
  });

  afterEach(async () => {
    for (const id of createdEventIds.splice(0)) await cleanup.event(id);
    for (const id of createdLocationIds.splice(0)) await cleanup.location(id);
    await tree.cleanup();
  });

  const list = (input: Input = {}) =>
    createTestClient().lastReviewed.all(input);

  const setOrg = async (
    id: number,
    values: { lastAnnualReview?: Review; isActive?: boolean },
  ) => {
    await db.update(schema.orgs).set(values).where(eq(schema.orgs.id, id));
  };

  /** An org under `parentId`; not due unless `review` says otherwise. */
  const addOrg = async (
    orgType: OrgType,
    parentId: number,
    options: { review?: Review; isActive?: boolean; name?: string } = {},
  ) => {
    const org = await tree.create({
      orgType,
      parentId,
      isActive: options.isActive ?? true,
      name: options.name,
    });
    await setOrg(org.id, {
      lastAnnualReview:
        options.review === undefined ? thresholdDate : options.review,
    });
    return org;
  };

  /** A region directly under the nation, itself not due. */
  const addRegion = async (
    options: { isActive?: boolean; name?: string } = {},
  ) => {
    const nation = await getOrCreateF3NationOrg();
    return addOrg("region", nation.id, options);
  };

  const addLocation = async (
    orgId: number,
    review: Review,
    options: { isActive?: boolean; name?: string; id?: number } = {},
  ) => {
    const [location] = await db
      .insert(schema.locations)
      .values({
        id: options.id,
        orgId,
        name: options.name ?? `Location ${uniqueId()}`,
        isActive: options.isActive ?? true,
        lastAnnualReview: review,
      })
      .returning({ id: schema.locations.id, name: schema.locations.name });
    if (!location) throw new Error("Failed to create location");
    createdLocationIds.push(location.id);
    return location;
  };

  const addEvent = async (
    orgId: number,
    review: Review,
    options: {
      isActive?: boolean;
      isPrivate?: boolean;
      name?: string;
      id?: number;
      locationId?: number;
    } = {},
  ) => {
    const [event] = await db
      .insert(schema.events)
      .values({
        id: options.id,
        orgId,
        locationId: options.locationId,
        name: options.name ?? `Event ${uniqueId()}`,
        isActive: options.isActive ?? true,
        isPrivate: options.isPrivate ?? false,
        highlight: false,
        startDate: "2024-01-01",
        lastAnnualReview: review,
      })
      .returning({ id: schema.events.id, name: schema.events.name });
    if (!event) throw new Error("Failed to create event");
    createdEventIds.push(event.id);
    return event;
  };

  const entities = {
    org: (parentId: number, review: Review, isActive = true) =>
      addOrg("ao", parentId, { review, isActive }),
    location: (orgId: number, review: Review, isActive = true) =>
      addLocation(orgId, review, { isActive }),
    event: (orgId: number, review: Review, isActive = true) =>
      addEvent(orgId, review, { isActive }),
  } as const;

  const keysOf = (rows: { entityType: string; id: number }[]) =>
    rows.map((row) => `${row.entityType}:${row.id}`);

  describe("due rule", () => {
    it.each(["org", "location", "event"] as const)(
      "returns a %s reviewed the day before the threshold but not one reviewed on it",
      async (entityType) => {
        const region = await addRegion();
        const before = await entities[entityType](
          region.id,
          DAY_BEFORE_THRESHOLD,
        );
        const onThreshold = await entities[entityType](
          region.id,
          thresholdDate,
        );

        const { rows } = await list({ orgId: region.id });

        expect(keysOf(rows)).toEqual([`${entityType}:${before.id}`]);
        expect(keysOf(rows)).not.toContain(`${entityType}:${onThreshold.id}`);
      },
    );

    it.each(["org", "location", "event"] as const)(
      "returns a %s with no review date and leaves out an inactive one",
      async (entityType) => {
        const region = await addRegion();
        const never = await entities[entityType](region.id, null);
        await entities[entityType](region.id, null, false);

        const { rows } = await list({ orgId: region.id });

        expect(keysOf(rows)).toEqual([`${entityType}:${never.id}`]);
        expect(rows[0]?.lastAnnualReview).toBeNull();
      },
    );

    it("returns a due nation org with no owner", async () => {
      const nation = await getOrCreateF3NationOrg();
      const [stored] = await db
        .select({ lastAnnualReview: schema.orgs.lastAnnualReview })
        .from(schema.orgs)
        .where(eq(schema.orgs.id, nation.id));
      await setOrg(nation.id, { lastAnnualReview: null });

      try {
        const { rows } = await list({
          orgId: nation.id,
          includeDescendants: false,
        });

        expect(rows).toContainEqual(
          expect.objectContaining({
            entityType: "org",
            id: nation.id,
            orgType: "nation",
            ownerOrgId: null,
            ownerOrgName: null,
            inInactiveBranch: false,
          }),
        );
      } finally {
        await setOrg(nation.id, {
          lastAnnualReview: stored?.lastAnnualReview ?? null,
        });
      }
    });
  });

  describe("org filter", () => {
    const buildScope = async () => {
      const region = await addRegion();
      await setOrg(region.id, { lastAnnualReview: null });
      const regionLocation = await addLocation(region.id, null);
      const regionEvent = await addEvent(region.id, null);
      const ao = await addOrg("ao", region.id, { review: null });
      const aoLocation = await addLocation(ao.id, null);
      const aoEvent = await addEvent(ao.id, null);
      const sibling = await addRegion();
      await setOrg(sibling.id, { lastAnnualReview: null });
      const siblingAo = await addOrg("ao", sibling.id, { review: null });
      await addEvent(siblingAo.id, null);

      return {
        region,
        own: [
          `org:${region.id}`,
          `location:${regionLocation.id}`,
          `event:${regionEvent.id}`,
        ],
        below: [
          `org:${ao.id}`,
          `location:${aoLocation.id}`,
          `event:${aoEvent.id}`,
        ],
      };
    };

    it("returns only the org's own row and what it owns without descendants", async () => {
      const { region, own } = await buildScope();

      const { rows, total } = await list({
        orgId: region.id,
        includeDescendants: false,
      });

      expect(keysOf(rows).sort()).toEqual([...own].sort());
      expect(total).toBe(3);
    });

    it("adds every org below it, and what they own, by default", async () => {
      const { region, own, below } = await buildScope();

      const { rows } = await list({ orgId: region.id });

      expect(keysOf(rows).sort()).toEqual([...own, ...below].sort());
    });

    it("counts the whole nation when no org is given", async () => {
      const region = await addRegion();
      const before = await list();

      await addLocation(region.id, null);
      await addLocation(region.id, thresholdDate);
      const after = await list();

      expect(after.total).toBe(before.total + 1);
      expect(after.rows.length).toBe(Math.min(after.total, 100));
    });

    it("returns nothing for an org id that doesn't exist", async () => {
      const result = await list({ orgId: 2_000_000_000 });

      expect(result.rows).toEqual([]);
      expect(result.total).toBe(0);
    });
  });

  describe("inactive branches", () => {
    it("flags rows under an inactive org and hides them on request", async () => {
      const inactiveRegion = await addRegion({ isActive: false });
      const directLocation = await addLocation(inactiveRegion.id, null);
      const directEvent = await addEvent(inactiveRegion.id, null);
      const orphanAo = await addOrg("ao", inactiveRegion.id, { review: null });
      const orphanLocation = await addLocation(orphanAo.id, null);
      const orphanEvent = await addEvent(orphanAo.id, null);

      const flagged = await list({ orgId: inactiveRegion.id });
      const hidden = await list({
        orgId: inactiveRegion.id,
        hideInactiveBranches: true,
      });

      expect(
        Object.fromEntries(
          flagged.rows.map((row) => [
            `${row.entityType}:${row.id}`,
            row.inInactiveBranch,
          ]),
        ),
      ).toEqual({
        [`location:${directLocation.id}`]: true,
        [`event:${directEvent.id}`]: true,
        [`org:${orphanAo.id}`]: true,
        [`location:${orphanLocation.id}`]: true,
        [`event:${orphanEvent.id}`]: true,
      });
      expect(flagged.total).toBe(5);
      expect(hidden.rows).toEqual([]);
      expect(hidden.total).toBe(0);
    });

    it("returns a row under nested inactive orgs once", async () => {
      const inactiveRegion = await addRegion({ isActive: false });
      const inactiveAo = await addOrg("ao", inactiveRegion.id, {
        isActive: false,
      });
      const childAo = await addOrg("ao", inactiveAo.id, { review: null });
      const location = await addLocation(inactiveAo.id, null);

      const { rows, total } = await list({ orgId: inactiveRegion.id });

      expect(keysOf(rows).sort()).toEqual(
        [`org:${childAo.id}`, `location:${location.id}`].sort(),
      );
      expect(total).toBe(2);
      expect(rows.every((row) => row.inInactiveBranch)).toBe(true);
    });

    it("doesn't flag rows whose owners are all active", async () => {
      const region = await addRegion();
      const ao = await addOrg("ao", region.id, { review: null });
      const event = await addEvent(ao.id, null);

      const { rows } = await list({
        orgId: region.id,
        hideInactiveBranches: true,
      });

      expect(
        rows.map((row) => [
          `${row.entityType}:${row.id}`,
          row.inInactiveBranch,
        ]),
      ).toEqual(
        expect.arrayContaining([
          [`org:${ao.id}`, false],
          [`event:${event.id}`, false],
        ]),
      );
    });
  });

  describe("sorting and paging", () => {
    it("lists never-reviewed rows first, then the oldest reviews, by default", async () => {
      const region = await addRegion();
      const newer = await addLocation(region.id, "2025-06-01", { name: "A" });
      const neverB = await addLocation(region.id, null, { name: "B" });
      const older = await addLocation(region.id, "2024-01-01", { name: "C" });
      const neverA = await addLocation(region.id, null, { name: "A" });

      const ascending = await list({ orgId: region.id });
      const descending = await list({ orgId: region.id, sortDir: "desc" });

      expect(ascending.rows.map((row) => row.id)).toEqual([
        neverA.id,
        neverB.id,
        older.id,
        newer.id,
      ]);
      expect(descending.rows.map((row) => row.id)).toEqual([
        newer.id,
        older.id,
        neverA.id,
        neverB.id,
      ]);
    });

    it("sorts by type with orgs keyed by their org type", async () => {
      const region = await addRegion();
      const ao = await addOrg("ao", region.id, {
        review: null,
        name: `Zulu ${uniqueId()}`,
      });
      const area = await addOrg("area", region.id, {
        review: null,
        name: `Alpha ${uniqueId()}`,
      });
      const location = await addLocation(region.id, null);
      const event = await addEvent(region.id, null);

      const { rows } = await list({ orgId: region.id, sortBy: "type" });

      expect(keysOf(rows)).toEqual([
        `event:${event.id}`,
        `location:${location.id}`,
        `org:${ao.id}`,
        `org:${area.id}`,
      ]);
    });

    it("sorts by name and by owning org", async () => {
      const region = await addRegion({ name: `Mid ${uniqueId()}` });
      const zulu = await addOrg("ao", region.id, {
        review: null,
        name: `Zulu ${uniqueId()}`,
      });
      const alpha = await addOrg("ao", region.id, {
        review: null,
        name: `Alpha ${uniqueId()}`,
      });
      const zuluEvent = await addEvent(zulu.id, null, { name: "Mike" });
      const alphaEvent = await addEvent(alpha.id, null, { name: "Mike" });

      const byName = await list({
        orgId: region.id,
        sortBy: "name",
        sortDir: "desc",
      });
      const byOwner = await list({ orgId: region.id, sortBy: "owner" });

      expect(keysOf(byName.rows)).toEqual([
        `org:${zulu.id}`,
        `event:${Math.min(zuluEvent.id, alphaEvent.id)}`,
        `event:${Math.max(zuluEvent.id, alphaEvent.id)}`,
        `org:${alpha.id}`,
      ]);
      expect(keysOf(byOwner.rows)).toEqual([
        `event:${alphaEvent.id}`,
        `org:${alpha.id}`,
        `org:${zulu.id}`,
        `event:${zuluEvent.id}`,
      ]);
    });

    it("pages through tied review dates without repeating or skipping a row", async () => {
      const region = await addRegion();
      // Explicit ids inserted in descending order, so insertion order alone
      // can't produce the expected ascending-id order.
      const base = 1_900_000_000 - Math.floor(Math.random() * 1_000_000);
      const tied = [];
      for (let i = 4; i >= 0; i--) {
        tied.push(
          await addLocation(region.id, "2024-01-01", {
            name: "Same",
            id: base + i,
          }),
        );
      }

      const pages = [];
      for (const offset of [0, 2, 4]) {
        pages.push(await list({ orgId: region.id, limit: 2, offset }));
      }

      expect(pages.flatMap((page) => page.rows.map((row) => row.id))).toEqual(
        tied.map((location) => location.id).sort((a, b) => a - b),
      );
      expect(pages.map((page) => page.total)).toEqual([5, 5, 5]);
    });

    it("rejects a limit above 100", async () => {
      await expect(list({ limit: 101 })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    });

    it.each([
      ["a limit of 0", { limit: 0 }],
      ["a fractional limit", { limit: 1.5 }],
      ["a negative offset", { offset: -1 }],
      ["a fractional offset", { offset: 0.5 }],
      ["an org id of 0", { orgId: 0 }],
      ["a fractional org id", { orgId: 1.5 }],
    ])("rejects %s", async (_label, input) => {
      await expect(list(input)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    });

    it("accepts the lowest limit, offset and org id", async () => {
      const region = await addRegion();
      await addLocation(region.id, null);
      await addLocation(region.id, null);

      const page = await list({ orgId: region.id, limit: 1, offset: 0 });
      const lowestOrg = await list({ orgId: 1, includeDescendants: false });

      expect(page.rows).toHaveLength(1);
      expect(page.total).toBe(2);
      expect(
        lowestOrg.rows.every((row) =>
          row.entityType === "org" ? row.id === 1 : row.ownerOrgId === 1,
        ),
      ).toBe(true);
    });

    it("rejects an org id outside the integer range", async () => {
      await expect(list({ orgId: 3_000_000_000 })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    });

    it("breaks name ties by entity type, then id, across pages", async () => {
      const region = await addRegion();
      const name = `Same ${uniqueId()}`;
      const ao = await addOrg("ao", region.id, { review: "2024-01-01", name });
      const location = await addLocation(region.id, "2024-01-01", { name });
      // An id above every other row's, so ordering by id alone would put
      // the event last.
      const event = await addEvent(region.id, "2024-01-01", {
        name,
        id: 2_000_000_000 - Math.floor(Math.random() * 1_000_000),
      });

      const pages = [];
      for (const offset of [0, 1, 2]) {
        pages.push(await list({ orgId: region.id, limit: 1, offset }));
      }

      expect(pages.flatMap((page) => keysOf(page.rows))).toEqual([
        `event:${event.id}`,
        `location:${location.id}`,
        `org:${ao.id}`,
      ]);
    });

    it("accepts query-string values", async () => {
      const region = await addRegion();
      await addLocation(region.id, null);
      await addLocation(region.id, null);
      const ao = await addOrg("ao", region.id, { review: null });

      const result = await list({
        orgId: String(region.id),
        includeDescendants: "false",
        hideInactiveBranches: "true",
        limit: "1",
        offset: "0",
      } as unknown as Input);

      const withDescendants = await list({
        orgId: String(region.id),
        includeDescendants: "true",
      } as unknown as Input);

      expect(result.rows).toHaveLength(1);
      expect(result.total).toBe(2);
      expect(keysOf(result.rows)).not.toContain(`org:${ao.id}`);
      expect(withDescendants.total).toBe(3);
      expect(keysOf(withDescendants.rows)).toContain(`org:${ao.id}`);
    });
  });

  describe("org tree depth", () => {
    it("runs the throttled depth scan on each call", async () => {
      mockDepthScan.mockClear();

      await list();

      expect(mockDepthScan).toHaveBeenCalledTimes(1);
    });
  });

  describe("response", () => {
    it("returns the config dates and only the listed fields", async () => {
      const region = await addRegion();
      const ao = await addOrg("ao", region.id, {
        review: DAY_BEFORE_THRESHOLD,
      });
      await addEvent(ao.id, null, { isPrivate: true });
      await addLocation(ao.id, null);

      const result = await list({ orgId: region.id });

      expect(result.thresholdDate).toBe(thresholdDate);
      expect(result.deactivationDate).toBe(deactivationDate);
      expect(Object.keys(result).sort()).toEqual([
        "deactivationDate",
        "rows",
        "thresholdDate",
        "total",
      ]);
      for (const row of result.rows) {
        expect(Object.keys(row).sort()).toEqual([
          "entityType",
          "id",
          "inInactiveBranch",
          "isPrivate",
          "lastAnnualReview",
          "name",
          "orgType",
          "ownerOrgId",
          "ownerOrgName",
        ]);
      }
      expect(result.rows).toContainEqual({
        entityType: "org",
        id: ao.id,
        name: ao.name,
        orgType: "ao",
        ownerOrgId: region.id,
        ownerOrgName: region.name,
        lastAnnualReview: DAY_BEFORE_THRESHOLD,
        inInactiveBranch: false,
        isPrivate: false,
      });
    });

    it("includes private events and marks them", async () => {
      const region = await addRegion();
      const privateEvent = await addEvent(region.id, null, { isPrivate: true });
      const publicEvent = await addEvent(region.id, null);

      const { rows } = await list({ orgId: region.id });

      expect(
        Object.fromEntries(
          rows.map((row) => [`${row.entityType}:${row.id}`, row.isPrivate]),
        ),
      ).toEqual({
        [`event:${privateEvent.id}`]: true,
        [`event:${publicEvent.id}`]: false,
      });
    });

    it("marks a location private unless an active public event in an active branch meets there", async () => {
      const region = await addRegion();
      const inactiveAo = await addOrg("ao", region.id, { isActive: false });
      // The events are reviewed, so only the locations are due.
      const at = async (
        label: string,
        events: { orgId: number; isActive?: boolean; isPrivate?: boolean }[],
      ) => {
        const location = await addLocation(region.id, null, { name: label });
        for (const event of events) {
          await addEvent(event.orgId, thresholdDate, {
            ...event,
            locationId: location.id,
          });
        }
        return location;
      };
      const open = await at("open", [{ orgId: region.id }]);
      const empty = await at("empty", []);
      const privateOnly = await at("private only", [
        { orgId: region.id, isPrivate: true },
      ]);
      const inactiveOnly = await at("inactive only", [
        { orgId: region.id, isActive: false },
      ]);
      const inactiveBranch = await at("inactive branch", [
        { orgId: inactiveAo.id },
      ]);

      const { rows } = await list({ orgId: region.id });
      const flags = Object.fromEntries(
        rows
          .filter((row) => row.entityType === "location")
          .map((row) => [row.id, row.isPrivate]),
      );

      expect(flags).toEqual({
        [open.id]: false,
        [empty.id]: true,
        [privateOnly.id]: true,
        [inactiveOnly.id]: true,
        [inactiveBranch.id]: true,
      });
      // The region is active, so signed-out location.all must show exactly
      // the locations flagged not private: both routes apply the same
      // event rule.
      const { locations } = await createTestClient().location.all({
        regionIds: [region.id],
        pageSize: 100,
      });
      expect(locations.map((l) => l.id).sort((a, b) => a - b)).toEqual(
        Object.entries(flags)
          .filter(([, isPrivate]) => !isPrivate)
          .map(([id]) => Number(id))
          .sort((a, b) => a - b),
      );
    });
  });
});
