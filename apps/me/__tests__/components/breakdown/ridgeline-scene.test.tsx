import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import {
  readMonths,
  readWeek,
} from "@/components/breakdown/scenes/ridgeline/ridge-model";
import {
  heave,
  paintRidge,
  ridgeBox,
  summitPoint,
} from "@/components/breakdown/scenes/ridgeline/ridge-paint";
import {
  ridgeProfile,
  SAMPLES_PER_MONTH,
  seeded,
  smoothed,
} from "@/components/breakdown/scenes/ridgeline/ridge-profile";
import { RidgelineScene } from "@/components/breakdown/scenes/ridgeline/ridgeline-scene";
import type { BreakdownView } from "@/lib/breakdown/view";
import { viewFixture } from "../../lib/breakdown/year-fixture";
import { stubReducedMotion } from "./helpers";

// These tests play whole animations frame by frame on a faked clock, which is
// slow on a busy CI runner: give each test room.
vi.setConfig({ testTimeout: 30_000 });

/** A 2D context that only remembers what it was asked to draw. */
function fakeContext() {
  return {
    canvas: null,
    fillStyle: "" as unknown,
    strokeStyle: "" as unknown,
    lineWidth: 0,
    lineJoin: "",
    globalCompositeOperation: "",
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    clip: vi.fn(),
    setLineDash: vi.fn(),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
  };
}
type FakeContext = ReturnType<typeof fakeContext>;
const asContext = (ctx: FakeContext) =>
  ctx as unknown as CanvasRenderingContext2D;

/** Give every canvas this context, as a browser would. */
function stubCanvas(ctx: FakeContext | null) {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() =>
    ctx ? asContext(ctx) : null,
  );
}

/** Lay the scene out as on a phone: jsdom measures everything as zero. */
function stubLayout() {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.classList.contains("bb-ridgeline-tag") ? 160 : 390;
    },
  );
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.classList.contains("bb-ridgeline-head") ? 200 : 500;
    },
  );
}

/** The same year with other numbers in its months. */
function withMonths(view: BreakdownView, posts: number[]): BreakdownView {
  const top = posts.indexOf(Math.max(...posts));
  return {
    ...view,
    months: view.months.map((month, i) => ({
      ...month,
      posts: posts[i] ?? 0,
      best: i === top && (posts[i] ?? 0) > 0,
    })),
  };
}

/** The same year with other numbers in its week, Sunday first. */
function withWeekdays(view: BreakdownView, posts: number[]): BreakdownView {
  const total = posts.reduce((sum, count) => sum + count, 0);
  const top = posts.indexOf(Math.max(...posts));
  return {
    ...view,
    totals: { ...view.totals, posts: total },
    weekdays: view.weekdays.map((day, i) => ({
      ...day,
      posts: posts[i] ?? 0,
      share: total ? Math.round(((posts[i] ?? 0) / total) * 100) : 0,
      best: i === top && (posts[i] ?? 0) > 0,
    })),
  };
}

const show = (data: BreakdownView) =>
  render(<RidgelineScene data={data} advance={vi.fn()} hold={vi.fn()} />);
const heading = (level: number) =>
  screen.getByRole("heading", { level }).textContent;
const one = (selector: string) => {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`nothing matches ${selector}`);
  return el;
};
const all = (selector: string) => [
  ...document.querySelectorAll<HTMLElement>(selector),
];
/** "12.5px" as a number: jsdom tidies a length it is given. */
const px = (length: string) => Number.parseFloat(length);

beforeEach(() => {
  stubReducedMotion();
  stubCanvas(null);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("RidgelineScene", () => {
  it("names the summit of a full year and the day that is his", () => {
    // a post every third day: 122 of them, July and December the busiest
    show(viewFixture({ every: 3 }));

    expect(screen.getByText("Your rhythm")).toBeDefined();
    expect(heading(2)).toBe("July was your summit.");
    expect(screen.getByText("Not one flat month all year.")).toBeDefined();
    expect(one(".bb-ridgeline-tag").textContent).toBe("July: 11 posts");
    expect(
      screen.getByText(
        "Your posts by month in 2025, drawn as a ridgeline: January 10, " +
          "February 10, March 10, April 10, May 10, June 10, July 11, " +
          "August 10, September 10, October 10, November 10, December 11.",
      ),
    ).toBeDefined();

    // twelve months under the range, the best of them picked out
    const months = all(".bb-ridgeline-months li");
    expect(months.map((li) => li.textContent).join("")).toBe("JFMAMJJASOND");
    expect(
      months.map((li) => li.className === "bb-ridgeline-month--best"),
    ).toEqual(Array.from({ length: 12 }, (_, i) => i === 6));

    // Sunday, Wednesday and Thursday tie on 18
    expect(heading(3)).toBe("Sunday, in a dead heat");
    expect(screen.getByText("Tied with Wed and Thu, 15% each.")).toBeDefined();
    const bars = all(".bb-ridgeline-eq li");
    expect(bars.map((li) => li.querySelector(".bb-sr")?.textContent)).toEqual([
      "Sunday: 18 posts",
      "Monday: 17 posts",
      "Tuesday: 17 posts",
      "Wednesday: 18 posts",
      "Thursday: 18 posts",
      "Friday: 17 posts",
      "Saturday: 17 posts",
    ]);
    expect(all(".bb-ridgeline-slot--best")).toHaveLength(1);
    expect(all(".bb-ridgeline-halo")).toHaveLength(1);
    // the tallest bar stops short of its column, with room to overshoot
    expect(
      one(".bb-ridgeline-slot--best").style.getPropertyValue(
        "--bb-ridgeline-level",
      ),
    ).toBe("0.86");
  });

  it("gives a man with one clear day his day", () => {
    show(viewFixture({ every: 7 }));
    expect(heading(3)).toBe("You're a Thursday man");
    expect(screen.getByText("100% of your posts")).toBeDefined();
    // six days he never posted on: a stub in the ground, no bar, no count
    expect(all(".bb-ridgeline-slot--zero")).toHaveLength(6);
    expect(all(".bb-ridgeline-stub")).toHaveLength(6);
    expect(all(".bb-ridgeline-bar")).toHaveLength(1);
    expect(one(".bb-ridgeline-count").textContent).toBe("52");
  });

  it("makes one small hill of a single post", () => {
    show(viewFixture({ every: 400 }));

    expect(heading(2)).toBe("One peak on the map.");
    expect(screen.getByText("More ground to cover.")).toBeDefined();
    expect(one(".bb-ridgeline-tag").textContent).toBe("January: 1 post");
    expect(heading(3)).toBe("A Thursday man, so far");
    expect(
      screen.getByText("Your one post landed on a Thursday."),
    ).toBeDefined();
    expect(all(".bb-ridgeline-month--flat")).toHaveLength(11);
  });

  it("stays one peak for a man with two weeks behind him", () => {
    // January 2 and 9, and the year not yet two weeks old
    show(viewFixture({ every: 7, throughDate: "2025-01-12" }));

    expect(heading(2)).toBe("One peak on the map.");
    expect(one(".bb-ridgeline-tag").textContent).toBe("January: 2 posts");
    expect(heading(3)).toBe("You're a Thursday man");
    expect(all(".bb-ridgeline-month--future")).toHaveLength(11);
    expect(all(".bb-ridgeline-month--flat")).toHaveLength(0);
  });

  it("leaves the months to come out of a year still going", () => {
    const ctx = fakeContext();
    stubCanvas(ctx);
    show(viewFixture({ throughDate: "2025-07-15" }));

    expect(heading(2)).toBe("January was your summit.");
    expect(screen.getByText("Not one flat month so far.")).toBeDefined();
    expect(
      screen.getByText(
        "Your posts by month in 2025, drawn as a ridgeline: January 8, " +
          "February 7, March 8, April 7, May 8, June 7, July 4.",
      ),
    ).toBeDefined();
    expect(all(".bb-ridgeline-month--future")).toHaveLength(5);
    // the trail on from July is dotted in
    expect(ctx.setLineDash).toHaveBeenCalledWith([2, 6]);
  });

  it("draws the finished range, and no trail past a year that is over", () => {
    const ctx = fakeContext();
    stubCanvas(ctx);
    show(viewFixture({ every: 3 }));

    expect(ctx.clearRect).toHaveBeenCalled();
    // four ranges filled down to the ground: once flat, once risen
    expect(ctx.fill).toHaveBeenCalledTimes(8);
    expect(ctx.setLineDash).not.toHaveBeenCalled();
  });

  it("plants the flag on the summit and keeps its label on the stage", () => {
    stubCanvas(fakeContext());
    stubLayout();
    const data = viewFixture({ every: 3 });
    show(data);

    // July's top, on a canvas 390 wide whose range may stand 206 high
    const { range } = readMonths(data);
    const x = (range.summitAt / (range.near.length - 1)) * 390;
    const y = 500 - 206 * (range.near[range.summitAt] ?? 0);
    const place = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    expect(one(".bb-ridgeline-summit").style.transform).toBe(place);
    expect(px(one(".bb-ridgeline-glow").style.left)).toBeCloseTo(x, 0);
    expect(px(one(".bb-ridgeline-glow").style.top)).toBeCloseTo(y, 0);
    // the label sits centred over the flag
    expect(px(one(".bb-ridgeline-tag").style.left)).toBe(-80);
    expect(one(".bb-ridgeline-flag").className).toBe("bb-ridgeline-flag");
    expect(
      one(".bb-ridgeline").style.getPropertyValue("--bb-ridgeline-summit"),
    ).toBe(`${((x / 390) * 100).toFixed(1)}%`);
  });

  it("turns the flag and pulls the label in at the right-hand edge", () => {
    stubCanvas(fakeContext());
    stubLayout();
    const data = withMonths(
      viewFixture(),
      [3, 4, 2, 5, 6, 4, 7, 8, 6, 9, 11, 16],
    );
    show(data);

    expect(heading(2)).toBe("December was your summit.");
    const { range } = readMonths(data);
    const x = (range.summitAt / (range.near.length - 1)) * 390;
    // 160 wide, and never nearer than 12 to the edge
    expect(px(one(".bb-ridgeline-tag").style.left)).toBeCloseTo(
      390 - 12 - 160 - x,
      0,
    );
    expect(
      one(".bb-ridgeline-flag").classList.contains("bb-ridgeline-flag--left"),
    ).toBe(x > 350);
  });

  it("copes with a browser that gives no canvas", () => {
    // stubbed to null in beforeEach, as jsdom has it
    expect(() => show(viewFixture())).not.toThrow();
    expect(heading(2)).toBe("January was your summit.");
  });

  it("raises the range frame by frame, and stops when the scene goes", () => {
    stubReducedMotion(false);
    vi.useFakeTimers();
    const ctx = fakeContext();
    stubCanvas(ctx);
    const { unmount } = show(viewFixture({ every: 3 }));

    // flat ground first, then a frame at a time
    expect(ctx.clearRect).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    const drawn = ctx.clearRect.mock.calls.length;
    expect(drawn).toBeGreaterThan(10);
    expect(vi.getTimerCount()).toBe(1);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(3000);
    expect(ctx.clearRect).toHaveBeenCalledTimes(drawn);
  });

  it("runs one rise, not two, under Strict Mode", () => {
    stubReducedMotion(false);
    vi.useFakeTimers();
    stubCanvas(fakeContext());
    const { unmount } = render(
      <StrictMode>
        <RidgelineScene data={viewFixture()} advance={vi.fn()} hold={vi.fn()} />
      </StrictMode>,
    );
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("measures again when the stage changes size, until it goes", () => {
    const observed: Element[] = [];
    const disconnect = vi.fn();
    let resize: () => void = () => undefined;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe(el: Element) {
          observed.push(el);
        }
        disconnect = disconnect;
      },
    );
    const ctx = fakeContext();
    stubCanvas(ctx);
    const { unmount } = show(viewFixture());

    expect(observed.map((el) => el.className)).toEqual([
      "bb-ridgeline-canvas",
      "bb-ridgeline-head",
      "bb-ridgeline-tag",
    ]);
    const drawn = ctx.clearRect.mock.calls.length;
    resize();
    expect(ctx.clearRect).toHaveBeenCalledTimes(drawn + 1);

    unmount();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});

describe("readMonths", () => {
  it("counts the months he climbed and the months on the flat", () => {
    // a post every 45 days misses March, June and October
    const months = readMonths(viewFixture({ every: 45 }));
    expect(months.sparse).toBe(false);
    expect(months.lede).toBe("9 months of climbing, 3 on the flat.");
    expect(months.marks.filter((m) => m.flat).map((m) => m.label)).toEqual([
      "Mar",
      "Jun",
      "Oct",
    ]);
  });

  it("does not call the month just begun flat before he has posted in it", () => {
    // a post in every month through August, opened on September 1
    const data = viewFixture({ throughDate: "2025-09-01" });
    expect(data.months[8]).toMatchObject({ posts: 0, future: false });
    const months = readMonths(data);

    expect(months.lede).toBe("Not one flat month so far.");
    expect(months.marks[8]).toMatchObject({ flat: false, future: false });
  });

  it("counts an empty month once it has run out, or the year is over", () => {
    const through = (posts: number[], throughDate: string) =>
      readMonths(withMonths(viewFixture({ throughDate }), posts));
    const noSeptember = [8, 7, 8, 7, 8, 7, 8, 8, 0, 0, 0, 0];

    // the last day of an empty September: it is flat now
    const gone = through(noSeptember, "2025-09-30");
    expect(gone.lede).toBe("8 months of climbing, 1 on the flat.");
    expect(gone.marks[8]?.flat).toBe(true);
    // an empty month earlier in a year still going is flat all the same
    const earlier = through([8, 7, 0, 7, 8, 7, 8, 8, 0, 0, 0, 0], "2025-09-01");
    expect(earlier.lede).toBe("7 months of climbing, 1 on the flat.");
    expect(earlier.marks.map((m) => m.flat).slice(0, 9)).toEqual([
      false,
      false,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
    // and an empty December in a finished year is a month missed
    expect(
      through([8, 7, 8, 7, 8, 7, 8, 8, 7, 8, 7, 0], "2025-12-31").lede,
    ).toBe("11 months of climbing, 1 on the flat.");
  });

  it("starts a first year at his first post", () => {
    const rookie = {
      ...withMonths(
        viewFixture({ postsBefore: 0 }),
        [0, 0, 0, 6, 7, 8, 9, 6, 7, 8, 9, 7],
      ),
      isFirstYear: true,
    };
    expect(readMonths(rookie).lede).toBe(
      "Not one flat month since you showed up.",
    );
    // the same months from a man who has been around are three on the flat
    expect(readMonths({ ...rookie, isFirstYear: false }).lede).toBe(
      "9 months of climbing, 3 on the flat.",
    );
  });

  it("is one peak for three posts or fewer, however they fall", () => {
    const thin = withMonths(viewFixture(), [0, 0, 2, 1, 0, 0, 0, 0, 0, 0, 0]);
    const months = readMonths({
      ...thin,
      totals: { ...thin.totals, posts: 3 },
    });
    expect(months.sparse).toBe(true);
    expect(months.bestMonth).toBe("March");
    expect(months.bestMonthPosts).toBe("2 posts");
  });

  it("keeps the summit the highest ground in the picture", () => {
    for (const options of [{ every: 3 }, { every: 400 }, { every: 45 }]) {
      const { range } = readMonths(viewFixture(options));
      const top = range.near[range.summitAt] ?? 0;
      expect(top).toBe(Math.max(...range.near));
      expect(Math.max(...range.far, ...range.farther)).toBeLessThan(top);
      // the hills in front never hide his
      range.front.forEach((height, i) =>
        expect(height).toBeLessThanOrEqual(range.near[i] ?? 0),
      );
    }
  });

  it("makes one post a little hill and a busy month a mountain", () => {
    const hill = readMonths(viewFixture({ every: 400 })).range;
    const mountain = readMonths(viewFixture({ every: 3 })).range;
    expect(Math.max(...hill.near)).toBeLessThan(0.3);
    expect(Math.max(...mountain.near)).toBe(1);
  });

  it("puts the flag over the best month and the mist over the rest", () => {
    const data = viewFixture({ every: 3, throughDate: "2025-09-20" });
    const { range } = readMonths(data);
    const best = data.months.findIndex((m) => m.best);
    expect(best).toBe(6);
    expect(range.summitAt).toBeGreaterThanOrEqual(best * SAMPLES_PER_MONTH);
    expect(range.summitAt).toBeLessThanOrEqual((best + 1) * SAMPLES_PER_MONTH);
    // October is the first month that hasn't happened
    expect(range.mistFrom).toBe(9 / 12);
    expect(readMonths(viewFixture()).range.mistFrom).toBe(1);
  });

  it("draws the same man the same range every time", () => {
    const again = readMonths(viewFixture()).range.near;
    expect(readMonths(viewFixture()).range.near).toEqual(again);
    expect(
      readMonths(viewFixture({ f3Name: "Crowbar" })).range.near,
    ).not.toEqual(again);
  });

  it("finds a summit even when no month is marked the best", () => {
    const data = viewFixture({ every: 3 });
    const months = readMonths({
      ...data,
      months: data.months.map((m) => ({ ...m, best: false })),
    });
    expect(months.bestMonth).toBe("July");
    expect(readMonths({ ...data, months: [] }).bestMonth).toBe("");
  });
});

describe("readWeek", () => {
  it("names the days he is tied with, or counts them past three", () => {
    const view = viewFixture();
    expect(readWeek(withWeekdays(view, [0, 9, 9, 4, 3, 2, 1])).sub).toBe(
      "Tied with Tue, 32% each.",
    );
    expect(readWeek(withWeekdays(view, [0, 9, 9, 9, 9, 2, 1])).sub).toBe(
      "Tied with Tue, Wed and Thu, 23% each.",
    );
    const even = readWeek(withWeekdays(view, [5, 5, 5, 5, 5, 5, 5]));
    expect(even.before + even.day + even.after).toBe("Sunday, in a dead heat");
    expect(even.sub).toBe("Tied with 6 other days, 14% each.");
  });

  it("scales the bars to the busiest day and gives each its own jumps", () => {
    const { bars } = readWeek(
      withWeekdays(viewFixture(), [0, 20, 10, 5, 0, 0, 0]),
    );
    expect(bars.map((bar) => bar.label)).toEqual([
      "Sun",
      "Mon",
      "Tue",
      "Wed",
      "Thu",
      "Fri",
      "Sat",
    ]);
    expect(bars.map((bar) => bar.fill)).toEqual([
      0, 0.86, 0.43, 0.215, 0, 0, 0,
    ]);
    expect(bars.map((bar) => bar.best)).toEqual([
      false,
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
    const jumps = bars.flatMap((bar) => bar.jumps);
    expect(new Set(jumps).size).toBe(28);
    for (const jump of jumps) {
      expect(jump).toBeGreaterThanOrEqual(0.14);
      expect(jump).toBeLessThan(0.92);
    }
  });

  it("falls back to the busiest day, and to nothing without a week", () => {
    const view = withWeekdays(viewFixture(), [0, 2, 6, 1, 0, 0, 0]);
    const unmarked = {
      ...view,
      weekdays: view.weekdays.map((day) => ({ ...day, best: false })),
    };
    expect(readWeek(unmarked).day).toBe("Tuesday");
    expect(readWeek({ ...view, weekdays: [] })).toEqual({
      before: "",
      day: "",
      after: "",
      sub: "",
      bars: [],
    });
  });
});

describe("ridgeProfile", () => {
  const options = { shift: 0, notch: 0.1, crag: 0.13, grain: 2.4, ground: 0 };

  it("gives a row of heights from January's edge to December's", () => {
    const heights = Array.from({ length: 12 }, (_, i) => (i + 1) / 12);
    const profile = ridgeProfile(heights, seeded("Sandbag"), options);
    expect(profile).toHaveLength(12 * SAMPLES_PER_MONTH + 1);
    for (const height of profile) {
      expect(height).toBeGreaterThanOrEqual(0);
      expect(height).toBeLessThanOrEqual(1);
    }
  });

  it("stays flat where nothing happened", () => {
    const profile = ridgeProfile(
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      seeded("Sandbag"),
      options,
    );
    expect(new Set(profile)).toEqual(new Set([0]));
  });

  it("rolls the empty ground when asked for some", () => {
    const profile = ridgeProfile(
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      seeded("Sandbag"),
      { ...options, ground: 0.1 },
    );
    expect(Math.min(...profile)).toBeGreaterThan(0.05);
    expect(Math.max(...profile)).toBeLessThan(0.15);
  });

  it("brings the summit month to a point that tops the range", () => {
    const heights = [0.2, 0.4, 0.9, 1, 0.95, 0.3, 0, 0, 0.5, 0.6, 0.7, 0.8];
    const profile = ridgeProfile(heights, seeded("Sandbag", 1), {
      ...options,
      summit: 3,
    });
    const top = profile.indexOf(Math.max(...profile));
    expect(profile[top]).toBe(1);
    expect(top).toBeGreaterThanOrEqual(3 * SAMPLES_PER_MONTH);
    expect(top).toBeLessThanOrEqual(4 * SAMPLES_PER_MONTH);
    // the middle of the empty months is down on the ground
    expect(profile[7 * SAMPLES_PER_MONTH] ?? 1).toBeLessThan(0.05);
  });

  it("holds a plateau level instead of swinging past it", () => {
    // no notches and no chipping: only the line through the months is left
    const smooth = { shift: 0, notch: 0, crag: 0, grain: 1, ground: 0 };
    const profile = ridgeProfile(
      [0, 0, 1, 1, 1, 0, 0, 0.2, 0.9, 0.1, 0, 0],
      seeded("Sandbag"),
      smooth,
    );
    for (const height of profile) {
      expect(height).toBeGreaterThanOrEqual(0);
      expect(height).toBeLessThanOrEqual(1);
    }
    // between the middles of March and May it never leaves the top
    const plateau = profile.slice(
      2.5 * SAMPLES_PER_MONTH,
      4.5 * SAMPLES_PER_MONTH + 1,
    );
    expect(new Set(plateau)).toEqual(new Set([1]));
  });

  it("slides sideways with a shift", () => {
    const smooth = { shift: 0, notch: 0, crag: 0, grain: 1, ground: 0 };
    const heights = [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0];
    const still = ridgeProfile(heights, seeded("Sandbag"), smooth);
    const moved = ridgeProfile(heights, seeded("Sandbag"), {
      ...smooth,
      shift: 2,
    });
    expect(moved.indexOf(1) - still.indexOf(1)).toBe(2 * SAMPLES_PER_MONTH);
  });
});

describe("seeded and smoothed", () => {
  it("gives the same run for the same text, and another for another", () => {
    const run = (text: string, salt?: number) => {
      const random = seeded(text, salt);
      return [random(), random(), random()];
    };
    expect(run("Sandbag")).toEqual(run("Sandbag"));
    expect(run("Sandbag")).not.toEqual(run("Crowbar"));
    expect(run("Sandbag", 1)).not.toEqual(run("Sandbag", 2));
    for (const value of run("Sandbag")) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });

  it("averages each month with its neighbours, holding the ends", () => {
    expect(smoothed([0, 4, 0])).toEqual([1, 2, 1]);
    expect(smoothed([9, 0, 0, 0, 0], 2)).toEqual([6, 3, 1, 0, 0]);
    expect(smoothed([])).toEqual([]);
  });
});

describe("painting the range", () => {
  it("keeps the summit under the heading, with room for the flag", () => {
    expect(ridgeBox(390, 500, 200)).toEqual({
      width: 390,
      ground: 500,
      peak: 206,
    });
    // a tall stage: no more than seven tenths of it
    expect(ridgeBox(390, 1000, 100).peak).toBe(700);
    // a squeezed one: never less than a hill worth looking at
    expect(ridgeBox(390, 200, 190).peak).toBe(56);
  });

  it("finds the summit on the canvas", () => {
    const { range } = readMonths(viewFixture({ every: 3 }));
    const point = summitPoint(range, ridgeBox(390, 500, 200));
    expect(point.x).toBeCloseTo(
      (range.summitAt / (12 * SAMPLES_PER_MONTH)) * 390,
    );
    expect(point.y).toBeCloseTo(500 - 206);
  });

  it("heaves up past its height, then settles on it", () => {
    expect(heave(0)).toBeCloseTo(0);
    expect(heave(1)).toBe(1);
    expect(Math.max(heave(0.6), heave(0.7), heave(0.8))).toBeGreaterThan(1);
  });

  it("starts from flat ground and rises from the left", () => {
    const { range } = readMonths(viewFixture({ every: 3 }));
    const box = ridgeBox(390, 500, 200);
    const tops = (t: number) => {
      const ctx = fakeContext();
      paintRidge(asContext(ctx), range, box, t);
      return [...ctx.moveTo.mock.calls, ...ctx.lineTo.mock.calls].map(
        (call) => ({ x: Number(call[0]), y: Number(call[1]) }),
      );
    };
    // nothing stands above the ground before it begins
    expect(Math.min(...tops(0).map((point) => point.y))).toBe(500);
    // part way through, the left is up and the right has yet to move
    const half = tops(0.4);
    const left = half.filter((point) => point.x < 100);
    const right = half.filter((point) => point.x > 330);
    expect(Math.min(...left.map((point) => point.y))).toBeLessThan(400);
    expect(Math.min(...right.map((point) => point.y))).toBe(500);
    // at the end the summit stands at its full height
    expect(Math.min(...tops(1).map((point) => point.y))).toBeCloseTo(294);
  });
});
