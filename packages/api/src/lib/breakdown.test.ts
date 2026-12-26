import { describe, expect, it } from "vitest";

import type { BreakdownInput, BreakdownOrg, BreakdownPost } from "./breakdown";
import {
  BREAKDOWN_DEFAULT_MINUTES,
  BREAKDOWN_MAX_CREW,
  BREAKDOWN_MAX_PLACES,
  BREAKDOWN_MAX_POSTS,
  breakdownThroughDate,
  buildBreakdown,
  weekIndex,
} from "./breakdown";

const orgs = new Map<number, BreakdownOrg>([
  [
    10,
    { id: 10, name: "The Mothership", regionId: 1, regionName: "Home Region" },
  ],
  [11, { id: 11, name: "The Forge", regionId: 1, regionName: "Home Region" }],
  [20, { id: 20, name: "The Yard", regionId: 2, regionName: "Elsewhere" }],
  [30, { id: 30, name: "Loose", regionId: null, regionName: null }],
]);

let nextId = 1;
const post = (
  date: string,
  orgId = 10,
  attendanceType: BreakdownPost["attendanceType"] = "pax",
  paxCount: number | null = null,
  extra: Partial<BreakdownPost> = {},
): BreakdownPost => ({
  eventInstanceId: nextId++,
  date,
  orgId,
  attendanceType,
  paxCount,
  title: null,
  startTime: null,
  endTime: null,
  location: null,
  ...extra,
});

const input = (overrides: Partial<BreakdownInput> = {}): BreakdownInput => ({
  year: 2024,
  today: "2025-02-01",
  user: { id: 7, f3Name: "Test Pax", avatarUrl: null },
  posts: [],
  orgs,
  history: {
    postsBeforeYear: 0,
    previousYearPosts: 0,
    startDate: null,
    firstPostDate: null,
    firstPostOrgId: null,
    firstLedDate: null,
  },
  crew: [],
  paxMet: 0,
  ...overrides,
});

describe("buildBreakdown", () => {
  it("tells an empty year without inventing anything", () => {
    const result = buildBreakdown(input());

    expect(result.totals).toEqual({
      posts: 0,
      qs: 0,
      coQs: 0,
      daysPosted: 0,
      aos: 0,
      regions: 0,
      paxMet: 0,
      minutes: 0,
    });
    expect(result.months).toEqual(Array.from({ length: 12 }, () => 0));
    expect(result.weekdays).toEqual(Array.from({ length: 7 }, () => 0));
    expect(result.postDates).toEqual([]);
    expect(result.posts).toEqual([]);
    expect(result.streak).toEqual({ longestWeeks: 0, bestWeekPosts: 0 });
    expect(result.places).toEqual([]);
    expect(result.home).toBeNull();
    expect(result.lifetime).toMatchObject({ yearsIn: 0, isFirstYear: false });
    expect(result.leading).toEqual({
      count: 0,
      firstEverDate: null,
      firstThisYear: false,
      biggestPaxCount: null,
    });
  });

  it("counts posts by month and by weekday, Sunday first", () => {
    const result = buildBreakdown(
      input({
        posts: [
          post("2024-01-01"), // a Monday
          post("2024-01-06"), // a Saturday
          post("2024-12-29"), // a Sunday
        ],
      }),
    );

    expect(result.months[0]).toBe(2);
    expect(result.months[11]).toBe(1);
    expect(result.weekdays).toEqual([1, 1, 0, 0, 0, 0, 1]);
  });

  it("counts two workouts on one date as two posts and one day", () => {
    const result = buildBreakdown(
      input({ posts: [post("2024-03-02", 10), post("2024-03-02", 11)] }),
    );

    expect(result.totals.posts).toBe(2);
    expect(result.totals.daysPosted).toBe(1);
    expect(result.postDates).toEqual(["2024-03-02"]);
  });

  it("returns post dates oldest first", () => {
    const result = buildBreakdown(
      input({ posts: [post("2024-05-09"), post("2024-01-03")] }),
    );

    expect(result.postDates).toEqual(["2024-01-03", "2024-05-09"]);
  });

  it("lists each post oldest first, with where, how and the headcount", () => {
    const later = post("2024-05-09", 11, "q", 14, {
      title: "  Leg Day  ",
      startTime: "0530",
    });
    const sameDaySecond = post("2024-01-03", 11, "co_q", null, {
      title: "   ",
      startTime: "5:30am",
    });
    const sameDayFirst = post("2024-01-03", 10);
    // Given out of order: the earlier id on a shared date comes first
    sameDayFirst.eventInstanceId = sameDaySecond.eventInstanceId - 1000;
    const result = buildBreakdown(
      input({ posts: [later, sameDaySecond, sameDayFirst] }),
    );

    // A title is trimmed, and a blank one or an unreadable time is null
    expect(result.posts).toEqual([
      {
        date: "2024-01-03",
        orgId: 10,
        attendanceType: "pax",
        paxCount: null,
        startTime: null,
        title: null,
      },
      {
        date: "2024-01-03",
        orgId: 11,
        attendanceType: "co_q",
        paxCount: null,
        startTime: null,
        title: null,
      },
      {
        date: "2024-05-09",
        orgId: 11,
        attendanceType: "q",
        paxCount: 14,
        startTime: "0530",
        title: "Leg Day",
      },
    ]);
  });

  it("adds up the minutes from recorded times, or an hour without them", () => {
    const timed = (startTime: string | null, endTime: string | null) =>
      post("2024-03-01", 10, "pax", null, { startTime, endTime });
    const minutes = (...posts: BreakdownPost[]) =>
      buildBreakdown(input({ posts })).totals.minutes;

    expect(minutes(timed("0530", "0615"))).toBe(45);
    expect(minutes(timed("0700", "0800"), timed("0530", "0615"))).toBe(105);
    expect(minutes(timed("0600", "1000"))).toBe(240);
    // No times, one time, the end not after the start, over four hours, or
    // a time that is not HHMM: each counts the default
    expect(minutes(timed(null, null))).toBe(BREAKDOWN_DEFAULT_MINUTES);
    expect(minutes(timed("0530", null))).toBe(BREAKDOWN_DEFAULT_MINUTES);
    expect(minutes(timed("0615", "0530"))).toBe(BREAKDOWN_DEFAULT_MINUTES);
    expect(minutes(timed("0530", "0530"))).toBe(BREAKDOWN_DEFAULT_MINUTES);
    expect(minutes(timed("0600", "1001"))).toBe(BREAKDOWN_DEFAULT_MINUTES);
    expect(minutes(timed("0530", "2460"))).toBe(BREAKDOWN_DEFAULT_MINUTES);
    expect(minutes(timed("5:30", "6:15"))).toBe(BREAKDOWN_DEFAULT_MINUTES);
  });

  it("caps the post list without changing the totals", () => {
    const many = Array.from({ length: BREAKDOWN_MAX_POSTS + 5 }, () =>
      post("2024-03-02"),
    );
    const result = buildBreakdown(input({ posts: many }));

    expect(result.posts).toHaveLength(BREAKDOWN_MAX_POSTS);
    expect(result.totals.posts).toBe(BREAKDOWN_MAX_POSTS + 5);
  });

  it("tells a Q from a co-Q and counts both as leading", () => {
    const result = buildBreakdown(
      input({
        posts: [
          post("2024-02-01", 10, "q", 12),
          post("2024-02-08", 10, "co_q", 31),
          post("2024-02-15", 10, "pax", 99),
        ],
        history: {
          postsBeforeYear: 40,
          previousYearPosts: 30,
          startDate: null,
          firstPostDate: "2022-06-04",
          firstPostOrgId: 11,
          firstLedDate: "2023-04-01",
        },
      }),
    );

    expect(result.totals).toMatchObject({ posts: 3, qs: 1, coQs: 1 });
    expect(result.leading).toEqual({
      count: 2,
      firstEverDate: "2023-04-01",
      firstThisYear: false,
      // The 99 was a workout he only attended
      biggestPaxCount: 31,
    });
    expect(result.places[0]).toMatchObject({ posts: 3, led: 2 });
  });

  it("marks the year he first led", () => {
    const result = buildBreakdown(
      input({
        posts: [post("2024-09-07", 10, "q")],
        history: {
          postsBeforeYear: 5,
          previousYearPosts: 5,
          startDate: null,
          firstPostDate: "2023-01-07",
          firstPostOrgId: 10,
          firstLedDate: "2024-09-07",
        },
      }),
    );

    expect(result.leading.firstThisYear).toBe(true);
    expect(result.leading.biggestPaxCount).toBeNull();
  });

  it("ranks places by posts and names the first his home", () => {
    const result = buildBreakdown(
      input({
        posts: [
          post("2024-01-02", 20),
          post("2024-01-03", 11),
          post("2024-01-04", 11),
          post("2024-01-05", 30),
        ],
      }),
    );

    expect(result.places.map((place) => place.orgId)).toEqual([11, 20, 30]);
    expect(result.home).toMatchObject({
      orgId: 11,
      name: "The Forge",
      regionId: 1,
      regionName: "Home Region",
      posts: 2,
    });
    expect(result.totals.aos).toBe(3);
    // The org with no region adds none
    expect(result.totals.regions).toBe(2);
  });

  it("puts a place where most of his posts there met", () => {
    const park = { id: 7, latitude: 43.61, longitude: -116.2 };
    const school = { id: 3, latitude: 43.7, longitude: -116.3 };
    const at = (location: BreakdownPost["location"], orgId = 11) =>
      post("2024-02-01", orgId, "pax", null, { location });
    const result = buildBreakdown(
      input({
        posts: [
          at(park),
          at(park),
          at(school),
          at(null),
          // 20: one each, so the lower location id; 10: none on record
          at(park, 20),
          at(school, 20),
          at(null, 10),
        ],
      }),
    );
    const place = (orgId: number) =>
      result.places.find((each) => each.orgId === orgId);

    expect(place(11)).toMatchObject({ latitude: 43.61, longitude: -116.2 });
    expect(place(20)).toMatchObject({ latitude: 43.7, longitude: -116.3 });
    expect(place(10)).toMatchObject({ latitude: null, longitude: null });
  });

  it("breaks a tie between places by the lower org id", () => {
    const result = buildBreakdown(
      input({ posts: [post("2024-01-02", 20), post("2024-01-03", 10)] }),
    );

    expect(result.places.map((place) => place.orgId)).toEqual([10, 20]);
  });

  it("caps the places it returns but still counts them all", () => {
    const many = Array.from({ length: BREAKDOWN_MAX_PLACES + 5 }, (_, index) =>
      post("2024-06-01", 1000 + index),
    );
    const result = buildBreakdown(input({ posts: many }));

    expect(result.places).toHaveLength(BREAKDOWN_MAX_PLACES);
    expect(result.totals.aos).toBe(BREAKDOWN_MAX_PLACES + 5);
  });

  it("caps the crew it returns", () => {
    const crew = Array.from({ length: BREAKDOWN_MAX_CREW + 3 }, (_, index) => ({
      userId: index + 1,
      f3Name: `Pax ${index}`,
      avatarUrl: null,
      together: 50 - index,
      dates: ["2024-01-02"],
    }));
    const result = buildBreakdown(input({ crew, paxMet: 40 }));

    expect(result.crew).toHaveLength(BREAKDOWN_MAX_CREW);
    expect(result.crew[0]).toMatchObject({
      userId: 1,
      dates: ["2024-01-02"],
    });
    expect(result.totals.paxMet).toBe(40);
  });

  it("finds the longest run of back-to-back weeks and the best week", () => {
    const result = buildBreakdown(
      input({
        // Out of order, as the database may return them: three weeks running,
        // then a gap and two more, with three posts in the first of those
        posts: [
          post("2024-01-15"),
          post("2024-03-04"),
          post("2024-01-01"),
          post("2024-03-11"),
          post("2024-01-14"), // the Sunday that ends the second week
          post("2024-03-08"),
          post("2024-03-06"),
        ],
      }),
    );

    expect(result.streak).toEqual({ longestWeeks: 3, bestWeekPosts: 3 });
  });

  it("puts Sunday in the week that began the Monday before", () => {
    expect(weekIndex("2024-01-07")).toBe(weekIndex("2024-01-01"));
    expect(weekIndex("2024-01-08")).toBe(weekIndex("2024-01-01") + 1);
  });

  it("places the year in his time in F3", () => {
    const result = buildBreakdown(
      input({
        posts: [post("2024-04-01"), post("2024-04-02")],
        history: {
          postsBeforeYear: 120,
          previousYearPosts: 80,
          startDate: null,
          firstPostDate: "2022-11-05",
          firstPostOrgId: 11,
          firstLedDate: null,
        },
      }),
    );

    expect(result.lifetime).toEqual({
      postsThroughYear: 122,
      firstPostDate: "2022-11-05",
      firstPostAoName: "The Forge",
      yearsIn: 3,
      isFirstYear: false,
    });
    expect(result.previousYear).toEqual({ posts: 80 });
  });

  it("counts his years from the start date on his profile", () => {
    // He started in 2015; his region only began recording here in 2024
    const history = {
      postsBeforeYear: 0,
      previousYearPosts: 0,
      startDate: "2015-03-07",
      firstPostDate: "2024-08-10",
      firstPostOrgId: 20,
      firstLedDate: null,
    };
    const result = buildBreakdown(
      input({ posts: [post("2024-08-10", 20)], history }),
    );

    expect(result.lifetime).toMatchObject({
      firstPostDate: "2024-08-10",
      yearsIn: 10,
      isFirstYear: false,
    });

    // A year before he says he started is no year of his, never a negative
    const early = buildBreakdown(
      input({ year: 2013, today: "2014-02-01", history }),
    );
    expect(early.lifetime).toMatchObject({ yearsIn: 0, isFirstYear: false });

    // And the year he names is his first, whatever was recorded
    const first = buildBreakdown(
      input({ year: 2015, today: "2016-02-01", history }),
    );
    expect(first.lifetime).toMatchObject({ yearsIn: 1, isFirstYear: true });
  });

  it("does not count a start date that is still to come", () => {
    const history = {
      postsBeforeYear: 0,
      previousYearPosts: 0,
      startDate: "2024-09-01",
      firstPostDate: null,
      firstPostOrgId: null,
      firstLedDate: null,
    };
    // Told as of the day before he says he started
    const before = buildBreakdown(input({ today: "2024-08-31", history }));
    expect(before.lifetime).toMatchObject({ yearsIn: 0, isFirstYear: false });

    // And on the day itself
    const on = buildBreakdown(input({ today: "2024-09-01", history }));
    expect(on.lifetime).toMatchObject({ yearsIn: 1, isFirstYear: true });

    // With posts already on record, his first post stands in until then
    const posted = buildBreakdown(
      input({
        today: "2024-08-31",
        history: { ...history, firstPostDate: "2022-11-05" },
      }),
    );
    expect(posted.lifetime).toMatchObject({ yearsIn: 3, isFirstYear: false });
  });

  it("leaves the first AO unnamed when its org was not read", () => {
    const result = buildBreakdown(
      input({
        history: {
          postsBeforeYear: 4,
          previousYearPosts: 0,
          startDate: null,
          firstPostDate: "2022-11-05",
          firstPostOrgId: 999,
          firstLedDate: null,
        },
      }),
    );

    expect(result.lifetime).toMatchObject({
      firstPostDate: "2022-11-05",
      firstPostAoName: null,
    });
  });

  it("knows a first year", () => {
    const result = buildBreakdown(
      input({
        posts: [post("2024-08-10", 20)],
        history: {
          postsBeforeYear: 0,
          previousYearPosts: 0,
          startDate: null,
          firstPostDate: "2024-08-10",
          firstPostOrgId: 20,
          firstLedDate: null,
        },
      }),
    );

    expect(result.lifetime).toMatchObject({
      yearsIn: 1,
      isFirstYear: true,
      firstPostAoName: "The Yard",
    });
  });

  it("says whether the year is over, and through which date it counted", () => {
    const during = buildBreakdown(input({ today: "2024-07-04" }));
    expect(during.complete).toBe(false);
    expect(during.throughDate).toBe("2024-07-04");

    const lastDay = buildBreakdown(input({ today: "2024-12-31" }));
    expect(lastDay.complete).toBe(false);
    expect(lastDay.throughDate).toBe("2024-12-31");

    const after = buildBreakdown(input({ today: "2025-01-01" }));
    expect(after.complete).toBe(true);
    expect(after.throughDate).toBe("2024-12-31");
  });
});

describe("breakdownThroughDate", () => {
  it("is today inside the year and December 31 after it", () => {
    expect(breakdownThroughDate(2024, "2024-02-29")).toBe("2024-02-29");
    expect(breakdownThroughDate(2024, "2026-05-01")).toBe("2024-12-31");
  });
});
