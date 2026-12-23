import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import type { RingSurface } from "@/components/breakdown/scenes/ring/ring-draw";
import {
  paintDial,
  paintStreak,
} from "@/components/breakdown/scenes/ring/ring-draw";
import {
  buildRing,
  edgeAngle,
  handDay,
  midAngle,
  passesAt,
  SWEEP_AT,
  SWEEP_END,
  SWEEP_MS,
  TAU,
  TOP,
  widestCos,
} from "@/components/breakdown/scenes/ring/ring-model";
import { RingScene } from "@/components/breakdown/scenes/ring/ring-scene";
import type { BreakdownView } from "@/lib/breakdown/view";
import { buildBreakdownView } from "@/lib/breakdown/view";
import type { YearOptions } from "../../lib/breakdown/year-fixture";
import { viewFixture, yearFixture } from "../../lib/breakdown/year-fixture";
import { stubReducedMotion } from "./helpers";

// These tests play whole animations frame by frame on a faked clock, which is
// slow on a busy CI runner: give each test room.
vi.setConfig({ testTimeout: 30_000 });

const { captureException } = vi.hoisted(() => ({
  captureException: vi.fn(),
}));
vi.mock("@acme/observability/browser", () => ({ captureException }));

beforeEach(() => {
  captureException.mockClear();
  stubReducedMotion();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = (data: BreakdownView) => {
  const hold = vi.fn();
  const result = render(
    <RingScene data={data} advance={vi.fn()} hold={hold} />,
  );
  return { ...result, hold };
};

const heading = () => screen.getByRole("heading", { level: 2 }).textContent;
const one = (container: HTMLElement, selector: string) => {
  const el = container.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`nothing matches ${selector}`);
  return el;
};
const hubOf = (container: HTMLElement) =>
  Array.from(one(container, ".bb-ring-hub").children, (el) => el.textContent);
const factsOf = (container: HTMLElement) =>
  Array.from(container.querySelectorAll(".bb-ring-fact"), (li) =>
    Array.from(li.children, (el) => el.textContent),
  );
const ledeOf = (container: HTMLElement) =>
  one(container, ".bb-ring-lede").textContent;

const DAY_MS = 86_400_000;
const mondayIndex = (date: string) =>
  Math.floor((Date.parse(`${date}T00:00:00Z`) - 4 * DAY_MS) / (7 * DAY_MS));

/**
 * A fixture year with a stretch of days he never posted on (by day of the
 * year, both ends included), every count the scene reads worked out again.
 */
function without(options: YearOptions, from: number, to: number) {
  const year = yearFixture(options);
  const jan1 = Date.parse(`${year.year}-01-01T00:00:00Z`);
  const day = (date: string) =>
    Math.round((Date.parse(`${date}T00:00:00Z`) - jan1) / DAY_MS);
  const posts = year.posts.filter(
    (row) => day(row.date) < from || day(row.date) > to,
  );
  const months = Array.from({ length: 12 }, () => 0);
  const perWeek = new Map<number, number>();
  for (const row of posts) {
    const month = Number(row.date.slice(5, 7)) - 1;
    months[month] = (months[month] ?? 0) + 1;
    const week = mondayIndex(row.date);
    perWeek.set(week, (perWeek.get(week) ?? 0) + 1);
  }
  let longestWeeks = 0;
  let run = 0;
  let before: number | null = null;
  for (const week of [...perWeek.keys()].sort((a, b) => a - b)) {
    run = before !== null && week === before + 1 ? run + 1 : 1;
    longestWeeks = Math.max(longestWeeks, run);
    before = week;
  }
  const postDates = [...new Set(posts.map((row) => row.date))];
  return buildBreakdownView({
    ...year,
    posts,
    postDates,
    months,
    totals: {
      ...year.totals,
      posts: posts.length,
      daysPosted: postDates.length,
    },
    streak: {
      longestWeeks,
      bestWeekPosts: Math.max(0, ...perWeek.values()),
    },
  });
}

interface Call {
  name: string;
  args: unknown[];
}

/** A stand-in 2D context that notes what was drawn on it. */
function recorder() {
  const calls: Call[] = [];
  const state: Record<string | symbol, unknown> = {};
  const ctx = new Proxy(state, {
    get(target, key) {
      if (key === "measureText") {
        return (text: string) => ({ width: text.length * 6 });
      }
      if (key in target) return target[key];
      return (...args: unknown[]) => {
        calls.push({ name: String(key), args });
      };
    },
    set(target, key, value) {
      target[key] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  const named = (name: string) => calls.filter((call) => call.name === name);
  return {
    ctx,
    calls,
    count: (name: string) => named(name).length,
    texts: () => named("fillText").map((call) => String(call.args[0])),
    xs: (name: string) => named(name).map((call) => Number(call.args[0])),
    reset: () => calls.splice(0),
  };
}

/** Three recorders as the ring's three canvases, 400px square. */
function surfaceOf() {
  const dial = recorder();
  const bloom = recorder();
  const over = recorder();
  const surface: RingSurface = {
    dial: dial.ctx,
    bloom: bloom.ctx,
    over: over.ctx,
    side: 400,
    font: "sans-serif",
  };
  return { surface, dial, bloom, over };
}

/** Every post lit long ago, as the dial is once it has settled. */
const settled = (ring: ReturnType<typeof buildRing>) => {
  const litAt = new Float32Array(ring.n).fill(-1);
  for (const spoke of ring.spokes) litAt[spoke.day] = -1e6;
  return litAt;
};

/** Give the scene a stage to measure and canvases it can draw on. */
function withCanvas() {
  const byLayer = {
    dial: recorder(),
    bloom: recorder(),
    streak: recorder(),
  };
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(390);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(440);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    function (this: HTMLCanvasElement) {
      if (this.className.includes("--bloom")) return byLayer.bloom.ctx;
      if (this.className.includes("--streak")) return byLayer.streak.ctx;
      return byLayer.dial.ctx;
    },
  );
  return byLayer;
}

const fakeFrames = () =>
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "performance",
      "Date",
    ],
  });

describe("RingScene", () => {
  it("counts the weeks he posted in and names his streak", () => {
    const data = viewFixture();
    const { container, hold } = show(data);

    expect(screen.getByText("365 days, one dial")).toBeInTheDocument();
    expect(heading()).toBe("Barely a gap");
    expect(hubOf(container)).toEqual(["Posted in", "52", "of 53 weeks"]);
    expect(data.totals).toMatchObject({ activeWeeks: 52, totalWeeks: 53 });
    expect(screen.getByText("A post, in its AO's color")).toBeInTheDocument();
    expect(screen.getByText("You had the Q")).toBeInTheDocument();
    // A year gone by gives the streak its dates, not "still alive"
    expect(factsOf(container)).toEqual([
      ["52", "week streak", "Jan 2 to Dec 28"],
      ["2", "posts in a week", "week of Jan 6"],
    ]);
    expect(ledeOf(container)).toBe("One week off all year. We'll allow it.");
    expect(one(container, ".bb-sr").textContent).toBe(
      "You posted in 52 of 53 weeks. The dial lights 91 days of 365, 11 with you on Q. Your longest streak: 52 weeks straight.",
    );
    expect(hold).not.toHaveBeenCalled();
  });

  it("leaves the Q out of the legend for a man who never led", () => {
    show(viewFixture({ leadEvery: 0 }));
    expect(screen.getByText("A post, in its AO's color")).toBeInTheDocument();
    expect(screen.queryByText("You had the Q")).toBeNull();
  });

  it("shows the date and the AO when he posted once", () => {
    const { container } = show(viewFixture({ throughDate: "2025-01-05" }));

    expect(heading()).toBe("One on the board");
    expect(hubOf(container)).toEqual(["Lit on", "Jan 2", "at The Depot"]);
    expect(one(container, ".bb-ring-hub").className).toContain(
      "bb-ring-hub--date",
    );
    expect(container.querySelector(".bb-ring-facts")).toBeNull();
    expect(ledeOf(container)).toBe(
      "One spoke, lit. You know the way back, and the gloom kept your spot.",
    );
    expect(one(container, ".bb-sr").textContent).toContain(
      "You posted once, on January 2 at The Depot.",
    );
  });

  it("calls a first-year man's one post day one", () => {
    const { container } = show(
      viewFixture({ throughDate: "2025-01-05", postsBefore: 0 }),
    );
    expect(heading()).toBe("It starts with one");
    expect(hubOf(container)[0]).toBe("Day one");
    expect(ledeOf(container)).toContain(
      "Every full ring out there started exactly like this.",
    );
  });

  it("counts mornings on a ring with only a few lit, and marks the latest", () => {
    const data = viewFixture({ every: 80, leadEvery: 0 });
    const { container } = show(data);

    expect(heading()).toBe("A few good mornings");
    expect(
      screen.getByText("One spoke for every day. Watch for yours."),
    ).toBeInTheDocument();
    expect(hubOf(container)).toEqual(["Showed up", "5", "mornings"]);
    expect(container.querySelector(".bb-ring-facts")).toBeNull();
    expect(ledeOf(container)).toBe(
      "Five mornings on the dial. The gloom kept your spot. Come light a few more.",
    );
    // With less motion asked for, the middle doesn't wait for the hand
    expect(one(container, ".bb-ring-hub").className).toContain(
      "bb-ring-hub--lit",
    );
    expect(container.querySelectorAll(".bb-ring-ping")).toHaveLength(1);
  });

  it("says a streak is still alive in a year that is still going", () => {
    const data = viewFixture({ throughDate: "2025-06-30" });
    const { container } = show(data);

    expect(data.complete).toBe(false);
    expect(factsOf(container)[0]).toEqual([
      String(data.streak.weeks),
      "week streak",
      "still alive",
    ]);
    expect(container.querySelectorAll(".bb-ring-flame")).toHaveLength(1);
  });

  it("still calls it alive early in a week he hasn't posted in yet", () => {
    // June 30 is a Monday; his last post was the Friday before
    const monday = viewFixture({ throughDate: "2025-06-30" });
    expect(monday.streak.current).toBe(0);
    const { container, unmount } = show(monday);
    expect(factsOf(container)[0]).toEqual(["26", "week streak", "still alive"]);
    unmount();

    // the whole of that week gone by without him: the run is over
    const sunday = show(
      buildBreakdownView({
        ...yearFixture({ throughDate: "2025-06-29" }),
        throughDate: "2025-07-06",
      }),
    );
    expect(factsOf(sunday.container)[0]).toEqual([
      "26",
      "week streak",
      "Jan 2 to Jun 27",
    ]);
  });

  it("puts the run he is on beside a longer one that ended", () => {
    // three weeks off from May 19, then back through June
    const { container } = show(
      without({ throughDate: "2025-06-29" }, 138, 158),
    );
    expect(factsOf(container).slice(0, 2)).toEqual([
      ["20", "week streak", "Jan 2 to May 18"],
      ["3", "weeks running", "still alive"],
    ]);
  });

  it("is kind about the gaps", () => {
    const lede = (data: BreakdownView) => {
      const { container, unmount } = show(data);
      const said = `${heading()}: ${ledeOf(container)}`;
      unmount();
      return said;
    };

    // every week so far
    expect(lede(viewFixture({ throughDate: "2025-06-29" }))).toBe(
      "Not one week off: Not one empty week. The hand went looking for a gap and came back with nothing.",
    );
    // the last week of the year, and one Monday-to-Sunday week in April
    expect(lede(without({}, 103, 109))).toBe(
      "Barely a gap: Two weeks off all year. We'll allow it.",
    );
    // four weeks off
    expect(lede(without({}, 103, 130))).toBe(
      "The shape of 2025: More weeks on than off. That's not luck. That's a habit.",
    );
    // a long dark stretch in the middle
    expect(lede(without({}, 100, 199))).toBe(
      "The shape of 2025: 103 days dark from April to July. And then you came back.",
    );
    // a late start
    expect(lede(without({}, 0, 89))).toBe(
      "The shape of 2025: Quiet until April. And then you came back, and the ring shows it.",
    );
    // more dark than lit
    expect(lede(viewFixture({ every: 13 }))).toBe(
      "The shape of 2025: Gaps and all, it's yours. Every lit spoke is a morning you beat the fartsack.",
    );
    // a few posts, all of them late
    expect(lede(without({ every: 80 }, 0, 89))).toBe(
      "A few good mornings: Quiet until June. And then you came back. Showing up again is the hard part.",
    );
  });

  it("reports a display face that will not load, and draws all the same", async () => {
    const failed = new Error("font load failed");
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: { load: () => Promise.reject(failed) },
    });
    try {
      const { container } = show(viewFixture());
      await Promise.resolve();
      await Promise.resolve();

      expect(captureException).toHaveBeenCalledTimes(1);
      expect(captureException).toHaveBeenCalledWith(failed);
      expect(heading()).toBe("Barely a gap");
      expect(container.querySelector(".bb-ring-hub")).not.toBeNull();
    } finally {
      Reflect.deleteProperty(document, "fonts");
    }
  });

  it("does not count the week under way against a man yet to post in it", () => {
    // a post in every week, opened on a Monday before that week's first
    const monday = viewFixture({ throughDate: "2025-06-30" });
    expect(monday.weeks.filter((week) => !week.future).at(-1)?.posts).toBe(0);
    const { container } = show(monday);

    expect(`${heading()}: ${ledeOf(container)}`).toBe(
      "Not one week off: Not one empty week. The hand went looking for a gap and came back with nothing.",
    );
    expect(hubOf(container).slice(0, 3)).toEqual([
      "Posted in",
      String(monday.totals.activeWeeks),
      `of ${monday.totals.totalWeeks - 1} weeks`,
    ]);
    // the shorter count is not read as a late start
    expect(hubOf(container)).toHaveLength(3);
  });

  it("counts the last week once it has run out without a post", () => {
    // through a Sunday, with nothing since the Sunday before
    const data = without({ throughDate: "2025-06-29" }, 173, 179);
    const { container } = show(data);

    expect(`${heading()}: ${ledeOf(container)}`).toBe(
      "Barely a gap: One week off so far. We'll allow it.",
    );
    expect(hubOf(container)[2]).toBe(`of ${data.totals.totalWeeks} weeks`);
  });

  it("says a gap is 'so far' in a year that is not over", () => {
    const { container } = show(
      without({ throughDate: "2025-06-29" }, 103, 109),
    );

    expect(ledeOf(container)).toBe("One week off so far. We'll allow it.");
  });

  it("dates a best week that began in December from January 1", () => {
    const data = viewFixture();
    const facts = (bestWeekStart: string) =>
      buildRing({
        ...data,
        streak: { ...data.streak, bestWeekPosts: 3, bestWeekStart },
      }).facts.find((fact) => fact.label === "posts in a week");

    // 2025's first week starts on Monday, December 30
    expect(facts("2024-12-30")?.note).toBe("week of Jan 1");
    expect(facts("2025-03-03")?.note).toBe("week of Mar 3");
  });

  it("does not call two posts on his one day posting once", () => {
    const year = yearFixture({ throughDate: "2025-01-02" });
    const only = year.posts[0]!;
    year.posts = [only, { ...only, orgId: 2 }];
    year.totals.posts = 2;
    const ring = buildRing(buildBreakdownView(year));

    expect(ring.spokes).toHaveLength(1);
    expect(ring.summary).toMatch(/^You showed up 1 morning\./);
    expect(ring.summary).not.toContain("posted once");
    expect(ring.hub).toMatchObject({ isDate: false, label: "Showed up" });
    // one post is still told as one
    year.posts = [only];
    year.totals.posts = 1;
    expect(buildRing(buildBreakdownView(year)).summary).toMatch(
      /^You posted once, on January 2 at The Depot\./,
    );
  });

  it("counts a first-year man's weeks from his first post", () => {
    const rookie = without(
      { postsBefore: 0, throughDate: "2025-06-29" },
      0,
      89,
    );
    const { container } = show(rookie);
    const first = rookie.posts[0];

    expect(first?.week).toBeGreaterThan(0);
    expect(hubOf(container)).toEqual([
      "Posted in",
      String(rookie.totals.activeWeeks),
      `of ${rookie.totals.totalWeeks - (first?.week ?? 0)} weeks`,
      "since day one",
    ]);
    expect(heading()).toBe("Not one week off");
  });

  it("draws the settled dial: twelve months and the streak's name", () => {
    const layers = withCanvas();
    const data = viewFixture();
    const { container } = show(data);

    // sized to the room: the wrap is 390 by 440
    const size = one(container, ".bb-ring-box").style.getPropertyValue(
      "--bb-ring-size",
    );
    expect(Number.parseInt(size, 10)).toBeGreaterThan(300);
    expect(layers.dial.texts()).toEqual([
      "JAN",
      "FEB",
      "MAR",
      "APR",
      "MAY",
      "JUN",
      "JUL",
      "AUG",
      "SEP",
      "OCT",
      "NOV",
      "DEC",
    ]);
    expect(layers.bloom.count("fill")).toBe(data.totals.activeDays);
    expect(layers.streak.texts().join("")).toBe(
      `${data.streak.weeks} WEEKS STRAIGHT`,
    );
  });

  it("sweeps the count up with the hand, then stops by itself", () => {
    stubReducedMotion(false);
    fakeFrames();
    const layers = withCanvas();
    const data = viewFixture();
    const { container } = show(data);
    const num = one(container, ".bb-ring-hub-num");

    expect(num.textContent).toBe("0");
    vi.advanceTimersByTime(SWEEP_AT + SWEEP_MS / 2);
    const halfway = Number(num.textContent);
    expect(halfway).toBeGreaterThan(5);
    expect(halfway).toBeLessThan(data.totals.activeWeeks - 5);
    expect(layers.streak.texts()).toEqual([]);

    vi.advanceTimersByTime(SWEEP_MS / 2 + 1700);
    expect(num.textContent).toBe(String(data.totals.activeWeeks));
    expect(layers.streak.texts().join("")).toContain("WEEKS STRAIGHT");
    // the loop and the streak's tween have both run out
    expect(vi.getTimerCount()).toBe(0);
  });

  it("wakes the middle of a quiet ring when the hand finds his first", () => {
    stubReducedMotion(false);
    fakeFrames();
    const { container } = show(viewFixture({ every: 80 }));
    const hub = one(container, ".bb-ring-hub");

    vi.advanceTimersByTime(SWEEP_AT - 50);
    expect(hub.className).not.toContain("bb-ring-hub--lit");
    expect(one(container, ".bb-ring-hub-num").textContent).toBe("0");

    vi.advanceTimersByTime(250);
    expect(hub.className).toContain("bb-ring-hub--lit");
    expect(one(container, ".bb-ring-hub-num").textContent).toBe("1");
  });

  it("leaves nothing running when the story moves on mid-sweep", () => {
    stubReducedMotion(false);
    fakeFrames();
    withCanvas();
    const { unmount } = show(viewFixture());

    vi.advanceTimersByTime(SWEEP_AT + 500);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("buildRing", () => {
  it("lays a leap year out on 366 days", () => {
    const ring = buildRing(viewFixture({ year: 2024 }));

    expect(ring.n).toBe(366);
    expect(ring.eyebrow).toBe("366 days, one dial");
    expect(ring.sweepTo).toBe(366);
    expect(ring.future.filter(Boolean)).toHaveLength(0);
    expect(ring.months.map((month) => month.start)).toEqual([
      0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335,
    ]);
    expect(ring.months.at(-1)?.end).toBe(366);
    // December 31 sits in the last slot before twelve o'clock
    expect(edgeAngle(366, ring.n)).toBeCloseTo(TOP + TAU);
    expect(midAngle(365, ring.n)).toBeLessThan(TOP + TAU);
  });

  it("stops the hand at today in a year still going", () => {
    const data = viewFixture({ throughDate: "2025-06-30" });
    const ring = buildRing(data);

    expect(ring.sweepTo).toBe(181);
    expect(ring.future.filter(Boolean)).toHaveLength(365 - 181);
    expect(ring.spokes.every((spoke) => spoke.day < 181)).toBe(true);
    // lit months, then the ones still to come, drawn fainter
    expect(ring.months.map((month) => month.ink)).toEqual([
      0.82, 0.82, 0.82, 0.82, 0.82, 0.82, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3,
    ]);
    // the streak's arc stops at today
    expect(ring.streak?.to).toBeCloseTo(edgeAngle(181, 365));
  });

  it("draws the run he is on when it ties his longest", () => {
    // two runs of nine weeks, either side of a week off in early March
    const year = without({ throughDate: "2025-05-11" }, 61, 67);
    expect(year.streak).toMatchObject({ weeks: 9, startDayOfYear: 0 });

    const ring = buildRing(year);
    expect(ring.streak?.from).toBeCloseTo(edgeAngle(68, 365));
    expect(ring.streak?.to).toBeCloseTo(edgeAngle(131, 365));
    expect(ring.facts[0]).toMatchObject({ value: "9", alive: true });
    expect(ring.facts.map((fact) => fact.label)).not.toContain("weeks running");
  });

  it("makes no arc of a streak too short to speak of", () => {
    const ring = buildRing(viewFixture({ every: 80 }));
    expect(ring.streak).toBeNull();
    expect(ring.facts).toEqual([]);
    expect(ring.reach).toBe(450);
  });

  it("widens the spokes as they get fewer", () => {
    expect(buildRing(viewFixture()).spokeWidth).toBe(0.64);
    expect(buildRing(viewFixture({ every: 13 })).spokeWidth).toBe(1.15);
    expect(buildRing(viewFixture({ every: 80 })).spokeWidth).toBe(1.9);
  });

  it("times the beacon to the moment the hand reaches it", () => {
    const ring = buildRing(viewFixture({ every: 80 }));
    const latest = ring.spokes.at(-1);
    const beacon = ring.beacons[0];

    expect(latest).toBeDefined();
    expect(beacon?.at).toBe(
      `${Math.round(passesAt(latest?.day ?? 0, ring.sweepTo))}ms`,
    );
    // on the spoke's tip, inside the ring's box
    const off = Math.hypot((beacon?.left ?? 0) - 50, (beacon?.top ?? 0) - 50);
    expect(off).toBeCloseTo(40.4);
  });
});

describe("the sweep", () => {
  it("passes each day when the hand is over it", () => {
    for (const day of [0, 40, 181, 300, 364]) {
      expect(handDay(passesAt(day, 365), 365)).toBeCloseTo(day + 0.5, 1);
    }
    expect(handDay(0, 365)).toBe(0);
    expect(handDay(SWEEP_END, 365)).toBe(365);
    expect(passesAt(0, 365)).toBeGreaterThan(SWEEP_AT);
    expect(passesAt(364, 365)).toBeLessThanOrEqual(SWEEP_END);
  });

  it("knows how far sideways an arc's name reaches", () => {
    expect(widestCos(-0.2, 0.2)).toBe(1);
    expect(widestCos(TOP - 0.1, TOP + 0.1)).toBeCloseTo(Math.sin(0.1));
    expect(widestCos(0.5, 1)).toBeCloseTo(Math.cos(0.5));
  });
});

describe("painting the ring", () => {
  it("wipes the empty dial on before anything is lit", () => {
    const ring = buildRing(viewFixture());
    const { surface, dial, bloom } = surfaceOf();
    const dark = new Float32Array(ring.n).fill(-1);

    paintDial(surface, ring, 0, dark);
    expect(dial.texts()).toEqual([]);
    expect(bloom.count("fill")).toBe(0);

    dial.reset();
    paintDial(surface, ring, 200, dark);
    const early = dial.texts();
    expect(early[0]).toBe("JAN");
    expect(early.length).toBeLessThan(12);

    dial.reset();
    paintDial(surface, ring, SWEEP_AT - 1, dark);
    expect(dial.texts()).toHaveLength(12);
    expect(bloom.count("fill")).toBe(0);
  });

  it("gives days still to come a dot each, and Q days a cap", () => {
    const data = viewFixture({ throughDate: "2025-06-30" });
    const ring = buildRing(data);
    const { surface, dial } = surfaceOf();
    paintDial(surface, ring, 1e6, settled(ring));

    const track = 4;
    const dots = ring.future.filter(Boolean).length;
    const caps = ring.spokes.filter((spoke) => spoke.q).length;
    expect(dots).toBeGreaterThan(0);
    expect(caps).toBeGreaterThan(0);
    expect(dial.count("arc")).toBe(track + dots + caps);
  });

  it("parks the hand at today, and fades it out of a year gone by", () => {
    const strokesAtRest = (data: BreakdownView) => {
      const ring = buildRing(data);
      const { surface, dial } = surfaceOf();
      paintDial(surface, ring, 1e6, settled(ring));
      return dial.count("stroke") - 2 - ring.months.length;
    };
    // the glow under it and the hand itself
    expect(strokesAtRest(viewFixture({ throughDate: "2025-06-30" }))).toBe(2);
    expect(strokesAtRest(viewFixture())).toBe(0);
  });

  it("trails an afterglow behind the hand while it sweeps", () => {
    const ring = buildRing(viewFixture());
    const { surface, dial } = surfaceOf();
    const dark = new Float32Array(ring.n).fill(-1);

    paintDial(surface, ring, SWEEP_AT - 1, dark);
    const before = dial.count("arc");
    dial.reset();
    paintDial(surface, ring, SWEEP_AT + 1400, dark);
    // 22 slices, an outer and an inner arc each
    expect(dial.count("arc") - before).toBe(44);
  });

  it("lands each post on a quiet ring with a ripple", () => {
    const ring = buildRing(viewFixture({ every: 80, leadEvery: 0 }));
    const { surface, dial } = surfaceOf();
    const litAt = new Float32Array(ring.n).fill(-1);
    const first = ring.spokes[0];
    expect(first).toBeDefined();
    const t = passesAt(first?.day ?? 0, ring.sweepTo) + 100;
    litAt[first?.day ?? 0] = t - 100;

    paintDial(surface, ring, t, litAt);
    const rippling = dial.count("stroke");
    dial.reset();
    paintDial(surface, ring, t + 900, litAt);
    expect(rippling - dial.count("stroke")).toBe(1);
  });

  it("draws nothing without a size, or without a second canvas", () => {
    const ring = buildRing(viewFixture());
    const { surface, dial, over } = surfaceOf();

    paintDial({ ...surface, side: 0 }, ring, 1e6, settled(ring));
    paintStreak({ ...surface, side: 0 }, ring, 1, 1);
    expect(dial.calls).toEqual([]);
    expect(over.calls).toEqual([]);

    paintDial({ ...surface, bloom: null }, ring, 1e6, settled(ring));
    paintStreak({ ...surface, over: null }, ring, 1, 1);
    expect(dial.texts()).toHaveLength(12);
    expect(over.calls).toEqual([]);
  });

  it("draws the streak on, then fades its name in", () => {
    const ring = buildRing(viewFixture({ throughDate: "2025-06-30" }));
    const { surface, over } = surfaceOf();

    paintStreak(surface, ring, 0, 0);
    expect(over.count("stroke")).toBe(0);

    paintStreak(surface, ring, 0.5, 0);
    expect(over.count("stroke")).toBe(3);
    expect(over.texts()).toEqual([]);

    over.reset();
    paintStreak(surface, ring, 1, 1);
    expect(over.texts().join("")).toBe("26 WEEKS STRAIGHT");

    over.reset();
    paintStreak(surface, { ...ring, streak: null }, 1, 1);
    expect(over.count("stroke")).toBe(0);
  });

  it("sets the streak's name left to right, over the top or underneath", () => {
    const ring = buildRing(viewFixture());
    const text = "12 WEEKS STRAIGHT";
    for (const middle of [TOP, -TOP]) {
      const { surface, over } = surfaceOf();
      paintStreak(
        surface,
        { ...ring, streak: { from: middle - 0.5, to: middle + 0.5, text } },
        1,
        1,
      );
      const xs = over.xs("translate");
      expect(xs).toHaveLength(text.length);
      expect(xs).toEqual([...xs].sort((a, b) => a - b));
    }
  });
});
