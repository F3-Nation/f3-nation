/**
 * Tests for the Beatdown Breakdown: docs/specs/me-beatdown-breakdown.md.
 *
 * Integration tests against the test database (TEST_DATABASE_URL). The reads
 * are driven through fetchBreakdown with a fixed "now" so the dates never
 * drift; the router tests cover who may call it and what it refuses.
 */

import { vi } from "vitest";

const mockLimit = vi.hoisted(() => vi.fn());

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: mockLimit };
  }),
}));

import type { Session } from "@acme/auth";
import { eq, inArray, schema } from "@acme/db";
import { db } from "@acme/db/client";
import { Client, Header } from "@acme/shared/common/enums";
import { createRouterClient } from "@orpc/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  cleanup,
  getOrCreateF3NationOrg,
  mockAuthWithSession,
  uniqueId,
} from "../../__tests__/test-utils";
import { router } from "../../index";
import {
  BREAKDOWN_FIRST_YEAR,
  breakdownAsOf,
  fetchBreakdown,
} from "./breakdown";

const YEAR = 2024;
/** A day well after the year, so the year is complete. */
const AFTER = new Date("2025-03-01T12:00:00Z");

const makeTestSession = (id: number, email: string): Session => ({
  id,
  email,
  user: { id: String(id), email, name: "TestPax", roles: [] },
  roles: [],
  expires: new Date(Date.now() + 86400000).toISOString(),
});

const createClient = () =>
  createRouterClient(router, {
    context: () =>
      Promise.resolve({
        reqHeaders: new Headers({ [Header.Client]: Client.ORPC }),
      }),
  });

describe("me.breakdown", () => {
  const createdUserIds: number[] = [];
  const createdOrgIds: number[] = [];
  const createdEventInstanceIds: number[] = [];
  const createdSeriesIds: number[] = [];
  const createdLocationIds: number[] = [];

  let him: { id: number; email: string; f3Name: string | null };
  let buddy: { id: number; f3Name: string | null };
  let acquaintance: { id: number };
  let stranger: { id: number; email: string };
  let regionId: number;
  let regionName: string;
  let homeAoId: number;
  let homeAoName: string;
  let awayAoId: number;
  let otherRegionId: number;

  const createUser = async (f3Name: string) => {
    const [user] = await db
      .insert(schema.users)
      .values({ email: `${uniqueId()}@example.com`, f3Name })
      .returning();
    createdUserIds.push(user!.id);
    return user!;
  };

  const createOrg = async (
    orgType: "region" | "ao" | "area",
    parentId: number,
  ) => {
    const [org] = await db
      .insert(schema.orgs)
      .values({
        name: `Breakdown ${orgType} ${uniqueId()}`,
        orgType,
        parentId,
        isActive: true,
      })
      .returning();
    createdOrgIds.push(org!.id);
    return org!;
  };

  const createWorkout = async (
    orgId: number,
    startDate: string,
    extra: Partial<typeof schema.eventInstances.$inferInsert> = {},
  ) => {
    const [instance] = await db
      .insert(schema.eventInstances)
      .values({
        name: `Breakdown workout ${uniqueId()}`,
        orgId,
        startDate,
        isActive: true,
        highlight: false,
        ...extra,
      })
      .returning();
    createdEventInstanceIds.push(instance!.id);
    return instance!.id;
  };

  const createSeries = async (orgId: number, isPrivate: boolean) => {
    const [series] = await db
      .insert(schema.events)
      .values({
        name: `Breakdown series ${uniqueId()}`,
        orgId,
        startDate: "2024-01-01",
        isActive: true,
        highlight: false,
        isPrivate,
      })
      .returning();
    createdSeriesIds.push(series!.id);
    return series!.id;
  };

  const attend = (
    eventInstanceId: number,
    userId: number,
    attendanceType: "pax" | "q" | "co_q" = "pax",
    isPlanned = false,
  ) =>
    db
      .insert(schema.attendance)
      .values({ eventInstanceId, userId, attendanceType, isPlanned });

  beforeAll(async () => {
    const nation = await getOrCreateF3NationOrg();
    // Region → AO, and a deeper Region → Area → AO path, so the region is
    // found however far up it sits
    const region = await createOrg("region", nation.id);
    regionId = region.id;
    regionName = region.name;
    const homeAo = await createOrg("ao", region.id);
    homeAoId = homeAo.id;
    homeAoName = homeAo.name;
    const otherRegion = await createOrg("region", nation.id);
    otherRegionId = otherRegion.id;
    const between = await createOrg("area", otherRegion.id);
    const awayAo = await createOrg("ao", between.id);
    awayAoId = awayAo.id;

    him = await createUser("Breakdown Him");
    buddy = await createUser("Breakdown Buddy");
    acquaintance = await createUser("Breakdown Acquaintance");
    stranger = await createUser("Breakdown Stranger");

    // Before the year: his first post ever, his first Q, and last year
    const first = await createWorkout(homeAoId, "2022-05-07");
    await attend(first, him.id);
    const firstQ = await createWorkout(homeAoId, "2023-02-04");
    await attend(firstQ, him.id, "q");
    const lastYear = await createWorkout(awayAoId, "2023-11-11");
    await attend(lastYear, him.id);

    const [park] = await db
      .insert(schema.locations)
      .values({
        orgId: regionId,
        name: `Breakdown park ${uniqueId()}`,
        isActive: true,
        latitude: 43.61,
        longitude: -116.2,
      })
      .returning();
    createdLocationIds.push(park!.id);

    // The year: three at home (one as Q, with a headcount), one away. The
    // two in January met at the park; one has its times on record.
    const jan = await createWorkout(homeAoId, "2024-01-01", {
      name: "New Year Burner",
      locationId: park!.id,
    });
    await attend(jan, him.id);
    await attend(jan, buddy.id);
    await attend(jan, acquaintance.id);
    const janQ = await createWorkout(homeAoId, "2024-01-08", {
      paxCount: 14,
      locationId: park!.id,
      startTime: "0530",
      endTime: "0615",
    });
    await attend(janQ, him.id, "q");
    await attend(janQ, buddy.id);
    const june = await createWorkout(homeAoId, "2024-06-15");
    await attend(june, him.id, "co_q");
    const away = await createWorkout(awayAoId, "2024-06-15");
    await attend(away, him.id);

    // None of these count
    const hc = await createWorkout(homeAoId, "2024-02-01");
    await attend(hc, him.id, "pax", true); // planned only: an HC, not a post
    const cancelled = await createWorkout(homeAoId, "2024-02-02", {
      isActive: false,
    });
    await attend(cancelled, him.id);
    const excluded = await createWorkout(homeAoId, "2024-02-03", {
      meta: { exclude_from_pax_vault: true },
    });
    await attend(excluded, him.id);
    const nextYear = await createWorkout(homeAoId, "2025-01-04");
    await attend(nextYear, him.id);
    const notHis = await createWorkout(homeAoId, "2024-02-05");
    await attend(notHis, stranger.id);

    // A private workout is a post, but says nothing about who was there
    const closed = await createWorkout(homeAoId, "2024-09-01", {
      isPrivate: true,
    });
    await attend(closed, him.id);
    await attend(closed, stranger.id);
  }, 30000);

  afterAll(async () => {
    if (createdEventInstanceIds.length > 0) {
      await db
        .delete(schema.attendance)
        .where(
          inArray(schema.attendance.eventInstanceId, createdEventInstanceIds),
        );
      await db
        .delete(schema.eventInstances)
        .where(inArray(schema.eventInstances.id, createdEventInstanceIds));
    }
    if (createdSeriesIds.length > 0) {
      await db
        .delete(schema.events)
        .where(inArray(schema.events.id, createdSeriesIds));
    }
    if (createdLocationIds.length > 0) {
      await db
        .delete(schema.locations)
        .where(inArray(schema.locations.id, createdLocationIds));
    }
    for (const userId of createdUserIds.splice(0).reverse()) {
      try {
        await cleanup.user(userId);
      } catch {
        // Ignore errors during cleanup
      }
    }
    for (const orgId of createdOrgIds.splice(0).reverse()) {
      try {
        await cleanup.org(orgId);
      } catch {
        // Ignore errors during cleanup
      }
    }
  }, 30000);

  beforeEach(() => {
    mockLimit.mockResolvedValue({ success: true });
  });

  describe("what counts", () => {
    it("counts actual attendance at live, counted workouts in the year", async () => {
      const result = await fetchBreakdown(db, him.id, YEAR, AFTER);

      // Four open workouts and the private one; not the HC, the cancelled
      // one, the excluded one, next year's or another man's
      expect(result.totals.posts).toBe(5);
      expect(result.totals.daysPosted).toBe(4);
      expect(result.postDates).toEqual([
        "2024-01-01",
        "2024-01-08",
        "2024-06-15",
        "2024-09-01",
      ]);
      // The two June workouts share a date; the lower instance id is first
      expect(result.posts).toEqual([
        {
          date: "2024-01-01",
          orgId: homeAoId,
          attendanceType: "pax",
          paxCount: null,
          startTime: null,
          title: "New Year Burner",
        },
        {
          date: "2024-01-08",
          orgId: homeAoId,
          attendanceType: "q",
          paxCount: 14,
          startTime: "0530",
          title: expect.stringMatching(/^Breakdown workout /) as string,
        },
        {
          date: "2024-06-15",
          orgId: homeAoId,
          attendanceType: "co_q",
          paxCount: null,
          startTime: null,
          title: expect.stringMatching(/^Breakdown workout /) as string,
        },
        {
          date: "2024-06-15",
          orgId: awayAoId,
          attendanceType: "pax",
          paxCount: null,
          startTime: null,
          title: expect.stringMatching(/^Breakdown workout /) as string,
        },
        {
          date: "2024-09-01",
          orgId: homeAoId,
          attendanceType: "pax",
          paxCount: null,
          startTime: null,
          title: expect.stringMatching(/^Breakdown workout /) as string,
        },
      ]);
      // 45 minutes on record for one; an hour assumed for the other four
      expect(result.totals.minutes).toBe(285);
      expect(result.months[0]).toBe(2);
      expect(result.months[5]).toBe(2);
      expect(result.months[8]).toBe(1);
      expect(result.complete).toBe(true);
      expect(result.throughDate).toBe("2024-12-31");
    });

    it("tells his Qs and the biggest workout he led", async () => {
      const result = await fetchBreakdown(db, him.id, YEAR, AFTER);

      expect(result.totals).toMatchObject({ qs: 1, coQs: 1 });
      expect(result.leading).toEqual({
        count: 2,
        firstEverDate: "2023-02-04",
        firstThisYear: false,
        biggestPaxCount: 14,
      });
    });

    it("names where he posted, with the region however deep it sits", async () => {
      const result = await fetchBreakdown(db, him.id, YEAR, AFTER);

      expect(result.home).toEqual({
        orgId: homeAoId,
        name: homeAoName,
        regionId,
        regionName,
        posts: 4,
        led: 2,
        latitude: 43.61,
        longitude: -116.2,
      });
      expect(result.places).toHaveLength(2);
      // No location on record for the away post
      expect(result.places[1]).toMatchObject({
        orgId: awayAoId,
        regionId: otherRegionId,
        posts: 1,
        latitude: null,
        longitude: null,
      });
      expect(result.totals).toMatchObject({ aos: 2, regions: 2 });
    });

    it("places the year in all his time in F3", async () => {
      const result = await fetchBreakdown(db, him.id, YEAR, AFTER);

      expect(result.lifetime).toEqual({
        postsThroughYear: 8,
        firstPostDate: "2022-05-07",
        firstPostAoName: homeAoName,
        yearsIn: 3,
        isFirstYear: false,
      });
      expect(result.previousYear).toEqual({ posts: 2 });
    });

    it("does not count a workout dated after today", async () => {
      const midYear = new Date("2024-03-01T12:00:00Z");
      const result = await fetchBreakdown(db, him.id, YEAR, midYear);

      expect(result.totals.posts).toBe(2);
      expect(result.complete).toBe(false);
      expect(result.throughDate).toBe("2024-03-01");
    });

    it("tells an earlier year from the same history", async () => {
      const result = await fetchBreakdown(db, him.id, 2023, AFTER);

      expect(result.totals.posts).toBe(2);
      expect(result.leading).toMatchObject({ count: 1, firstThisYear: true });
      expect(result.previousYear).toEqual({ posts: 1 });
      expect(result.lifetime.yearsIn).toBe(2);
    });

    it("tells a man with no posts an empty year", async () => {
      const newcomer = await createUser("Breakdown Newcomer");
      const result = await fetchBreakdown(db, newcomer.id, YEAR, AFTER);

      expect(result.totals.posts).toBe(0);
      expect(result.home).toBeNull();
      expect(result.crew).toEqual([]);
      expect(result.lifetime).toMatchObject({
        postsThroughYear: 0,
        firstPostDate: null,
        yearsIn: 0,
      });
    });
  });

  describe("who he posted with", () => {
    it("ranks the men at his open workouts, most first", async () => {
      const result = await fetchBreakdown(db, him.id, YEAR, AFTER);

      expect(result.crew).toEqual([
        {
          userId: buddy.id,
          f3Name: buddy.f3Name,
          avatarUrl: null,
          together: 2,
          dates: ["2024-01-01", "2024-01-08"],
        },
        {
          userId: acquaintance.id,
          f3Name: "Breakdown Acquaintance",
          avatarUrl: null,
          together: 1,
          dates: ["2024-01-01"],
        },
      ]);
      expect(result.totals.paxMet).toBe(2);
    });

    it("says nothing of who was at a private workout", async () => {
      const result = await fetchBreakdown(db, him.id, YEAR, AFTER);

      expect(result.crew.map((member) => member.userId)).not.toContain(
        stranger.id,
      );
    });

    it("says nothing of who was at a workout whose series is private", async () => {
      // Making a series private leaves its older instances reading as open
      const man = await createUser("Breakdown Series Man");
      const hidden = await createUser("Breakdown Hidden");
      const seen = await createUser("Breakdown Seen");
      const closed = await createWorkout(homeAoId, "2024-03-02", {
        seriesId: await createSeries(homeAoId, true),
      });
      await attend(closed, man.id);
      await attend(closed, hidden.id);
      const open = await createWorkout(homeAoId, "2024-03-09", {
        seriesId: await createSeries(homeAoId, false),
      });
      await attend(open, man.id);
      await attend(open, seen.id);

      const result = await fetchBreakdown(db, man.id, YEAR, AFTER);

      // Both are his posts; only the open series says who was there
      expect(result.totals.posts).toBe(2);
      expect(result.totals.paxMet).toBe(1);
      expect(result.crew).toEqual([
        {
          userId: seen.id,
          f3Name: "Breakdown Seen",
          avatarUrl: null,
          together: 1,
          dates: ["2024-03-09"],
        },
      ]);
    });

    it("leaves out a man who only planned to come", async () => {
      const man = await createUser("Breakdown Planner Host");
      const noShow = await createUser("Breakdown No Show");
      const cameAnyway = await createUser("Breakdown Came Anyway");
      const workout = await createWorkout(homeAoId, "2024-04-06");
      await attend(workout, man.id);
      await attend(workout, noShow.id, "pax", true);
      // An HC and the post that followed it are one workout together
      await attend(workout, cameAnyway.id, "pax", true);
      await attend(workout, cameAnyway.id);

      const result = await fetchBreakdown(db, man.id, YEAR, AFTER);

      expect(result.totals.paxMet).toBe(1);
      expect(result.crew).toEqual([
        {
          userId: cameAnyway.id,
          f3Name: "Breakdown Came Anyway",
          avatarUrl: null,
          together: 1,
          dates: ["2024-04-06"],
        },
      ]);
    });

    it("gives no contact details for anyone", async () => {
      const result = await fetchBreakdown(db, him.id, YEAR, AFTER);
      const [buddyRow] = await db
        .select({ email: schema.users.email })
        .from(schema.users)
        .where(eq(schema.users.id, buddy.id));

      expect(JSON.stringify(result)).not.toContain(buddyRow!.email);
      expect(JSON.stringify(result)).not.toContain(him.email);
    });
  });

  describe("who may call it", () => {
    it("returns the caller's own year and no one else's", async () => {
      await mockAuthWithSession(makeTestSession(him.id, him.email));
      const mine = await createClient().me.breakdown({ year: YEAR });
      expect(mine.breakdown.user).toEqual({
        id: him.id,
        f3Name: him.f3Name,
        avatarUrl: null,
      });
      expect(mine.breakdown.totals.posts).toBe(5);

      // Another man asking gets his own, which holds one post
      await mockAuthWithSession(makeTestSession(stranger.id, stranger.email));
      const theirs = await createClient().me.breakdown({ year: YEAR });
      expect(theirs.breakdown.user.id).toBe(stranger.id);
      expect(theirs.breakdown.totals.posts).toBe(2);
    });

    it("ignores a user id slipped into the request", async () => {
      await mockAuthWithSession(makeTestSession(stranger.id, stranger.email));
      const sneaky = { year: YEAR, userId: him.id } as { year: number };
      const result = await createClient().me.breakdown(sneaky);

      expect(result.breakdown.user.id).toBe(stranger.id);
    });

    it("refuses a caller who is not signed in", async () => {
      await mockAuthWithSession(null);

      await expect(
        createClient().me.breakdown({ year: YEAR }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });

    it("answers NOT_FOUND for a session whose user is gone", async () => {
      await mockAuthWithSession(makeTestSession(999999999, "gone@example.com"));

      await expect(
        createClient().me.breakdown({ year: YEAR }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });

  describe("which years", () => {
    beforeEach(async () => {
      await mockAuthWithSession(makeTestSession(him.id, him.email));
    });

    it("refuses a year that has not started", async () => {
      const nextYear = new Date().getUTCFullYear() + 1;

      await expect(
        createClient().me.breakdown({ year: nextYear }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    });

    it("refuses a year before F3 began", async () => {
      await expect(
        createClient().me.breakdown({ year: BREAKDOWN_FIRST_YEAR - 1 }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    });

    it("tells a year as it stood on an earlier date", async () => {
      const whole = await createClient().me.breakdown({ year: YEAR });
      const byMarch = await createClient().me.breakdown({
        year: YEAR,
        through: "2024-03-01",
      });

      expect(whole.breakdown.totals.posts).toBe(5);
      expect(byMarch.breakdown).toMatchObject({
        complete: false,
        throughDate: "2024-03-01",
        totals: { posts: 2, qs: 1, paxMet: 2, minutes: 105 },
      });
      expect(byMarch.breakdown.crew.map((man) => man.dates)).toEqual([
        ["2024-01-01", "2024-01-08"],
        ["2024-01-01"],
      ]);
    });

    it("refuses an as-of date outside the year, or one that is no date", async () => {
      for (const through of ["2023-12-31", "2024-02-30", "2024-13-01"]) {
        await expect(
          createClient().me.breakdown({ year: YEAR, through }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      }
      await expect(
        createClient().me.breakdown({ year: YEAR, through: "March 1" }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    });

    it("treats an as-of date still to come as today", () => {
      const now = new Date("2024-06-15T09:30:00Z");

      expect(breakdownAsOf(2024, undefined, now)).toBe(now);
      expect(breakdownAsOf(2024, "2024-06-15", now)).toBe(now);
      expect(breakdownAsOf(2024, "2024-12-31", now)).toBe(now);
      expect(breakdownAsOf(2024, "2024-03-01", now).toISOString()).toBe(
        "2024-03-01T00:00:00.000Z",
      );
    });

    it("tells the current year while it is still running", async () => {
      const thisYear = new Date().getUTCFullYear();
      const result = await createClient().me.breakdown({ year: thisYear });

      expect(result.breakdown.year).toBe(thisYear);
      expect(result.breakdown.complete).toBe(false);
      expect(result.breakdown.throughDate).toBe(
        new Date().toISOString().slice(0, 10),
      );
    });
  });
});
