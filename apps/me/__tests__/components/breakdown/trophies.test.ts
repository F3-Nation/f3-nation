import { describe, expect, it } from "vitest";

import type { Trophy } from "@/lib/breakdown/trophies";
import type { BreakdownView } from "@/lib/breakdown/view";
import {
  DROP,
  FIRST_DROP,
  layCase,
} from "@/components/breakdown/scenes/trophies/trophies";
import { buildTrophies } from "@/lib/breakdown/trophies";
import { viewFixture } from "../../lib/breakdown/year-fixture";

/**
 * A year with nothing in the case: one of everything, six months short of
 * the year's end, so each test can lift the one number it is about.
 */
function bare(): BreakdownView {
  const view = viewFixture({
    throughDate: "2025-01-02",
    leadEvery: 0,
    aos: 1,
    crew: 0,
  });
  return {
    ...view,
    totals: { ...view.totals, paxMet: 5 },
    posts: view.posts.map((post) => ({ ...post, paxCount: 9 })),
  };
}

type Totals = BreakdownView["totals"];
const withTotals = (totals: Partial<Totals>): BreakdownView => {
  const view = bare();
  return { ...view, totals: { ...view.totals, ...totals } };
};
const withStreak = (streak: Partial<BreakdownView["streak"]>) => {
  const view = bare();
  return { ...view, streak: { ...view.streak, ...streak } };
};
const withQ = (q: Partial<BreakdownView["q"]>): BreakdownView => {
  const view = bare();
  return { ...view, q: { ...view.q, ...q } };
};
/**
 * Posts in each of the first `posted` months, of `elapsed` begun. The year
 * is over when all twelve have, unless the test says December is under way.
 */
const withMonths = (
  elapsed: number,
  posted: number,
  complete = elapsed === 12,
): BreakdownView => {
  const view = bare();
  return {
    ...view,
    complete,
    months: view.months.map((month, index) => ({
      ...month,
      posts: index < posted ? 3 : 0,
      future: index >= elapsed,
    })),
  };
};
const withHeadcounts = (...counts: (number | null)[]): BreakdownView => {
  const view = bare();
  const post = view.posts[0];
  if (!post) throw new Error("no post");
  return {
    ...view,
    posts: counts.map((paxCount) => ({ ...post, paxCount })),
  };
};

const trophy = (view: BreakdownView, id: string): Trophy => {
  const found = buildTrophies(view).find((each) => each.id === id);
  if (!found) throw new Error(`no trophy ${id}`);
  return found;
};

/** Every number past every bar. */
function everything(): BreakdownView {
  const view = viewFixture();
  const post = view.posts[0];
  if (!post) throw new Error("no post");
  return {
    ...view,
    totals: {
      ...view.totals,
      posts: 140,
      aos: 11,
      regions: 4,
      paxMet: 180,
      doubleDays: 2,
    },
    streak: { ...view.streak, weeks: 30, bestWeekPosts: 6 },
    q: { ...view.q, count: 14, vqThisYear: true },
    posts: [...view.posts, { ...post, paxCount: 52 }],
  };
}

describe("buildTrophies", () => {
  it("has the same twelve trophies for every man", () => {
    const ids = [
      "centurion",
      "double-down",
      "every-month",
      "everybody",
      "fifty",
      "four-corners",
      "full-week",
      "iron-streak",
      "numbers",
      "q-dozen",
      "road-warrior",
      "vq",
    ];
    for (const view of [bare(), viewFixture(), everything()]) {
      expect(
        buildTrophies(view)
          .map((each) => each.id)
          .sort(),
      ).toEqual(ids);
    }
  });

  it("leaves a rookie with one post an empty case, in the order to chase", () => {
    const view = viewFixture({
      throughDate: "2025-01-02",
      leadEvery: 0,
      aos: 1,
      crew: 0,
      postsBefore: 0,
    });
    expect(view.totals.posts).toBe(1);

    const trophies = buildTrophies(view);
    expect(trophies.filter((each) => each.earned)).toEqual([]);
    // gold first, then silver, then bronze, each in the order they are kept
    expect(trophies.map((each) => [each.title, each.tier])).toEqual([
      ["Centurion", "gold"],
      ["Every Month", "gold"],
      ["Four Corners", "gold"],
      ["Dozen Qs", "gold"],
      ["Fifty Strong", "silver"],
      ["Iron Streak", "silver"],
      ["Full Send", "silver"],
      ["Took the Q", "silver"],
      ["Knows Everybody", "silver"],
      ["Road Warrior", "bronze"],
      ["Double Down", "bronze"],
      ["Strength in Numbers", "bronze"],
    ]);
    expect(trophies.map((each) => each.detail)).toEqual([
      "Post 100 times in a year",
      "Post in every month of the year",
      "Post in 4 different regions",
      "Lead 12 beatdowns in a year",
      "Post 50 times in a year",
      "Post 12 weeks in a row",
      "Post 5 times in one week",
      "Lead a beatdown",
      "Post with 100 different men",
      "Post at 5 different AOs",
      "Post twice in one day",
      "Post at a beatdown of 40 or more",
    ]);
  });

  it("lights every one for the man who did it all", () => {
    const trophies = buildTrophies(everything());
    expect(trophies.every((each) => each.earned)).toBe(true);
    expect(trophies.map((each) => [each.title, each.tier])).toEqual([
      ["Centurion", "gold"],
      ["Iron Streak", "gold"],
      ["Every Month", "gold"],
      ["Four Corners", "gold"],
      ["VQ", "gold"],
      ["Dozen Qs", "gold"],
      ["Fifty Strong", "silver"],
      ["Road Warrior", "silver"],
      ["Full Send", "silver"],
      ["Knows Everybody", "silver"],
      ["Double Down", "bronze"],
      ["Strength in Numbers", "bronze"],
    ]);
    expect(trophies.map((each) => each.detail)).toEqual([
      "140 posts in 2025",
      "30 weeks in a row without a miss",
      "Posted in all 12 months",
      "Posted in 4 regions",
      "Led your first beatdown",
      "Led 14 beatdowns",
      "140 posts in 2025",
      "Posted at 11 AOs",
      "6 posts in a single week",
      "Posted with 180 different men",
      "Two beatdowns in a day, 2 times",
      "Stood in a circle of 52",
    ]);
  });

  it("puts the earned ahead of the locked, best metal first", () => {
    const trophies = buildTrophies(viewFixture());
    const earned = trophies.map((each) => each.earned);
    expect(earned.lastIndexOf(true)).toBeLessThan(earned.indexOf(false));
    // 91 posts, a year-long streak, every month, and 11 times in front
    expect(
      trophies.filter((each) => each.earned).map((each) => each.title),
    ).toEqual(["Iron Streak", "Every Month", "Fifty Strong", "Took the Q"]);
    expect(trophies.find((each) => !each.earned)?.title).toBe("Centurion");
  });

  it("gives Centurion at 100 posts", () => {
    expect(trophy(withTotals({ posts: 99 }), "centurion")).toMatchObject({
      earned: false,
      tier: "gold",
      detail: "Post 100 times in a year",
    });
    expect(trophy(withTotals({ posts: 100 }), "centurion")).toMatchObject({
      earned: true,
      detail: "100 posts in 2025",
    });
  });

  it("gives Fifty Strong at 50 posts", () => {
    expect(trophy(withTotals({ posts: 49 }), "fifty").earned).toBe(false);
    expect(trophy(withTotals({ posts: 50 }), "fifty")).toMatchObject({
      earned: true,
      tier: "silver",
      detail: "50 posts in 2025",
    });
  });

  it("gives Iron Streak at 12 weeks in a row, and in gold at 26", () => {
    expect(trophy(withStreak({ weeks: 11 }), "iron-streak")).toMatchObject({
      earned: false,
      tier: "silver",
      detail: "Post 12 weeks in a row",
    });
    expect(trophy(withStreak({ weeks: 12 }), "iron-streak")).toMatchObject({
      earned: true,
      tier: "silver",
      detail: "12 weeks in a row without a miss",
    });
    expect(trophy(withStreak({ weeks: 25 }), "iron-streak").tier).toBe(
      "silver",
    );
    expect(trophy(withStreak({ weeks: 26 }), "iron-streak")).toMatchObject({
      earned: true,
      tier: "gold",
    });
  });

  it("gives Every Month for a post in each month gone by, from six on", () => {
    expect(trophy(withMonths(12, 12), "every-month")).toMatchObject({
      earned: true,
      tier: "gold",
      detail: "Posted in all 12 months",
    });
    expect(trophy(withMonths(12, 11), "every-month")).toMatchObject({
      earned: false,
      detail: "Post in every month of the year",
    });
    // a year still going: the months to come don't count against him
    expect(trophy(withMonths(6, 6), "every-month")).toMatchObject({
      earned: true,
      detail: "Posted in all 6 months",
    });
    expect(trophy(withMonths(5, 5), "every-month").earned).toBe(false);
  });

  it("never counts the month under way against him before he posts in it", () => {
    // eleven months posted, and December just begun
    expect(trophy(withMonths(12, 11, false), "every-month")).toMatchObject({
      earned: true,
      detail: "Posted in all 11 months",
    });
    expect(trophy(withMonths(7, 6), "every-month")).toMatchObject({
      earned: true,
      detail: "Posted in all 6 months",
    });
    // the month under way is no help toward the six
    expect(trophy(withMonths(6, 5), "every-month").earned).toBe(false);
    // a finished year with an empty December is a month missed
    expect(trophy(withMonths(12, 11, true), "every-month").earned).toBe(false);
    // and so is an earlier month, with the year still going
    const gap = withMonths(8, 8);
    gap.months[3]!.posts = 0;
    expect(trophy(gap, "every-month").earned).toBe(false);
  });

  it("gives Road Warrior at 5 AOs, and in silver at 10", () => {
    expect(trophy(withTotals({ aos: 4 }), "road-warrior")).toMatchObject({
      earned: false,
      tier: "bronze",
      detail: "Post at 5 different AOs",
    });
    expect(trophy(withTotals({ aos: 5 }), "road-warrior")).toMatchObject({
      earned: true,
      tier: "bronze",
      detail: "Posted at 5 AOs",
    });
    expect(trophy(withTotals({ aos: 9 }), "road-warrior").tier).toBe("bronze");
    expect(trophy(withTotals({ aos: 10 }), "road-warrior").tier).toBe("silver");
  });

  it("gives Four Corners at 4 regions", () => {
    expect(trophy(withTotals({ regions: 3 }), "four-corners")).toMatchObject({
      earned: false,
      detail: "Post in 4 different regions",
    });
    expect(trophy(withTotals({ regions: 4 }), "four-corners")).toMatchObject({
      earned: true,
      tier: "gold",
      detail: "Posted in 4 regions",
    });
    expect(trophy(withTotals({ regions: 7 }), "four-corners").detail).toBe(
      "Posted in 7 regions",
    );
  });

  it("gives Full Send at 5 posts in one week", () => {
    expect(trophy(withStreak({ bestWeekPosts: 4 }), "full-week")).toMatchObject(
      { earned: false, detail: "Post 5 times in one week" },
    );
    expect(trophy(withStreak({ bestWeekPosts: 5 }), "full-week")).toMatchObject(
      {
        earned: true,
        tier: "silver",
        detail: "5 posts in a single week",
      },
    );
  });

  it("gives Double Down for one day with two posts", () => {
    expect(trophy(withTotals({ doubleDays: 0 }), "double-down")).toMatchObject({
      earned: false,
      tier: "bronze",
      detail: "Post twice in one day",
    });
    expect(trophy(withTotals({ doubleDays: 1 }), "double-down")).toMatchObject({
      earned: true,
      detail: "Two beatdowns in a day, 1 time",
    });
    expect(trophy(withTotals({ doubleDays: 3 }), "double-down").detail).toBe(
      "Two beatdowns in a day, 3 times",
    );
  });

  it("gives a ribbon for leading at all, in gold when it was his first", () => {
    expect(trophy(withQ({ count: 0 }), "vq")).toMatchObject({
      title: "Took the Q",
      earned: false,
      tier: "silver",
      detail: "Lead a beatdown",
    });
    expect(trophy(withQ({ count: 1 }), "vq")).toMatchObject({
      title: "Took the Q",
      earned: true,
      tier: "silver",
      detail: "Led 1 beatdown",
    });
    expect(trophy(withQ({ count: 3 }), "vq").detail).toBe("Led 3 beatdowns");
    expect(trophy(withQ({ count: 1, vqThisYear: true }), "vq")).toMatchObject({
      title: "VQ",
      earned: true,
      tier: "gold",
      detail: "Led your first beatdown",
    });
    // a first Q on record without one counted this year lights nothing
    expect(trophy(withQ({ count: 0, vqThisYear: true }), "vq")).toMatchObject({
      title: "Took the Q",
      earned: false,
      tier: "silver",
    });
  });

  it("gives Dozen Qs at 12", () => {
    expect(trophy(withQ({ count: 11 }), "q-dozen")).toMatchObject({
      earned: false,
      detail: "Lead 12 beatdowns in a year",
    });
    expect(trophy(withQ({ count: 12 }), "q-dozen")).toMatchObject({
      earned: true,
      tier: "gold",
      detail: "Led 12 beatdowns",
    });
  });

  it("gives Strength in Numbers for a beatdown of 40", () => {
    expect(trophy(withHeadcounts(12, 39, null), "numbers")).toMatchObject({
      earned: false,
      tier: "bronze",
      detail: "Post at a beatdown of 40 or more",
    });
    expect(trophy(withHeadcounts(12, null, 40, 18), "numbers")).toMatchObject({
      earned: true,
      detail: "Stood in a circle of 40",
    });
    // no headcount on any backblast: nothing to go on
    expect(trophy(withHeadcounts(null, null), "numbers").earned).toBe(false);
  });

  it("gives Knows Everybody at 100 men", () => {
    expect(trophy(withTotals({ paxMet: 99 }), "everybody")).toMatchObject({
      earned: false,
      detail: "Post with 100 different men",
    });
    expect(trophy(withTotals({ paxMet: 100 }), "everybody")).toMatchObject({
      earned: true,
      tier: "silver",
      detail: "Posted with 100 different men",
    });
  });

  it("lights nothing else when one bar is cleared", () => {
    const lit = (view: BreakdownView) =>
      buildTrophies(view)
        .filter((each) => each.earned)
        .map((each) => each.id);
    expect(lit(bare())).toEqual([]);
    expect(lit(withTotals({ regions: 4 }))).toEqual(["four-corners"]);
    expect(lit(withTotals({ paxMet: 100 }))).toEqual(["everybody"]);
    expect(lit(withStreak({ bestWeekPosts: 5 }))).toEqual(["full-week"]);
    expect(lit(withHeadcounts(44))).toEqual(["numbers"]);
    // a hundred posts is also fifty
    expect(lit(withTotals({ posts: 100 }))).toEqual(["centurion", "fifty"]);
    // and a dozen Qs is also one
    expect(lit(withQ({ count: 12 }))).toEqual(["q-dozen", "vq"]);
  });
});

describe("layCase", () => {
  const some = (earned: number, total = 12): Trophy[] =>
    Array.from({ length: total }, (_, i) => ({
      id: `t${i}`,
      icon: "flame",
      title: `Trophy ${i}`,
      detail: `For ${i}`,
      earned: i < earned,
      tier: i % 3 === 0 ? "gold" : i % 3 === 1 ? "silver" : "bronze",
    }));

  it("drops the earned medals one after another and walks them in order", () => {
    const shelf = layCase(buildTrophies(viewFixture()), 2025);

    expect(shelf.total).toBe(12);
    expect(shelf.earned).toBe(4);
    expect(shelf.countLabel).toBe("4 of 12 trophies earned");
    expect(shelf.tiers).toEqual([
      { tier: "gold", count: 2 },
      { tier: "silver", count: 2 },
      { tier: "bronze", count: 0 },
    ]);
    expect(shelf.tiersLabel).toBe("2 gold, 2 silver, 0 bronze");
    expect(shelf.line).toBe("A solid haul. Shelf space to spare.");

    expect(shelf.medals.map((medal) => medal.delay)).toEqual([
      FIRST_DROP,
      FIRST_DROP + 190,
      FIRST_DROP + 380,
      FIRST_DROP + 570,
      ...Array.from({ length: 8 }, () => 0),
    ]);
    expect(shelf.done).toBe(FIRST_DROP + 570 + DROP);
    expect(shelf.tour).toEqual([0, 1, 2, 3]);
    expect(shelf.medals.map((medal) => medal.index)).toEqual(
      Array.from({ length: 12 }, (_, i) => i),
    );
    expect(shelf.medals.some((medal) => medal.starter)).toBe(false);

    expect(shelf.medals[0]).toMatchObject({
      kicker: "gold",
      label: "Iron Streak, gold, earned: 52 weeks in a row without a miss",
    });
    expect(shelf.medals[4]).toMatchObject({
      kicker: "Up for grabs",
      label: "Centurion, not earned yet: Post 100 times in a year",
    });
  });

  it("fills a full case in about two seconds", () => {
    const shelf = layCase(some(12), 2025);
    const delays = shelf.medals.map((medal) => medal.delay);

    expect(delays[0]).toBe(FIRST_DROP);
    expect(delays[1]).toBe(FIRST_DROP + 158);
    expect(delays[11]).toBe(FIRST_DROP + 1742);
    expect(shelf.done).toBe(FIRST_DROP + 1742 + DROP);
    expect(shelf.line).toBe("Clean sweep. You need a bigger case.");
  });

  it("never drops them faster than one every 80ms", () => {
    const shelf = layCase(some(30, 30), 2025);
    expect(shelf.medals[1]?.delay).toBe(FIRST_DROP + 80);
    expect(shelf.medals[29]?.delay).toBe(FIRST_DROP + 29 * 80);
  });

  it("starts an empty case on the easiest four", () => {
    const shelf = layCase(buildTrophies(bare()), 2025, false);

    expect(shelf.earned).toBe(0);
    expect(shelf.countLabel).toBe("0 of 12 trophies earned");
    expect(shelf.done).toBe(1100);
    expect(shelf.medals.every((medal) => medal.delay === 0)).toBe(true);
    expect(
      shelf.tour.map((index) => shelf.medals[index]?.trophy.title),
    ).toEqual([
      "Double Down",
      "Road Warrior",
      "Fifty Strong",
      "Strength in Numbers",
    ]);
    expect(
      shelf.medals
        .filter((medal) => medal.starter)
        .map((medal) => [medal.trophy.title, medal.kicker]),
    ).toEqual([
      ["Fifty Strong", "Start here"],
      ["Road Warrior", "Start here"],
      ["Double Down", "Start here"],
      ["Strength in Numbers", "Start here"],
    ]);
    expect(shelf.medals[0]?.kicker).toBe("Up for grabs");
  });

  it("walks the last four backwards when none of the easy ones is there", () => {
    const shelf = layCase(some(0, 6), 2025);
    expect(shelf.tour).toEqual([5, 4, 3, 2]);
    expect(shelf.medals.some((medal) => medal.starter)).toBe(false);
  });

  it("says how the haul went", () => {
    const line = (earned: number, complete = true) =>
      layCase(some(earned), 2025, complete).line;

    expect(line(0)).toBe("The case is empty. 2026 is wide open.");
    // a year long gone: the year after it is over too, so it names this one
    expect(layCase(some(0), 2023, true, 2026).line).toBe(
      "The case is empty. 2026 is wide open.",
    );
    expect(line(0, false)).toBe(
      "The case is empty. The rest of 2025 is wide open.",
    );
    expect(line(1)).toBe("One on the board. It wants company.");
    expect(line(2)).toBe("On the board. Plenty of room for more.");
    expect(line(3)).toBe("On the board. Plenty of room for more.");
    expect(line(4)).toBe("A solid haul. Shelf space to spare.");
    expect(line(7)).toBe("A solid haul. Shelf space to spare.");
    expect(line(8)).toBe("A serious haul. 4 left to chase.");
    expect(line(9)).toBe("Running out of shelf.");
    expect(line(11)).toBe("Running out of shelf.");
    expect(line(12)).toBe("Clean sweep. You need a bigger case.");
  });

  it("counts one trophy as one", () => {
    expect(layCase(some(1, 1), 2025).countLabel).toBe("1 of 1 trophy earned");
  });
});
