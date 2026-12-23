import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import type { BreakdownView, ViewVersusRow } from "@/lib/breakdown/view";
import { VersusScene } from "@/components/breakdown/scenes/versus/versus-scene";
import {
  buildVersusStory,
  daysBetween,
  describeDelta,
} from "@/components/breakdown/scenes/versus/versus-story";
import { viewFixture } from "../../lib/breakdown/year-fixture";
import { stubReducedMotion } from "./helpers";

// These tests play whole animations frame by frame on a faked clock, which is
// slow on a busy CI runner: give each test room.
vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => stubReducedMotion());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const LABELS: Record<ViewVersusRow["key"], string> = {
  posts: "Posts",
  qs: "Times led",
  aos: "AOs",
  activeWeeks: "Weeks you posted",
  paxMet: "Men you posted with",
  hours: "Hours in the gloom",
};

type Pair = [then: number, now: number];
type Pairs = Partial<Record<ViewVersusRow["key"], Pair>>;

/** The six rows, in the order the view gives them, each level by default. */
const LEVEL: Record<ViewVersusRow["key"], Pair> = {
  posts: [91, 91],
  qs: [11, 11],
  aos: [4, 4],
  activeWeeks: [52, 52],
  paxMet: [46, 46],
  hours: [70, 70],
};
const KEYS = Object.keys(LEVEL) as ViewVersusRow["key"][];

/**
 * A finished 2025 held against a 2024 over all six rows: these `[then, now]`
 * pairs, and level on every row not named.
 */
function against(pairs: Pairs, base: BreakdownView = viewFixture()) {
  return {
    ...base,
    versus: {
      previousYear: base.year - 1,
      throughSameDay: !base.complete,
      rows: KEYS.map((key) => {
        const [previous, current] = pairs[key] ?? LEVEL[key];
        return { key, label: LABELS[key], previous, current };
      }),
    },
  };
}

/** The same, for a year that is still going on June 30. */
const live = (pairs: Pairs) =>
  against(pairs, viewFixture({ throughDate: "2025-06-30" }));

const fight = (data: BreakdownView) => {
  const story = buildVersusStory(data);
  if (story.variant !== "fight") throw new Error("expected a fight");
  return story;
};

const solo = (data: BreakdownView) => {
  const story = buildVersusStory(data);
  if (story.variant === "fight") throw new Error("expected no fight");
  return story;
};

const scene = (data: BreakdownView) =>
  render(<VersusScene data={data} advance={vi.fn()} hold={vi.fn()} />);

const heading = () => screen.getByRole("heading", { level: 2 }).textContent;

describe("describeDelta", () => {
  it("says how the two years differ, in the way that reads best", () => {
    expect(describeDelta(40, 40)).toEqual({ text: "even", tone: "even" });
    expect(describeDelta(3, 0)).toEqual({ text: "new", tone: "new" });
    expect(describeDelta(96, 65)).toEqual({ text: "+48%", tone: "up" });
    expect(describeDelta(60, 80)).toEqual({ text: "\u221225%", tone: "down" });
    // small numbers, a rounding to nothing and a silly percentage: say how many
    expect(describeDelta(8, 2)).toEqual({ text: "+6", tone: "up" });
    expect(describeDelta(1, 4)).toEqual({ text: "\u22123", tone: "down" });
    expect(describeDelta(1001, 1000)).toEqual({ text: "+1", tone: "up" });
    expect(describeDelta(1200, 10)).toEqual({ text: "+1,190", tone: "up" });
  });
});

describe("daysBetween", () => {
  it("counts whole days, across a leap day and backwards", () => {
    expect(daysBetween("2025-01-02", "2025-12-31")).toBe(363);
    expect(daysBetween("2024-02-28", "2024-03-01")).toBe(2);
    expect(daysBetween("2025-03-01", "2025-02-27")).toBe(-2);
  });
});

describe("the tale of the tape", () => {
  it("calls a year that was up on most rows", () => {
    const story = fight(
      against({
        posts: [73, 91],
        qs: [14, 11],
        aos: [3, 4],
        activeWeeks: [50, 52],
        paxMet: [46, 46],
        hours: [80, 70],
      }),
    );

    expect(story.previousYear).toBe(2024);
    // six rounds: three up, two down, one level
    expect(story.verdict).toEqual({
      kind: "win",
      head: "2025 takes it,",
      tail: "3 to 2.",
      belt: "Winner",
    });
    expect(story.through).toBeNull();
    expect(story.rows.map((row) => [row.winner, row.chip, row.tone])).toEqual([
      ["cur", "+25%", "up"],
      ["prev", "\u221221%", "down"],
      ["cur", "+1", "up"],
      ["cur", "+4%", "up"],
      ["even", "even", "even"],
      ["prev", "\u221213%", "down"],
    ]);
    // bars are a share of the larger of the two
    expect(story.rows[0]).toMatchObject({ curW: 1, prevW: 73 / 91 });
    expect(story.rows[1]).toMatchObject({ curW: 11 / 14, prevW: 1 });
    expect(story.rows[0]!.said).toBe("Posts: 73 in 2024, 91 in 2025.");
    // AOs grew by a third, more than anything else
    expect(story.swing).toEqual({
      tag: "Biggest swing",
      lead: "1 more AO",
      rest: " on your map than last year.",
    });
    // a row every 400ms, and the verdict once the last has been called
    expect(story.rows.map((row) => row.delay)).toEqual([
      1250, 1650, 2050, 2450, 2850, 3250,
    ]);
    expect(story.verdictDelay).toBe(4450);
  });

  it("calls a clean sweep a knockout", () => {
    const sweep: Pairs = {
      posts: [40, 91],
      qs: [0, 11],
      aos: [2, 4],
      activeWeeks: [30, 52],
      paxMet: [20, 46],
      hours: [35, 70],
    };
    const story = fight(against(sweep));
    expect(story.verdict.head).toBe("2025 by knockout,");
    expect(story.verdict.tail).toBe("6 to 0.");
    // five of six is a win, but not that
    expect(fight(against({ ...sweep, hours: [70, 70] })).verdict).toMatchObject(
      { head: "2025 takes it,", tail: "5 to 0." },
    );
    expect(story.rows[1]).toMatchObject({ chip: "new", tone: "new", prevW: 0 });
    // from nothing is the biggest swing there is
    expect(story.swing).toEqual({
      tag: "Biggest swing",
      lead: "You picked up the Q:",
      rest: " 11 times this year.",
    });
  });

  it("names the swing for whichever row grew most", () => {
    const swing = (pairs: Pairs) => {
      const { lead, rest } = fight(against(pairs)).swing;
      return lead + rest;
    };
    expect(swing({ posts: [50, 91], aos: [4, 4] })).toBe(
      "41 more posts than last year.",
    );
    expect(swing({ posts: [91, 91], qs: [1, 2] })).toBe(
      "1 more Q than last year.",
    );
    expect(swing({ posts: [91, 91], paxMet: [45, 46] })).toBe(
      "1 more man in your corner than last year.",
    );
    expect(swing({ posts: [91, 91], paxMet: [20, 46] })).toBe(
      "26 more men in your corner than last year.",
    );
    expect(swing({ posts: [91, 91], activeWeeks: [30, 52] })).toBe(
      "22 more weeks with a post than last year.",
    );
    expect(swing({ posts: [90, 91], hours: [40, 70] })).toBe(
      "30 more hours in the gloom than last year.",
    );
    expect(swing({ hours: [69, 70] })).toBe(
      "1 more hour in the gloom than last year.",
    );
  });

  it("is honest about a down year without rubbing it in", () => {
    const story = fight(
      against({
        posts: [120, 91],
        qs: [20, 11],
        aos: [4, 4],
        activeWeeks: [52, 50],
        paxMet: [60, 46],
        hours: [95, 70],
      }),
    );
    expect(story.verdict.kind).toBe("loss");
    expect(story.rows.filter((row) => row.winner === "prev")).toHaveLength(5);
    expect(story.verdict).toEqual({
      kind: "loss",
      head: "2024 you still holds the belt.",
      tail: "Rematch in 2026.",
      belt: "Champ",
    });
    expect(story.rows[0]).toMatchObject({
      winner: "prev",
      chip: "\u221224%",
      tone: "down",
    });
    // nothing grew: no swing to name, so the posts he did make get the line
    expect(story.swing).toEqual({
      tag: null,
      lead: "91 posts kept you in the ring.",
      rest: " The gloom will be there in 2026 too.",
    });
  });

  it("calls a level year a draw", () => {
    const story = fight(against({}));
    expect(story.verdict).toEqual({
      kind: "draw",
      head: "Dead even.",
      tail: "Rematch in 2026.",
      belt: null,
    });
    expect(story.rows).toHaveLength(6);
    expect(story.rows.every((row) => row.winner === "even")).toBe(true);
    expect(story.swing.tag).toBeNull();

    // as many rounds each way is a draw too, with a swing still worth naming
    const split = fight(against({ posts: [80, 91], hours: [75, 70] }));
    expect(split.verdict.kind).toBe("draw");
    expect(split.swing.lead).toBe("11 more posts");
  });

  it("only says ahead or behind while the year is still going", () => {
    const up = fight(
      live({
        posts: [30, 45],
        qs: [5, 4],
        aos: [3, 4],
        activeWeeks: [20, 26],
        paxMet: [50, 46],
        hours: [24, 35],
      }),
    );
    expect(up.through).toBe("June 30");
    expect(up.rows).toHaveLength(6);
    expect(up.verdict).toEqual({
      kind: "win",
      head: "2025 is ahead,",
      tail: "4 to 2.",
      belt: "Ahead",
    });
    expect(up.rows[5]!.said).toBe(
      "Hours in the gloom: 24 by this day in 2024, 35 so far in 2025.",
    );
    expect(up.rows[0]!.said).toBe(
      "Posts: 30 by this day in 2024, 45 so far in 2025.",
    );
    expect(up.swing.rest).toBe(" than this time last year.");

    const sweep = fight(
      live({
        posts: [30, 45],
        qs: [3, 5],
        aos: [3, 4],
        activeWeeks: [20, 26],
        paxMet: [40, 46],
        hours: [24, 35],
      }),
    );
    expect(sweep.verdict.head).toBe("2025 leads every round,");
    expect(sweep.verdict.tail).toBe("6 to 0.");

    const down = fight(live({ posts: [60, 45], hours: [50, 35] }));
    expect(down.verdict).toEqual({
      kind: "loss",
      head: "2024 you leads on points.",
      tail: "The bell hasn't rung.",
      belt: "Ahead",
    });
    expect(down.swing.rest).toBe(" The gloom will still be there in January.");

    const level = fight(live({}));
    expect(level.verdict.tail).toBe("Still anyone's fight.");
  });

  it("reads all six rows straight from a finished year's view", () => {
    const data = viewFixture();
    const story = fight(data);
    expect(story.rows.map((row) => [row.key, row.label])).toEqual(
      KEYS.map((key) => [key, LABELS[key]]),
    );
    expect(story.rows.map((row) => [row.previous, row.current])).toEqual([
      [73, 91],
      [7, 11],
      [3, 4],
      [52, 52],
      [46, 46],
      [58, 73],
    ]);
    expect(story.through).toBeNull();
    expect(`${story.verdict.head} ${story.verdict.tail}`).toBe(
      // four rounds up and two level: a win, but no knockout
      "2025 takes it, 4 to 0.",
    );
  });

  it("reads all six through the same day from a year still going", () => {
    const data = viewFixture({ throughDate: "2025-06-30" });
    const story = fight(data);
    expect(story.rows.map((row) => row.key)).toEqual(KEYS);
    expect(story.rows.map((row) => [row.previous, row.current])).toEqual([
      [37, 45],
      [3, 5],
      [3, 4],
      [26, 26],
      [46, 46],
      [30, 36],
    ]);
    expect(story.through).toBe("June 30");
    expect(`${story.verdict.head} ${story.verdict.tail}`).toBe(
      "2025 is ahead, 4 to 0.",
    );
  });
});

describe("a year held against one with nothing by the same day", () => {
  it("is still a fight, against zero, and not a missing tape", () => {
    // he first posted last October, and this is March
    const story = fight(
      live({
        posts: [0, 12],
        qs: [0, 0],
        aos: [0, 2],
        activeWeeks: [0, 9],
        paxMet: [0, 20],
        hours: [0, 9],
      }),
    );

    expect(story.rows.map((row) => row.chip)).toEqual([
      "new",
      "even",
      "new",
      "new",
      "new",
      "new",
    ]);
    expect(story.rows[0]).toMatchObject({ previous: 0, prevW: 0, curW: 1 });
    expect(story.verdict.head).toBe("2025 is ahead,");
  });
});

describe("a story from years back", () => {
  // a finished 2025, opened in 2028
  const old = (data: BreakdownView): BreakdownView => ({
    ...data,
    currentYear: 2028,
  });

  it("never sets the rematch, or the gloom, in a year already gone", () => {
    const lost = fight(old(against({ posts: [120, 91], hours: [90, 70] })));
    expect(lost.verdict.tail).toBe("Rematch in 2028.");
    expect(lost.swing.rest).toBe(" The gloom will be there in 2028 too.");
    expect(fight(old(against({}))).verdict.tail).toBe("Rematch in 2028.");
  });

  it("looks ahead from today for a rookie and for a veteran", () => {
    const rookie = solo(old(viewFixture({ postsBefore: 0 })));
    expect(rookie.nextYear).toBe(2028);
    expect(rookie.closing).toBe(
      "91 posts as a rookie. 2028 you has a real fight coming.",
    );
    expect(solo(old(viewFixture({ postsBefore: 0, every: 2 }))).closing).toBe(
      "182 posts as a rookie. 2028 you has his work cut out.",
    );
    expect(solo(old(viewFixture({ previousYearPosts: 0 }))).nextYear).toBe(
      2028,
    );

    scene(old(viewFixture({ postsBefore: 0 })));
    expect(screen.getByText("Coming in 2028")).toBeDefined();
    expect(screen.queryByText(/2026/)).toBeNull();
  });
});

describe("with nobody in the other corner", () => {
  it("tells a rookie's year from his first day", () => {
    const data = viewFixture({ postsBefore: 0 });
    expect(data.versus).toBeNull();
    const story = solo(data);

    expect(story.variant).toBe("rookie");
    expect(`${story.titleLead} ${story.titleFire}`).toBe("Rookie season");
    expect(story.emptyCaption).toBe("No 2024 you to fight");
    expect(story.nextYear).toBe(2026);
    // January 2 to December 31
    expect(story.hero).toEqual({
      value: 363,
      label: "days from day one to year's end",
    });
    expect(story.stats).toEqual([
      { value: 91, label: "posts" },
      { value: 11, label: "Qs" },
      { value: 46, label: "men met" },
      { value: 4, label: "AOs" },
    ]);
    expect(story.closing).toBe(
      "91 posts as a rookie. 2026 you has a real fight coming.",
    );

    const line = story.timeline;
    expect(line.startLabel).toBe("Day one");
    expect(line.startDate).toBe("Thursday, January 2");
    expect(line.endLabel).toBe("Year's end");
    expect(line.endDate).toBe("Dec 31");
    expect(line.segments).toEqual([{ from: 0, width: 100, kind: "now" }]);
    // a letter for each month after the first
    expect(line.marks.map((mark) => mark.label).join("")).toBe("FMAMJJASOND");
    // one mark a post, first to last, coming up as the line reaches each
    expect(line.ticks).toHaveLength(91);
    expect(line.ticks[0]).toMatchObject({ x: 0, q: false, delay: 1250 });
    expect(line.ticks.filter((tick) => tick.q)).toHaveLength(11);
    const delays = line.ticks.map((tick) => tick.delay);
    expect(delays).toEqual([...delays].sort((a, b) => a - b));
    expect(Math.max(...delays)).toBeLessThanOrEqual(1250 + 1700);
    expect(line.said).toContain(
      "first post on Thursday, January 2 to December 31",
    );
  });

  it("starts a one-post rookie at day one, with no zeros pointed out", () => {
    const story = solo(
      viewFixture({
        postsBefore: 0,
        throughDate: "2025-01-02",
        leadEvery: 0,
        aos: 1,
        crew: 0,
      }),
    );
    expect(story.hero).toEqual({ value: 1, label: "day in. It starts here" });
    expect(story.stats).toEqual([
      { value: 1, label: "post" },
      { value: 1, label: "AO" },
    ]);
    expect(story.closing).toMatch(/^One post on the books\./);
    expect(story.timeline.endLabel).toBe("Today");
    expect(story.timeline.marks).toEqual([]);
    expect(story.timeline.ticks).toEqual([
      expect.objectContaining({ x: 0, delay: 1250 }),
    ]);
  });

  it("sizes a rookie's send-off to his year", () => {
    const closing = (every: number, throughDate?: string) =>
      solo(viewFixture({ postsBefore: 0, every, throughDate })).closing;
    expect(closing(100)).toBe(
      "4 posts in. The first one is the hardest, and it's behind you.",
    );
    expect(closing(20)).toBe(
      "19 posts in your first year. That's a habit taking hold.",
    );
    expect(closing(2)).toBe(
      "182 posts as a rookie. 2026 you has his work cut out.",
    );

    // a year still going counts the days since, and a second day is one day
    const going = solo(
      viewFixture({ postsBefore: 0, throughDate: "2025-03-15" }),
    );
    expect(going.hero).toEqual({ value: 72, label: "days since day one" });
    expect(going.timeline.marks.map((mark) => mark.label).join("")).toBe("FM");
    const second = solo(
      viewFixture({ postsBefore: 0, throughDate: "2025-01-03" }),
    );
    expect(second.hero).toEqual({ value: 1, label: "day since day one" });
  });

  it("tells a veteran's lifetime when there is no last year to compare", () => {
    const data = viewFixture({ previousYearPosts: 0 });
    expect(data.versus).toBeNull();
    expect(data.isFirstYear).toBe(false);
    const story = solo(data);

    expect(story.variant).toBe("lifetime");
    expect(`${story.titleLead} ${story.titleFire}`).toBe("Round 5");
    // true whether he sat last year out or its numbers never arrived
    expect(story.emptyCaption).toBe("No 2024 tape to read");
    expect(story.hero).toEqual({ value: 291, label: "posts since day one" });
    expect(story.stats).toEqual([
      { value: 5, label: "years in" },
      { value: 91, label: "posts in 2025" },
      { value: 46, label: "men in 2025" },
    ]);
    expect(story.closing).toBe(
      "It started at The Depot in 2021. 291 posts later, you're still answering the bell.",
    );

    const line = story.timeline;
    expect(line.startDate).toBe("March 4, 2021");
    expect(line.segments).toEqual([
      { from: 0, width: 50, kind: "past" },
      { from: 50, width: 50, kind: "now" },
    ]);
    // each new year since, with this one where the two halves meet
    expect(line.marks.map((mark) => mark.label)).toEqual([
      "'25",
      "'24",
      "'23",
      "'22",
    ]);
    expect(line.marks[0]!.x).toBe(50);
    // this year's posts stand on the right half
    expect(line.ticks).toHaveLength(91);
    expect(line.ticks.every((tick) => tick.x >= 50 && tick.x <= 100)).toBe(
      true,
    );
    expect(line.said).toContain(
      "first post at The Depot on March 4, 2021 to December 31",
    );
  });

  it("thins the year marks for a man who has been at it a long time", () => {
    const story = solo({
      ...viewFixture({ previousYearPosts: 0 }),
      firstPostEver: "2012-05-01",
      firstPostAoName: null,
      yearsIn: 14,
      allTimePosts: 1843,
    });
    expect(story.titleFire).toBe("14");
    expect(story.timeline.marks.map((mark) => mark.label)).toEqual([
      "'25",
      "'23",
      "'21",
      "'19",
      "'17",
      "'15",
    ]);
    expect(story.closing).toBe(
      "It started in 2012. 1,843 posts later, you're still answering the bell.",
    );
  });

  it("still tells a veteran's year when his first day is not on record", () => {
    const base = viewFixture({ previousYearPosts: 0 });
    const undated = solo({
      ...base,
      firstPostEver: null,
      firstPostAoName: null,
      yearsIn: 0,
      // fewer than this year's alone cannot be right: this year's stand
      allTimePosts: 0,
    });
    expect(`${undated.titleLead} ${undated.titleFire}`).toBe(
      "Still in the gloom",
    );
    expect(undated.hero.value).toBe(91);
    expect(undated.timeline).toMatchObject({
      startLabel: "This year",
      startDate: "January 1",
      segments: [{ from: 0, width: 100, kind: "now" }],
    });
    expect(undated.stats.map((stat) => stat.label)).toEqual([
      "posts in 2025",
      "men in 2025",
    ]);
    expect(undated.closing).toBe(
      "91 posts on the books, and you're still answering the bell.",
    );

    // a first day inside this year is where the line starts
    const recent = solo({ ...base, firstPostEver: "2025-01-02", yearsIn: 1 });
    expect(recent.timeline.startLabel).toBe("Day one");
    expect(recent.timeline.startDate).toBe("January 2");
    expect(recent.stats[0]).toEqual({ value: 1, label: "year in" });
  });
});

describe("VersusScene", () => {
  it("shows the tape and the verdict for a normal year", () => {
    const { container } = scene(
      against({
        posts: [73, 91],
        qs: [14, 11],
        aos: [3, 4],
        activeWeeks: [50, 52],
        paxMet: [46, 46],
        hours: [80, 70],
      }),
    );

    expect(heading()).toBe("2025 takes it, 3 to 2.");
    expect(screen.getByText("Winner")).toBeDefined();
    expect(screen.getByText("2024")).toBeDefined();
    expect(screen.getAllByRole("listitem")).toHaveLength(6);
    // the numbers have counted up to where they end
    const numbers = [...container.querySelectorAll(".bb-versus-num")].map(
      (el) => el.textContent,
    );
    expect(numbers).toEqual([
      "73",
      "91",
      "14",
      "11",
      "3",
      "4",
      "50",
      "52",
      "46",
      "46",
      "80",
      "70",
    ]);
    expect(screen.getByText("Men you posted with")).toBeDefined();
    expect(screen.getByText("Hours in the gloom")).toBeDefined();
    expect(screen.getByText("+25%")).toBeDefined();
    expect(screen.getByText("even")).toBeDefined();
    expect(
      screen.getByText("Times led: 14 in 2024, 11 in 2025."),
    ).toBeDefined();
    expect(screen.getByText("Biggest swing")).toBeDefined();
    expect(screen.getByText("1 more AO")).toBeDefined();
    // a spark only on the bar that won its row
    expect(container.querySelectorAll(".bb-versus-spark")).toHaveLength(5);
    // a finished year is compared whole
    expect(screen.queryByText(/Both years counted through/)).toBeNull();
  });

  it("says the comparison stops at the same date in a year still going", () => {
    scene(
      live({
        posts: [60, 45],
        aos: [4, 3],
        activeWeeks: [26, 25],
        hours: [50, 35],
      }),
    );

    expect(screen.getAllByRole("listitem")).toHaveLength(6);
    expect(
      screen.getByText(
        "Hours in the gloom: 50 by this day in 2024, 35 so far in 2025.",
      ),
    ).toBeDefined();
    expect(heading()).toBe("2024 you leads on points. The bell hasn't rung.");
    expect(screen.getByText(/Both years counted through/).textContent).toBe(
      "Both years counted through June 30",
    );
    // the belt is on last year's corner, and only as "ahead"
    expect(screen.getByText("Ahead").className).toContain("--prev");
    expect(screen.getByText("45 posts kept you in the ring.")).toBeDefined();
  });

  it("names both days when a leap day is held against February 28", () => {
    const leapDay = against(
      { posts: [10, 15] },
      viewFixture({ year: 2028, throughDate: "2028-02-29" }),
    );
    expect(fight(leapDay)).toMatchObject({
      through: "February 29",
      previousThrough: "February 28",
    });
    scene(leapDay);

    expect(screen.getByText(/counted through/).textContent).toBe(
      "2028 counted through February 29, 2027 through February 28",
    );
    expect(
      screen.getByText("Posts: 10 by February 28 in 2027, 15 so far in 2028."),
    ).toBeDefined();
    expect(screen.queryByText(/Both years/)).toBeNull();
  });

  it("gives a rookie his own telling", () => {
    const { container } = scene(viewFixture({ postsBefore: 0 }));

    expect(heading()).toBe("Rookie season");
    expect(screen.getByText("No 2024 you to fight")).toBeDefined();
    expect(screen.getByText("Coming in 2026")).toBeDefined();
    expect(screen.getByText("2025 you")).toBeDefined();
    expect(container.querySelector(".bb-versus-hero-num")?.textContent).toBe(
      "363",
    );
    expect(
      screen.getByText("363 days from day one to year's end."),
    ).toBeDefined();
    expect(
      screen.getByText("91 posts, 11 Qs, 46 men met, 4 AOs."),
    ).toBeDefined();
    expect(container.querySelectorAll(".bb-versus-tl-tick")).toHaveLength(91);
    expect(container.querySelectorAll(".bb-versus-tl-tick--q")).toHaveLength(
      11,
    );
    expect(container.querySelector(".bb-versus-tape")).toBeNull();
  });

  it("gives a veteran with no comparison his lifetime", () => {
    const { container } = scene(viewFixture({ previousYearPosts: 0 }));

    expect(heading()).toBe("Round 5");
    expect(container.querySelector(".bb-versus-hero-num")?.textContent).toBe(
      "291",
    );
    expect(screen.getByText("291 posts since day one.")).toBeDefined();
    expect(screen.getByText("March 4, 2021")).toBeDefined();
    expect(screen.getByText("'22")).toBeDefined();
    expect(screen.getByText(/It started at The Depot in 2021/)).toBeDefined();
    expect(container.querySelector(".bb-versus-tape")).toBeNull();
  });

  it("counts the numbers up, and stops when the story moves on", () => {
    stubReducedMotion(false);
    vi.useFakeTimers();
    const { container, unmount } = scene(against({ posts: [73, 91] }));
    const numbers = () =>
      [...container.querySelectorAll(".bb-versus-num")].map(
        (el) => el.textContent,
      );

    expect(numbers()).toEqual(Array.from({ length: 12 }, () => "0"));
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    // the first row has counted before the last has come in
    vi.advanceTimersByTime(2500);
    expect(numbers().slice(0, 2)).toEqual(["73", "91"]);
    expect(numbers().slice(-2)).toEqual(["0", "0"]);
    vi.advanceTimersByTime(2500);
    expect(numbers().slice(-2)).toEqual(["70", "70"]);
    expect(vi.getTimerCount()).toBe(0);
    unmount();

    // leaving part-way through leaves nothing running
    const again = scene(viewFixture({ postsBefore: 0 }));
    vi.advanceTimersByTime(1000);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    again.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
