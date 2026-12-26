import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import type { RaceRow } from "@/components/breakdown/scenes/home/home-plan";
import type { RaceRowEls } from "@/components/breakdown/scenes/home/race";
import type { BreakdownView } from "@/lib/breakdown/view";
import { planHome } from "@/components/breakdown/scenes/home/home-plan";
import { HomeScene } from "@/components/breakdown/scenes/home/home-scene";
import {
  barFraction,
  buildClock,
  createRace,
  monthOf,
  reorder,
  standingsAt,
} from "@/components/breakdown/scenes/home/race";
import { burst } from "@/components/breakdown/scenes/home/sparks";
import { viewFixture } from "../../lib/breakdown/year-fixture";
import { stubReducedMotion } from "./helpers";

// These tests play whole animations frame by frame on a faked clock, which is
// slow on a busy CI runner: give each test room.
vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => stubReducedMotion());

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = (data: BreakdownView) =>
  render(<HomeScene data={data} advance={vi.fn()} hold={vi.fn()} />);

const heading = () => screen.getByRole("heading", { level: 2 }).textContent;

/** Each row of the race as "name count", top to bottom. */
const race = () =>
  screen
    .getAllByRole("listitem")
    .map((row) => ({
      text: `${row.querySelector(".bb-home-name span")?.textContent} ${row.querySelector(".bb-home-count")?.textContent}`,
      rank: Number(row.style.getPropertyValue("--bb-home-rank")),
    }))
    .sort((a, b) => a.rank - b.rank)
    .map((row) => row.text);

/** A number with its label from the row of stats under the verdict. */
const stat = (label: string) =>
  screen.getByText(label).parentElement?.querySelector("b")?.textContent;

/** A year with the home AO renamed. */
function renamed(data: BreakdownView, name: string): BreakdownView {
  const home = { ...data.home, name };
  return { ...data, home, aos: [home, ...data.aos.slice(1)] };
}

describe("HomeScene", () => {
  it("names the home AO and its numbers once the race is run", () => {
    const { container } = show(viewFixture());

    expect(heading()).toBe("The Depot is home.");
    expect(screen.getByText("Home base")).toBeDefined();
    expect(screen.getByText("Your AOs, post by post.")).toBeDefined();
    expect(
      screen.getByText("4 AOs this year, and one you kept coming back to."),
    ).toBeDefined();
    expect(stat("posts there")).toBe("46");
    expect(stat("of your posts")).toBe("51%");
    expect(screen.queryByText(/Qs? there/)).toBeNull();
    expect(screen.getByText("Riverside")).toBeDefined();
    expect(screen.getByText("First 2025 post there Jan 2")).toBeDefined();

    expect(
      screen.getByRole("list", { name: "Your top AOs by posts through 2025" }),
    ).toBeDefined();
    expect(race()).toEqual([
      "The Depot 46",
      "Ironworks 15",
      "Summit 15",
      "Quarry 15",
    ]);

    const scene = container.querySelector(".bb-home");
    expect(scene?.classList.contains("bb-home-done")).toBe(true);
    const rows = screen.getAllByRole("listitem");
    expect(rows.every((row) => row.classList.contains("bb-home-in"))).toBe(
      true,
    );
    expect(rows[0]?.classList.contains("bb-home-lead")).toBe(true);
    expect(rows[0]?.querySelector(".bb-home-crown")).not.toBeNull();
    expect(rows[0]?.style.getPropertyValue("--bb-home-f")).toBe("1.0000");
    expect(container.querySelectorAll(".bb-home-flag")).toHaveLength(1);
  });

  it("says how many of his AOs are in the race when there are more", () => {
    const data = viewFixture();
    show({ ...data, totals: { ...data.totals, aos: 9 } });
    expect(
      screen.getByText("Your top 4 of 9 AOs, post by post."),
    ).toBeDefined();
    expect(
      screen.getByText("9 AOs this year, and one you kept coming back to."),
    ).toBeDefined();
  });

  it("charges one bar up for a man with one AO", () => {
    const { container } = show(viewFixture({ aos: 1 }));

    expect(heading()).toBe("One AO. All in.");
    expect(screen.getByText("Your 2025, post by post.")).toBeDefined();
    expect(
      screen.getByText(
        "All 91 of your posts, at The Depot. You know where you belong.",
      ),
    ).toBeDefined();
    expect(race()).toEqual(["The Depot 91"]);
    expect(stat("posts there")).toBe("91");
    expect(stat("Qs there")).toBe("11");
    expect(screen.queryByText("of your posts")).toBeNull();
    expect(container.querySelector(".bb-home-race--solo")).not.toBeNull();
    // no crown for winning a race of one, and too many posts for cells
    expect(container.querySelector(".bb-home-crown")).toBeNull();
    expect(container.querySelector(".bb-home-cells")).toBeNull();
  });

  it("lets the bar speak for a man with one post", () => {
    const { container } = show(
      viewFixture({ aos: 1, every: 400, leadEvery: 0, postsBefore: 0 }),
    );

    expect(heading()).toBe("One AO. All in.");
    expect(
      screen.getByText(
        "One post, and it was at The Depot. The flag's planted, and the PAX there know your name.",
      ),
    ).toBeDefined();
    expect(race()).toEqual(["The Depot 1"]);
    expect(screen.queryByText(/posts? there$/)).toBeNull();
    expect(screen.getByText("Posted Jan 2")).toBeDefined();
    const cells = container.querySelector<HTMLElement>(".bb-home-cells");
    expect(cells?.style.getPropertyValue("--bb-home-cells")).toBe("1");
  });

  it("calls a dead heat too close to call, with no crown", () => {
    // 122 posts, turn and turn about
    const data = viewFixture({ aos: 2, every: 3 });
    expect(data.aos[1]?.posts).toBe(data.home.posts);
    const { container } = show(data);

    expect(heading()).toBe("Too close to call.");
    expect(
      screen.getByText(
        "The Depot and Ironworks finished dead even at 61 posts. The Depot gets the flag, for now.",
      ),
    ).toBeDefined();
    // a tie ends in the order the year did
    expect(race()).toEqual(["The Depot 61", "Ironworks 61"]);
    expect(container.querySelector(".bb-home-crown")).toBeNull();
    expect(container.querySelector(".bb-home-race--few")).not.toBeNull();
    expect(container.querySelectorAll(".bb-home-flag")).toHaveLength(1);
  });

  it("leaves out what the year doesn't have", () => {
    const data = viewFixture();
    const home = { ...data.home, regionLabel: null, firstDate: null };
    const { container } = show({ ...data, home });
    expect(heading()).toBe("The Depot is home.");
    expect(container.querySelector(".bb-home-meta")).toBeNull();
  });

  it("runs the race week by week, then plants the flag", () => {
    stubReducedMotion(false);
    vi.useFakeTimers();
    const { container, unmount } = show(viewFixture());
    const scene = container.querySelector(".bb-home");
    const month = container.querySelector(".bb-home-ticker-month");

    expect(race()[0]).toBe("The Depot 0");
    vi.advanceTimersByTime(350 + 2400);
    const midway = Number(
      screen.getAllByRole("listitem")[0]?.querySelector(".bb-home-count")
        ?.textContent,
    );
    expect(midway).toBeGreaterThan(10);
    expect(midway).toBeLessThan(40);
    expect(month?.textContent).not.toBe("January");
    expect(month?.textContent).not.toBe("December");
    expect(scene?.classList.contains("bb-home-done")).toBe(false);

    vi.advanceTimersByTime(2600);
    expect(scene?.classList.contains("bb-home-done")).toBe(true);
    expect(race()).toEqual([
      "The Depot 46",
      "Ironworks 15",
      "Summit 15",
      "Quarry 15",
    ]);
    expect(month?.textContent).toBe("December");

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("throws sparks off the flag once it is planted", () => {
    stubReducedMotion(false);
    vi.useFakeTimers();
    const fill = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      ellipse: vi.fn(),
      fill,
    } as never);
    // a stage with some size to it, which jsdom never lays out
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 390, 788),
    );
    const { unmount } = show(viewFixture());

    vi.advanceTimersByTime(350 + 4800 + 100);
    expect(fill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(420 + 100);
    // 34 of them for a race, more for a man with one AO
    expect(fill.mock.calls.length).toBeGreaterThanOrEqual(34);
    expect(fill.mock.calls.length % 34).toBe(0);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives up the small print when the rows are cramped", () => {
    // each row gets 25 pixels of a short stage, caption or no caption
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100);
    const observed: Element[] = [];
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe(el: Element) {
          observed.push(el);
        }
        disconnect = disconnect;
      },
    );
    const { container, unmount } = show(viewFixture());
    const scene = container.querySelector(".bb-home");

    expect(scene?.classList.contains("bb-home-tight")).toBe(true);
    expect(scene?.classList.contains("bb-home-tighter")).toBe(true);
    expect(observed).toEqual([scene]);
    unmount();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it("keeps the small print when there is room", () => {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
    const { container } = show(viewFixture());
    const scene = container.querySelector(".bb-home");
    expect(scene?.classList.contains("bb-home-tight")).toBe(false);
    expect(scene?.classList.contains("bb-home-tighter")).toBe(false);
  });

  it("leaves nothing running when he moves on mid-race", () => {
    stubReducedMotion(false);
    vi.useFakeTimers();
    const { unmount } = show(viewFixture());
    vi.advanceTimersByTime(1200);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("planHome", () => {
  it("steps the headline down for a long AO name", () => {
    const data = viewFixture();
    expect(planHome(renamed(data, "Depot")).titleSize).toBe("");
    expect(planHome(data).titleSize).toBe("long");
    expect(
      planHome(renamed(data, "The Old Mill Pond Amphitheater")).titleSize,
    ).toBe("xl");
    expect(planHome(viewFixture({ aos: 2, every: 3 })).titleSize).toBe("long");
    expect(
      planHome(
        renamed(viewFixture({ aos: 1 }), "The Old Mill Pond Amphitheater"),
      ).titleSize,
    ).toBe("");
  });

  it("knows a race from a runaway", () => {
    // 46 posts to 45
    const close = viewFixture({ aos: 2 });
    expect(planHome(close).lede).toBe(
      "Ironworks made it a race. The Depot held on by 1 post.",
    );
    expect(planHome({ ...close, complete: false }).lede).toBe(
      "Ironworks is making it a race. The Depot is ahead by 1 post.",
    );

    const data = viewFixture();
    const loyal = { ...data, home: { ...data.home, share: 80 } };
    expect(planHome(loyal).lede).toBe("You know where you belong.");
  });

  it("doesn't call a year still going finished", () => {
    const even = viewFixture({ aos: 2, throughDate: "2025-12-27" });
    expect(even.complete).toBe(false);
    expect(even.aos[1]?.posts).toBe(even.home.posts);
    expect(planHome(even).lede).toBe(
      "The Depot and Ironworks are dead even at 45 posts. The Depot gets the flag, for now.",
    );
  });

  it("finds something to say about a handful of posts", () => {
    // three posts: two at one AO, one at another
    const few = planHome(viewFixture({ aos: 2, every: 150, leadEvery: 0 }));
    expect(few.lede).toBe("2 of your 3 posts. That's how a home starts.");
    expect(few.quick).toBe(true);
    expect(few.few).toBe(true);
    expect(few.stats).toEqual([
      { value: "2", label: "posts there" },
      { value: "67%", label: "of your posts" },
    ]);

    const three = planHome(viewFixture({ aos: 1, every: 150, leadEvery: 0 }));
    expect(three.lede).toBe(
      "All 3 of your posts, at The Depot. The flag's planted, and the PAX there know your name.",
    );
    expect(three.cells).toBe(3);
    expect(three.stats).toEqual([]);

    // one post, and he led it
    const led = planHome(viewFixture({ aos: 1, every: 400, leadEvery: 1 }));
    expect(led.stats).toEqual([
      { value: "1", label: "post there" },
      { value: "1", label: "Q there" },
    ]);
  });

  it("dates his first post there by the kind of year it was", () => {
    expect(planHome(viewFixture({ postsBefore: 0 })).first).toBe(
      "First post there Jan 2",
    );
    expect(planHome(viewFixture()).first).toBe("First 2025 post there Jan 2");
  });

  it("ends each bar on the AO's own count, and copes with no race", () => {
    const data = viewFixture();
    const home = { ...data.home, posts: 1200 };
    const capped = planHome({
      ...data,
      home,
      aos: [home, ...data.aos.slice(1)],
    });
    expect(capped.rows[0]?.total).toBe(1200);
    expect(capped.top).toBe(1200);

    const empty = planHome({
      ...data,
      aoRace: { weekStarts: [], series: [] },
    });
    expect(empty.rows).toHaveLength(1);
    expect(empty.rows[0]).toMatchObject({ name: "The Depot", total: 46 });
    expect(empty.solo).toBe(true);
  });
});

describe("the race's clock", () => {
  it("hurries through weeks with nothing in them", () => {
    // posts in the first and last of ten weeks
    const clock = buildClock([[1, 1, 1, 1, 1, 1, 1, 1, 1, 2]], 10);
    expect(clock).toHaveLength(10);
    expect(clock[9]).toBe(1);
    const busy = clock[0]!;
    const quiet = clock[1]! - clock[0]!;
    expect(quiet).toBeLessThan(busy);
    // eight quiet weeks between them take no more than a third of the time
    expect(clock[8]! - clock[0]!).toBeLessThanOrEqual(1 / 3 + 1e-9);
    for (let i = 1; i < clock.length; i++) {
      expect(clock[i]!).toBeGreaterThan(clock[i - 1]!);
    }
  });

  it("gives a big week more time, and copes with none at all", () => {
    const clock = buildClock([[1, 6, 7]], 3);
    expect(clock[1]! - clock[0]!).toBeGreaterThan(clock[0]!);
    expect(buildClock([], 0)).toEqual([1]);
    expect(buildClock([[0, 0]], 2)).toEqual([0.5, 1]);
    expect(buildClock([[1, 2]], 2)).toEqual([0.5, 1]);
  });

  it("puts a week in the month its last day is in, inside the year", () => {
    expect(monthOf("2024-12-30", 2025)).toBe("January");
    expect(monthOf("2025-03-31", 2025)).toBe("April");
    expect(monthOf("2025-12-29", 2025)).toBe("December");
    expect(monthOf("2024-12-23", 2025)).toBe("January");
    expect(monthOf("", 2025)).toBe("");
  });

  it("reads the standings part-way through a week", () => {
    const rows: RaceRow[] = [
      { key: "a", name: "A", color: "#fff", cumulative: [2, 4], total: 5 },
      { key: "b", name: "B", color: "#000", cumulative: [0, 1], total: 1 },
    ];
    const clock = [0.5, 1];
    expect(standingsAt(rows, clock, 0.25)).toEqual({ week: 0, values: [1, 0] });
    expect(standingsAt(rows, clock, 0.75)).toEqual({
      week: 1,
      values: [3, 0.5],
    });
    // at the end each row is its own total
    expect(standingsAt(rows, clock, 1)).toEqual({ week: 1, values: [5, 1] });
    expect(standingsAt(rows, [1], 0.5).values).toEqual([1, 0]);
  });

  it("keeps a first post visible beside a hundred", () => {
    expect(barFraction(0, 100)).toBe(0);
    expect(barFraction(1, 100)).toBeGreaterThan(0.04);
    expect(barFraction(100, 100)).toBeCloseTo(1);
    expect(barFraction(0.5, 100)).toBeLessThan(barFraction(1, 100));
  });

  it("only moves a row up once it is truly past the one above", () => {
    const order = [0, 1, 2];
    reorder(order, [3, 3, 1], false);
    expect(order).toEqual([0, 1, 2]);
    reorder(order, [3, 4, 5], false);
    expect(order).toEqual([2, 1, 0]);
    // level again: they stay where they are until it's over
    reorder(order, [5, 5, 5], false);
    expect(order).toEqual([2, 1, 0]);
    reorder(order, [5, 5, 5], true);
    expect(order).toEqual([0, 1, 2]);
  });
});

describe("createRace", () => {
  /**
   * The moving parts of a row, built by hand, with what was animated on it:
   * `pop` as it comes in, `flash` as it overtakes.
   */
  function rowEls() {
    const row = document.createElement("li");
    const body = document.createElement("div");
    const bar = document.createElement("span");
    const count = document.createElement("span");
    const pop = vi.fn();
    const flash = vi.fn();
    body.animate = pop;
    bar.animate = flash;
    row.append(body, bar, count);
    const els: RaceRowEls = { row, body, bar, count };
    return { ...els, pop, flash };
  }

  const rows: RaceRow[] = [
    { key: "a", name: "A", color: "#fff", cumulative: [0, 1, 6], total: 6 },
    { key: "b", name: "B", color: "#000", cumulative: [2, 2, 3], total: 3 },
  ];
  const weekStarts = ["2024-12-30", "2025-01-27", "2025-02-24"];

  it("brings a row in at its first post and flashes an overtake", () => {
    stubReducedMotion(false);
    const els = [rowEls(), rowEls()];
    const month = document.createElement("span");
    const turned = vi.fn();
    month.animate = turned;
    const frame = createRace({
      rows,
      els,
      weekStarts,
      year: 2025,
      top: 6,
      solo: false,
      month,
    });
    const [a, b] = [els[0]!, els[1]!];
    expect(a.row.classList.contains("bb-home-in")).toBe(false);
    expect(a.count.textContent).toBe("0");

    // the first week: only B has posted, and leads
    frame(0.2);
    expect(month.textContent).toBe("January");
    expect(turned).not.toHaveBeenCalled();
    expect(a.row.classList.contains("bb-home-in")).toBe(false);
    expect(b.row.classList.contains("bb-home-in")).toBe(true);
    expect(b.pop).toHaveBeenCalledTimes(1);
    expect(b.row.classList.contains("bb-home-lead")).toBe(true);
    expect(b.row.style.getPropertyValue("--bb-home-rank")).toBe("0");
    expect(a.row.style.getPropertyValue("--bb-home-rank")).toBe("1");
    expect(b.row.classList.contains("bb-home-up")).toBe(true);
    expect(b.flash).toHaveBeenCalledTimes(1);

    // late in the last week A has gone past
    frame(0.95);
    expect(month.textContent).toBe("March");
    expect(turned).toHaveBeenCalledTimes(1);
    expect(a.row.classList.contains("bb-home-in")).toBe(true);
    expect(a.row.classList.contains("bb-home-lead")).toBe(true);
    expect(b.row.classList.contains("bb-home-lead")).toBe(false);
    expect(a.row.classList.contains("bb-home-up")).toBe(true);
    expect(b.row.classList.contains("bb-home-up")).toBe(false);
    expect(a.flash).toHaveBeenCalledTimes(1);
    expect(a.row.style.getPropertyValue("--bb-home-rank")).toBe("0");

    frame(1);
    expect(a.count.textContent).toBe("6");
    expect(b.count.textContent).toBe("3");
    expect(a.row.style.getPropertyValue("--bb-home-f")).toBe("1.0000");
  });

  it("starts again from the top over rows an earlier run left finished", () => {
    const els = [rowEls(), rowEls()];
    const options = {
      rows,
      els,
      weekStarts,
      year: 2025,
      top: 6,
      solo: false,
      month: null,
    };
    createRace(options)(1);
    expect(els[0]?.count.textContent).toBe("6");

    createRace(options);
    expect(els[0]?.count.textContent).toBe("0");
    expect(els[0]?.row.classList.contains("bb-home-in")).toBe(false);
    expect(els[0]?.row.classList.contains("bb-home-lead")).toBe(false);
    expect(els[0]?.row.style.getPropertyValue("--bb-home-f")).toBe("0");
  });

  it("has a lone row there from the start", () => {
    const els = [rowEls()];
    createRace({
      rows: rows.slice(0, 1),
      els,
      weekStarts,
      year: 2025,
      top: 6,
      solo: true,
      month: null,
    });
    expect(els[0]?.row.classList.contains("bb-home-in")).toBe(true);
  });
});

describe("burst", () => {
  /** A canvas whose context records what is drawn on it. */
  function canvasWith(ctx: object | null) {
    const canvas = document.createElement("canvas");
    vi.spyOn(canvas, "getContext").mockReturnValue(ctx as never);
    return canvas;
  }
  const fakeContext = () => ({
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    ellipse: vi.fn(),
    fill: vi.fn(),
  });
  const options = {
    x: 100,
    y: 200,
    count: 12,
    velocity: 20,
    colors: ["#ff7a3d", "#f2c14e"],
  };

  it("throws sparks that fade away and then stops by itself", () => {
    stubReducedMotion(false);
    vi.useFakeTimers();
    const ctx = fakeContext();
    burst(canvasWith(ctx), options);

    vi.advanceTimersByTime(100);
    expect(ctx.fill.mock.calls.length).toBeGreaterThanOrEqual(12);
    // squares and dots both
    expect(ctx.moveTo.mock.calls.length + ctx.ellipse.mock.calls.length).toBe(
      ctx.fill.mock.calls.length,
    );
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(3000);
    expect(vi.getTimerCount()).toBe(0);
    expect(ctx.clearRect).toHaveBeenCalled();
  });

  it("stops and wipes the canvas when cancelled", () => {
    stubReducedMotion(false);
    vi.useFakeTimers();
    const ctx = fakeContext();
    const stop = burst(canvasWith(ctx), options);
    vi.advanceTimersByTime(50);
    const drawn = ctx.fill.mock.calls.length;
    stop();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(200);
    expect(ctx.fill.mock.calls.length).toBe(drawn);
    expect(ctx.clearRect).toHaveBeenLastCalledWith(0, 0, 0, 0);
  });

  it("draws nothing with reduced motion or without a canvas to draw on", () => {
    vi.useFakeTimers();
    const ctx = fakeContext();
    burst(canvasWith(ctx), options)();
    expect(ctx.setTransform).not.toHaveBeenCalled();

    stubReducedMotion(false);
    burst(canvasWith(null), options)();
    expect(vi.getTimerCount()).toBe(0);
  });
});
