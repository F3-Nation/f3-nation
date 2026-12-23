import { describe, expect, it } from "vitest";

import {
  bestMonth,
  breakdownScenes,
  breakdownYearFromPath,
  defaultBreakdownYear,
  favoriteWeekday,
  longDate,
  paxName,
  percent,
  plural,
  versusLastYear,
} from "@/lib/breakdown/story";
import { breakdownFixture } from "./fixture";

const at = (iso: string) => new Date(`${iso}T12:00:00Z`);

describe("defaultBreakdownYear", () => {
  it("is this year once December is here", () => {
    expect(defaultBreakdownYear(at("2026-12-01"))).toBe(2026);
    expect(defaultBreakdownYear(at("2026-12-31"))).toBe(2026);
  });

  it("is last year from January through November", () => {
    expect(defaultBreakdownYear(at("2027-01-01"))).toBe(2026);
    expect(defaultBreakdownYear(at("2027-11-30"))).toBe(2026);
  });
});

describe("breakdownYearFromPath", () => {
  const now = at("2026-06-15");

  it("takes a year from the first year through this one", () => {
    expect(breakdownYearFromPath("2011", now)).toBe(2011);
    expect(breakdownYearFromPath("2024", now)).toBe(2024);
    expect(breakdownYearFromPath("2026", now)).toBe(2026);
  });

  it.each(["", "abc", "20255", "2025.5", "-2025", " 2025", "2010", "2027"])(
    "refuses %j",
    (segment) => {
      expect(breakdownYearFromPath(segment, now)).toBeNull();
    },
  );
});

describe("breakdownScenes", () => {
  it("shows every scene for a full year", () => {
    expect(breakdownScenes(breakdownFixture())).toEqual([
      "count",
      "months",
      "weekdays",
      "streak",
      "places",
      "home",
      "crew",
      "led",
      "finale",
    ]);
  });

  it("has no scenes for a year without posts", () => {
    const empty = breakdownFixture();
    empty.totals.posts = 0;
    expect(breakdownScenes(empty)).toEqual([]);
  });

  it("leaves out a scene with nothing to show", () => {
    const thin = breakdownFixture({
      streak: { longestWeeks: 1, bestWeekPosts: 1 },
      home: null,
      crew: [],
      leading: {
        count: 0,
        firstEverDate: null,
        firstThisYear: false,
        biggestPaxCount: null,
      },
    });
    thin.places = thin.places.slice(0, 1);
    expect(breakdownScenes(thin)).toEqual([
      "count",
      "months",
      "weekdays",
      "finale",
    ]);
  });
});

describe("wording", () => {
  it("names the busiest month and weekday, the earliest on a tie", () => {
    const breakdown = breakdownFixture();
    expect(bestMonth(breakdown)).toEqual({ name: "July", posts: 12 });
    expect(favoriteWeekday(breakdown)).toEqual({
      name: "Wednesday",
      posts: 30,
    });
    const tied = breakdownFixture({
      months: [3, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    });
    expect(bestMonth(tied).name).toBe("January");
  });

  it("counts with the right word", () => {
    expect(plural(1, "post")).toBe("1 post");
    expect(plural(2, "post")).toBe("2 posts");
    expect(plural(1200, "man", "men")).toBe("1,200 men");
    expect(plural(1, "man", "men")).toBe("1 man");
  });

  it("writes a date out without slipping a day", () => {
    expect(longDate("2021-03-04")).toBe("March 4, 2021");
    expect(longDate("2024-01-01")).toBe("January 1, 2024");
  });

  it("gives a share as a whole percent", () => {
    expect(percent(43, 96)).toBe(45);
    expect(percent(5, 0)).toBe(0);
    expect(percent(9, 3)).toBe(100);
  });

  it("compares with last year", () => {
    expect(versusLastYear(breakdownFixture())).toBe("16 more than 2024.");
    expect(
      versusLastYear(breakdownFixture({ previousYear: { posts: 100 } })),
    ).toBe("4 fewer than 2024.");
    expect(
      versusLastYear(breakdownFixture({ previousYear: { posts: 96 } })),
    ).toBe("Dead even with 2024.");
    expect(
      versusLastYear(breakdownFixture({ previousYear: { posts: 0 } })),
    ).toBeNull();
  });

  it("has a name for a man without one", () => {
    expect(paxName(" Hammer ")).toBe("Hammer");
    expect(paxName(null)).toBe("A PAX");
    expect(paxName("  ")).toBe("A PAX");
  });
});
