import { describe, expect, it } from "vitest";

import {
  AO_COLORS,
  buildBreakdownView,
  dayOfYear,
  yearAhead,
} from "@/lib/breakdown/view";
import { viewFixture, yearFixture } from "./year-fixture";

describe("dayOfYear", () => {
  it("is 0 on January 1 and counts a leap day", () => {
    expect(dayOfYear("2025-01-01")).toBe(0);
    expect(dayOfYear("2025-12-31")).toBe(364);
    expect(dayOfYear("2024-12-31")).toBe(365);
  });
});

describe("buildBreakdownView", () => {
  const breakdown = yearFixture();
  const view = buildBreakdownView(
    breakdown,
    yearFixture({ year: 2024, every: 5 }),
  );

  it("keeps the API's own numbers", () => {
    expect(view.year).toBe(2025);
    expect(view.totals.posts).toBe(breakdown.totals.posts);
    expect(view.totals.qs).toBe(breakdown.leading.count);
    expect(view.totals.paxMet).toBe(breakdown.totals.paxMet);
    expect(view.streak.weeks).toBe(breakdown.streak.longestWeeks);
    expect(view.streak.bestWeekPosts).toBe(breakdown.streak.bestWeekPosts);
    expect(view.allTimePosts).toBe(breakdown.lifetime.postsThroughYear);
    expect(view.pax).toEqual({ displayName: "Sandbag", photoUrl: null });
  });

  it("lays the year out by day", () => {
    expect(view.daysInYear).toBe(365);
    expect(view.daysElapsed).toBe(365);
    expect(view.days).toHaveLength(365);
    expect(view.days[0]).toMatchObject({
      date: "2025-01-01",
      posts: 0,
      weekday: 3,
      future: false,
    });
    expect(view.days[1]).toMatchObject({
      date: "2025-01-02",
      posts: 1,
      aoKey: "org-1",
      color: AO_COLORS[0],
    });
    expect(view.days.reduce((sum, day) => sum + day.posts, 0)).toBe(
      view.totals.posts,
    );
    expect(view.days.filter((day) => day.q)).toHaveLength(view.q.count);
  });

  it("lays the year out by Monday-to-Sunday week", () => {
    // 2025 starts on a Wednesday, so its first week starts in December
    expect(view.weeks[0]).toMatchObject({
      start: "2024-12-30",
      firstDayOfYear: 0,
    });
    expect(view.weeks[1]).toMatchObject({
      start: "2025-01-06",
      firstDayOfYear: 5,
    });
    expect(view.weeks.reduce((sum, week) => sum + week.posts, 0)).toBe(
      view.totals.posts,
    );
    expect(view.totals.totalWeeks).toBe(view.weeks.length);
    for (const post of view.posts) {
      expect(view.weeks[post.week]!.start <= post.date).toBe(true);
    }
  });

  it("finds the same longest run of weeks the API reports", () => {
    // A post every 4 days misses only the last, three-day week of the year
    expect(view.weeks).toHaveLength(53);
    expect(view.streak.weeks).toBe(52);
    expect(view.streak.startDayOfYear).toBe(0);
    expect(view.streak.endDayOfYear).toBe(361);
    expect(view.streak.current).toBe(0);
    expect(view.streak.longestGapDays).toBe(3);
  });

  it("names and colours the AOs by rank, home first", () => {
    expect(view.aos.map((ao) => ao.name)).toEqual(
      breakdown.places.map((place) => place.name),
    );
    expect(view.home).toBe(view.aos[0]);
    expect(view.home.color).toBe(AO_COLORS[0]);
    expect(view.aos[1]!.color).toBe(AO_COLORS[1]);
    expect(view.home.share).toBe(
      Math.round((view.home.posts / view.totals.posts) * 100),
    );
    expect(view.home.share).toBeGreaterThanOrEqual(50);
    expect(view.home.firstDate).toBe("2025-01-02");
    expect(view.home.lastDate! > "2025-12-01").toBe(true);
    expect(view.home.regionLabel).toBe("Riverside");
  });

  it("runs the AO race a week at a time to the final counts", () => {
    expect(view.aoRace.weekStarts).toHaveLength(view.weeks.length);
    for (const series of view.aoRace.series) {
      const ao = view.aos.find((each) => each.key === series.key)!;
      expect(series.cumulative).toHaveLength(view.weeks.length);
      expect(series.cumulative.at(-1)).toBe(ao.posts);
      expect([...series.cumulative].sort((a, b) => a - b)).toEqual(
        series.cumulative,
      );
    }
  });

  it("lists what he led, the biggest and where he leads most", () => {
    expect(view.q.led).toHaveLength(breakdown.leading.count);
    expect(view.q.biggest!.paxCount).toBe(breakdown.leading.biggestPaxCount);
    expect(view.q.byMonth.reduce((sum, n) => sum + n, 0)).toBe(view.q.count);
    expect(view.months.map((month) => month.qs)).toEqual(view.q.byMonth);
    expect(view.q.favoriteAo!.count).toBe(
      Math.max(...view.aos.map((ao) => ao.qs)),
    );
    expect(view.q.avgPax).toBeGreaterThan(0);
  });

  it("marks one best month and one best weekday", () => {
    expect(view.months.filter((month) => month.best)).toHaveLength(1);
    expect(view.weekdays.filter((day) => day.best)).toHaveLength(1);
    expect(view.months[0]).toMatchObject({
      label: "Jan",
      name: "January",
      future: false,
    });
    expect(view.weekdays.reduce((sum, day) => sum + day.posts, 0)).toBe(
      view.totals.posts,
    );
  });

  it("gives a nameless crew mate a stand-in and a share of his posts", () => {
    expect(view.crew.totalMet).toBe(breakdown.totals.paxMet);
    expect(view.crew.top[0]).toMatchObject({
      key: "user-100",
      displayName: "Hammer",
      photoUrl: "https://example.test/hammer.png",
      share: 60,
    });
    expect(view.crew.top[1]!.displayName).toBe("A PAX");
  });

  it("compares a finished year with all of last year", () => {
    const last = yearFixture({ year: 2024, every: 5 });
    expect(view.versus).toMatchObject({
      previousYear: 2024,
      throughSameDay: false,
    });
    expect(view.versus!.rows.map((row) => row.key)).toEqual([
      "posts",
      "qs",
      "aos",
      "activeWeeks",
      "paxMet",
      "hours",
    ]);
    expect(view.versus!.rows[0]).toMatchObject({
      current: breakdown.totals.posts,
      previous: last.totals.posts,
    });
    expect(view.versus!.rows[5]).toMatchObject({
      label: "Hours in the gloom",
      current: Math.round(breakdown.totals.minutes / 60),
      previous: Math.round(last.totals.minutes / 60),
    });
  });

  it("compares a year still going with last year as it stood that day", () => {
    const june = yearFixture({ throughDate: "2025-06-30" });
    const last = yearFixture({
      year: 2024,
      every: 5,
      throughDate: "2024-06-30",
    });
    const partial = buildBreakdownView(june, last);

    expect(partial.complete).toBe(false);
    expect(partial.daysElapsed).toBe(181);
    expect(partial.days[181]!.future).toBe(true);
    expect(partial.months[6]!.future).toBe(true);
    expect(partial.months[5]!.future).toBe(false);
    expect(partial.aoRace.weekStarts.length).toBe(partial.totals.totalWeeks);
    expect(partial.totals.totalWeeks).toBeLessThan(partial.weeks.length);
    expect(partial.versus!.throughSameDay).toBe(true);
    // The same six rows as a finished year, each from last year so far
    expect(partial.versus!.rows).toHaveLength(6);
    expect(partial.versus!.rows[0]!.previous).toBe(last.totals.posts);
    expect(partial.versus!.rows[4]).toMatchObject({
      key: "paxMet",
      current: june.totals.paxMet,
      previous: last.totals.paxMet,
    });
  });

  it("knows the bestie, the days they shared and three to guess from", () => {
    const top = view.crew.top[0]!;

    expect(view.crew.bestie).toBe(top);
    expect(view.crew.bestieClear).toBe(true);
    expect(top.days).toHaveLength(top.together);
    expect(top.days[0]).toBe(1);
    expect(top.firstTogether).toBe("2025-01-02");
    expect([...top.days].sort((a, b) => a - b)).toEqual(top.days);
    // The bestie and two men behind him, in an order that does not change
    expect(view.crew.guess).toHaveLength(3);
    expect(view.crew.guess).toContain(top);
    expect(view.crew.guess.map((mate) => mate.key)).toEqual(
      buildBreakdownView(breakdown).crew.guess.map((mate) => mate.key),
    );
  });

  it("names no clear bestie on a tie, or for one shared workout", () => {
    const tied = yearFixture();
    tied.crew[1]!.together = tied.crew[0]!.together;
    const tiedCrew = buildBreakdownView(tied).crew;
    expect(tiedCrew.bestieClear).toBe(false);
    // Still three to guess from: the men behind are fewer than the first
    expect(tiedCrew.guess).toHaveLength(3);

    const once = yearFixture({ crew: 1 });
    once.crew[0]!.together = 1;
    once.crew[0]!.dates = ["2025-01-02"];
    expect(buildBreakdownView(once).crew).toMatchObject({
      bestieClear: false,
      guess: [],
    });

    const alone = buildBreakdownView(yearFixture({ crew: 0 })).crew;
    expect(alone).toMatchObject({ bestie: null, bestieClear: false });

    const pair = buildBreakdownView(yearFixture({ crew: 1 })).crew;
    expect(pair).toMatchObject({ bestieClear: true, guess: [] });
  });

  it("maps where he posted: the located AOs, the route, regions and span", () => {
    const { map } = view;

    // Summit has no coordinates: it is on the route but not on the map
    expect(map.aos.map((ao) => ao.name)).toEqual([
      "The Depot",
      "Ironworks",
      "Quarry",
    ]);
    expect(map.aos[0]).toMatchObject({
      key: "org-1",
      coords: { lat: 35.2, lng: -80.8 },
      posts: view.home.posts,
      regionLabel: "Riverside",
    });
    expect(map.route.map((stop) => stop.name)).toEqual([
      "The Depot",
      "Ironworks",
      "Summit",
      "Quarry",
    ]);
    expect(map.route[0]!.date).toBe("2025-01-02");
    expect(map.regions.map((region) => region.label)).toEqual([
      "Riverside",
      "Highlands",
    ]);
    expect(map.regions.reduce((sum, region) => sum + region.posts, 0)).toBe(
      view.totals.posts,
    );
    // Ironworks (35.3, -80.9) to Quarry (35.1, -80.7) is about 18 miles
    expect(map.spanMiles).toBe(18);
  });

  it("has an empty map for a man whose AOs have no coordinates", () => {
    const nowhere = yearFixture({ aos: 1 });
    nowhere.places[0]!.latitude = null;
    nowhere.places[0]!.longitude = null;
    nowhere.places[0]!.regionName = null;

    expect(buildBreakdownView(nowhere).map).toMatchObject({
      aos: [],
      regions: [],
      spanMiles: 0,
    });
    expect(buildBreakdownView(nowhere).map.route).toHaveLength(1);
  });

  it("rounds his time to hours and carries each workout's name", () => {
    expect(view.totals.hours).toBe(Math.round(breakdown.totals.minutes / 60));
    expect(view.q.led[0]!.title).toMatch(/^Beatdown \d+$/);
    expect(view.posts.find((post) => !post.wasQ)!.title).toBeNull();
  });

  it("routes the AOs by first visit, not by rank", () => {
    const year = yearFixture();
    // Quarry, his lowest-ranked AO, becomes the first one he got to
    year.posts = [
      { ...year.posts[0]!, date: "2025-01-01", orgId: 4 },
      ...year.posts,
    ];

    expect(buildBreakdownView(year).map.route.map((stop) => stop.name)).toEqual(
      ["Quarry", "The Depot", "Ironworks", "Summit"],
    );
  });

  it("counts a day with two posts, in the first one's AO", () => {
    const year = yearFixture();
    const first = year.posts[0]!;
    year.posts = [first, { ...first, orgId: 2 }, ...year.posts.slice(1)];
    const view = buildBreakdownView(year);

    expect(view.totals.doubleDays).toBe(1);
    expect(view.days[1]).toMatchObject({ posts: 2, aoKey: "org-1" });
  });

  it.each([null, "", "   "])(
    "calls a man whose own F3 name is %j A PAX",
    (f3Name) => {
      expect(buildBreakdownView(yearFixture({ f3Name })).pax.displayName).toBe(
        "A PAX",
      );
    },
  );

  it("trims the name he does have", () => {
    expect(
      buildBreakdownView(yearFixture({ f3Name: " Sandbag " })).pax.displayName,
    ).toBe("Sandbag");
  });

  it("holds a year still going against zero when last year had nothing by that day", () => {
    const going = yearFixture({ year: 2026, throughDate: "2026-03-10" });
    // he first posted last October: the read is good, the count is none
    const last = yearFixture({ year: 2025, throughDate: "2025-03-10" });
    last.totals.posts = 0;
    last.postDates = [];

    const versus = buildBreakdownView(going, last).versus;

    expect(versus).toMatchObject({ previousYear: 2025, throughSameDay: true });
    expect(versus!.rows[0]).toMatchObject({
      key: "posts",
      current: going.totals.posts,
      previous: 0,
    });
    expect(versus!.rows[3]).toMatchObject({ key: "activeWeeks", previous: 0 });
  });

  it("reads last year through the same day only while this year is going", () => {
    const going = yearFixture({ year: 2026, throughDate: "2026-06-30" });
    const over = yearFixture({ year: 2026 });
    const lastToDate = yearFixture({ year: 2025, throughDate: "2025-06-30" });

    // whatever last year's read says of itself, it is this year that decides
    expect(
      buildBreakdownView(going, { ...lastToDate, complete: true }).versus!
        .throughSameDay,
    ).toBe(true);
    expect(
      buildBreakdownView(over, { ...lastToDate, complete: false }).versus!
        .throughSameDay,
    ).toBe(false);
  });

  it("knows what year it is today, and never one before the year shown", () => {
    const old = yearFixture({ year: 2023 });
    const going = yearFixture({ year: 2026, throughDate: "2026-06-30" });

    expect(buildBreakdownView(old, null, 2026).currentYear).toBe(2026);
    expect(yearAhead(buildBreakdownView(old, null, 2026))).toBe(2026);
    expect(yearAhead(buildBreakdownView(old, null, 2024))).toBe(2024);
    expect(yearAhead(buildBreakdownView(going, null, 2026))).toBe(2027);
    // left out, it is the soonest it can be
    expect(buildBreakdownView(old).currentYear).toBe(2024);
    expect(buildBreakdownView(going).currentYear).toBe(2026);
    expect(buildBreakdownView(old, null, 2020).currentYear).toBe(2023);
  });

  it("has no comparison without last year", () => {
    expect(buildBreakdownView(breakdown).versus).toBeNull();
    expect(buildBreakdownView(breakdown, null).versus).toBeNull();
    const rookie = viewFixture({ postsBefore: 0 });
    expect(rookie.versus).toBeNull();
    expect(rookie.isFirstYear).toBe(true);
  });

  it("handles a man who never led and posts at one AO", () => {
    const quiet = viewFixture({ leadEvery: 0, aos: 1, crew: 0 });
    expect(quiet.q).toMatchObject({
      count: 0,
      led: [],
      biggest: null,
      favoriteAo: null,
      firstEver: null,
      vqThisYear: false,
      avgPax: 0,
    });
    expect(quiet.aos).toHaveLength(1);
    expect(quiet.home.share).toBe(100);
    expect(quiet.crew.top).toEqual([]);
  });

  it("draws a post at an AO past the place list without a name", () => {
    const odd = yearFixture();
    odd.posts = [
      ...odd.posts,
      {
        date: "2025-12-30",
        orgId: 999,
        attendanceType: "pax",
        paxCount: null,
        startTime: null,
        title: null,
      },
    ];
    const last = buildBreakdownView(odd).posts.at(-1)!;
    expect(last).toMatchObject({
      aoKey: "org-999",
      aoName: "An AO",
      color: AO_COLORS.at(-1),
    });
  });
});
