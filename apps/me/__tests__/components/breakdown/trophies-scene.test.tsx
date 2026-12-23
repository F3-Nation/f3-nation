import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";

import type { Fetti } from "@/components/breakdown/scenes/trophies/confetti";
import type { BreakdownView } from "@/lib/breakdown/view";
import {
  celebrate,
  drawFetti,
  stepFetti,
  throwBurst,
} from "@/components/breakdown/scenes/trophies/confetti";
import { TrophiesScene } from "@/components/breakdown/scenes/trophies/trophies-scene";
import { viewFixture } from "../../lib/breakdown/year-fixture";
import { stubReducedMotion } from "./helpers";

// These tests play whole animations frame by frame on a faked clock, which is
// slow on a busy CI runner: give each test room.
vi.setConfig({ testTimeout: 30_000 });

const show = (data: BreakdownView) =>
  render(<TrophiesScene data={data} advance={vi.fn()} hold={vi.fn()} />);

const pass = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};

const one = (container: HTMLElement, selector: string) => {
  const el = container.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`no ${selector}`);
  return el;
};

const text = (container: HTMLElement, selector: string) =>
  container.querySelector(selector)?.textContent ?? null;

/** The caption as it reads: title, kicker, detail. */
const caption = (container: HTMLElement) => {
  const cap = container.querySelector(".bb-trophies-cap");
  if (!cap) return null;
  return [
    cap.querySelector(".bb-trophies-cap-head")?.firstChild?.nextSibling
      ?.textContent,
    cap.querySelector(".bb-trophies-cap-kicker")?.textContent,
    cap.querySelector(".bb-trophies-cap-detail")?.textContent,
  ];
};

const tiers = (container: HTMLElement) =>
  Array.from(container.querySelectorAll(".bb-trophies-tiers li")).map(
    (li) => li.textContent,
  );

const medal = (name: RegExp) => screen.getByRole("button", { name });

/** One post, on January 2, by a man who never led. */
const rookie = () =>
  viewFixture({
    throughDate: "2025-01-02",
    leadEvery: 0,
    aos: 1,
    crew: 0,
    postsBefore: 0,
  });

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

/** A canvas context that takes the calls the confetti makes. */
function fakeContext() {
  const ctx = {
    globalAlpha: 1,
    fillStyle: "",
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    ellipse: vi.fn(),
    fill: vi.fn(),
  };
  return ctx;
}

const asContext = (ctx: ReturnType<typeof fakeContext>) =>
  ctx as unknown as CanvasRenderingContext2D;

/** The same run of "random" numbers every time. */
function dice(seed = 7) {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  stubReducedMotion();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("TrophiesScene", () => {
  it("counts what he earned and says how the haul went", () => {
    const { container } = show(viewFixture());

    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      "Trophy case",
    );
    expect(text(container, ".bb-trophies-count-n")).toBe("4");
    expect(text(container, ".bb-trophies-count-of")).toBe("of 12");
    expect(
      screen.getByText("4 of 12 trophies earned: 2 gold, 2 silver, 0 bronze."),
    ).toBeDefined();
    expect(tiers(container)).toEqual(["2gold", "2silver", "0bronze"]);
    expect(text(container, ".bb-trophies-line")).toBe(
      "A solid haul. Shelf space to spare.",
    );
    // a case that isn't full gets no confetti
    expect(container.querySelector("canvas")).toBeNull();
    expect(
      one(container, ".bb-trophies-case").classList.contains(
        "bb-trophies-case--full",
      ),
    ).toBe(false);
  });

  it("has a socket for every trophy, and a medal in each one earned", () => {
    const { container } = show(viewFixture());

    const cells = screen.getAllByRole("button");
    expect(cells.map((cell) => cell.getAttribute("aria-label"))).toEqual([
      "Iron Streak, gold, earned: 52 weeks in a row without a miss",
      "Every Month, gold, earned: Posted in all 12 months",
      "Fifty Strong, silver, earned: 91 posts in 2025",
      "Took the Q, silver, earned: Led 11 beatdowns",
      "Centurion, not earned yet: Post 100 times in a year",
      "Four Corners, not earned yet: Post in 4 different regions",
      "Dozen Qs, not earned yet: Lead 12 beatdowns in a year",
      "Full Send, not earned yet: Post 5 times in one week",
      "Knows Everybody, not earned yet: Post with 100 different men",
      "Road Warrior, not earned yet: Post at 5 different AOs",
      "Double Down, not earned yet: Post twice in one day",
      "Strength in Numbers, not earned yet: Post at a beatdown of 40 or more",
    ]);
    expect(container.querySelectorAll(".bb-trophies-socket")).toHaveLength(12);
    expect(container.querySelectorAll(".bb-trophies-medal")).toHaveLength(4);
    expect(
      cells.filter((cell) =>
        cell.classList.contains("bb-trophies-cell--earned"),
      ),
    ).toHaveLength(4);
    expect(cells.map((cell) => cell.dataset.tier).slice(0, 5)).toEqual([
      "gold",
      "gold",
      "silver",
      "silver",
      "gold",
    ]);
    // every medal waits its turn to drop
    expect(
      cells.slice(0, 4).map((cell) => cell.style.getPropertyValue("--d")),
    ).toEqual(["720ms", "910ms", "1100ms", "1290ms"]);
    // the pictures are for looking at: the words are on the button
    expect(
      Array.from(container.querySelectorAll("svg")).every(
        (svg) => svg.getAttribute("aria-hidden") === "true",
      ),
    ).toBe(true);
  });

  it("walks a caption through the earned ones, and round again", () => {
    const { container } = show(viewFixture());
    expect(caption(container)).toBeNull();

    pass(400);
    expect(caption(container)).toEqual([
      "Iron Streak",
      "gold",
      "52 weeks in a row without a miss",
    ]);
    expect(medal(/^Iron Streak/).getAttribute("aria-pressed")).toBe("true");
    expect(
      medal(/^Iron Streak/).classList.contains("bb-trophies-cell--on"),
    ).toBe(true);
    expect(medal(/^Every Month/).getAttribute("aria-pressed")).toBe("false");

    pass(2600);
    expect(caption(container)).toEqual([
      "Every Month",
      "gold",
      "Posted in all 12 months",
    ]);
    expect(medal(/^Iron Streak/).getAttribute("aria-pressed")).toBe("false");

    pass(2600);
    expect(caption(container)?.[0]).toBe("Fifty Strong");
    pass(2600);
    expect(caption(container)).toEqual([
      "Took the Q",
      "silver",
      "Led 11 beatdowns",
    ]);
    // never onto the ones he didn't earn
    pass(2600);
    expect(caption(container)?.[0]).toBe("Iron Streak");
  });

  it("shows the one he taps, and leaves it up while he reads", () => {
    const { container } = show(viewFixture());
    pass(400);

    fireEvent.click(medal(/^Double Down/));
    expect(caption(container)).toEqual([
      "Double Down",
      "Up for grabs",
      "Post twice in one day",
    ]);
    expect(
      one(container, ".bb-trophies-cap").classList.contains(
        "bb-trophies-cap--open",
      ),
    ).toBe(true);
    expect(medal(/^Double Down/).getAttribute("aria-pressed")).toBe("true");

    // two captions' worth of time go by and his is still up
    pass(5200);
    expect(caption(container)?.[0]).toBe("Double Down");
    // then the walk picks up where it had got to
    pass(2600);
    expect(caption(container)?.[0]).toBe("Every Month");
  });

  it("carries the walk on from an earned one he tapped", () => {
    const { container } = show(viewFixture());
    pass(400);

    fireEvent.click(medal(/^Fifty Strong/));
    expect(caption(container)?.[0]).toBe("Fifty Strong");
    pass(7800);
    expect(caption(container)?.[0]).toBe("Took the Q");
  });

  it("points a man with an empty case at the easy ones", () => {
    const { container } = show(rookie());

    expect(text(container, ".bb-trophies-count-n")).toBe("0");
    expect(screen.getByText("0 of 12 trophies earned.")).toBeDefined();
    expect(
      one(container, ".bb-trophies-count-n").classList.contains("bb-fire"),
    ).toBe(false);
    expect(container.querySelector(".bb-trophies-tiers")).toBeNull();
    expect(text(container, ".bb-trophies-line")).toBe(
      "The case is empty. The rest of 2025 is wide open.",
    );
    expect(container.querySelectorAll(".bb-trophies-medal")).toHaveLength(0);
    expect(
      one(container, ".bb-trophies-case").classList.contains(
        "bb-trophies-case--empty",
      ),
    ).toBe(true);
    expect(
      Array.from(container.querySelectorAll(".bb-trophies-cell--start")).map(
        (cell) => cell.textContent,
      ),
    ).toEqual([
      "Fifty Strong",
      "Road Warrior",
      "Double Down",
      "Strength in Numbers",
    ]);

    pass(400);
    expect(caption(container)).toEqual([
      "Double Down",
      "Start here",
      "Post twice in one day",
    ]);
    pass(2600);
    expect(caption(container)).toEqual([
      "Road Warrior",
      "Start here",
      "Post at 5 different AOs",
    ]);
    pass(2600 * 3);
    expect(caption(container)?.[0]).toBe("Double Down");
  });

  it("looks to next year once an empty year is over", () => {
    const { container } = show({ ...rookie(), complete: true });
    expect(text(container, ".bb-trophies-line")).toBe(
      "The case is empty. 2026 is wide open.",
    );
  });

  it("looks to this year, not one gone by, from an empty year long over", () => {
    const { container } = show({
      ...rookie(),
      complete: true,
      currentYear: 2028,
    });
    expect(text(container, ".bb-trophies-line")).toBe(
      "The case is empty. 2028 is wide open.",
    );
  });

  it("gives a first Q its gold, and a man who never led a socket to fill", () => {
    show(viewFixture({ postsBefore: 0 }));
    expect(medal(/^VQ, gold, earned: Led your first beatdown/)).toBeDefined();
    cleanup();

    show(viewFixture({ leadEvery: 0 }));
    expect(medal(/^Took the Q, not earned yet: Lead a beatdown/)).toBeDefined();
    expect(
      medal(/^Dozen Qs, not earned yet: Lead 12 beatdowns in a year/),
    ).toBeDefined();
  });

  it("shows a full case at once to a man who asked for less motion", () => {
    const { container } = show(everything());

    expect(text(container, ".bb-trophies-count-n")).toBe("12");
    expect(tiers(container)).toEqual(["6gold", "4silver", "2bronze"]);
    expect(text(container, ".bb-trophies-line")).toBe(
      "Clean sweep. You need a bigger case.",
    );
    expect(
      one(container, ".bb-trophies-case").classList.contains(
        "bb-trophies-case--full",
      ),
    ).toBe(true);
    // the canvas is there, and nothing is thrown onto it
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext");
    expect(container.querySelector("canvas")).not.toBeNull();
    pass(10_000);
    expect(getContext).not.toHaveBeenCalled();
  });

  it("sizes the medals to the case, and again when the case changes size", () => {
    const height = vi
      .spyOn(Element.prototype, "clientHeight", "get")
      .mockReturnValue(500);
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(330);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(13);
    const watchers: { run: () => void; disconnect: () => void }[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        disconnect = vi.fn();
        observe = vi.fn();
        constructor(run: () => void) {
          watchers.push({ run, disconnect: this.disconnect });
        }
      },
    );

    const { container, unmount } = show(viewFixture());
    const grid = one(container, ".bb-trophies-grid");
    // a third of the width is the tighter fit
    expect(grid.style.getPropertyValue("--m")).toBe("81px");

    height.mockReturnValue(300);
    watchers[0]?.run();
    expect(grid.style.getPropertyValue("--m")).toBe("43px");

    // never so small they can't be read
    height.mockReturnValue(120);
    watchers[0]?.run();
    expect(grid.style.getPropertyValue("--m")).toBe("30px");

    unmount();
    expect(watchers[0]?.disconnect).toHaveBeenCalled();
  });

  it("leaves nothing running when it goes", () => {
    const { unmount } = show(viewFixture());
    pass(400);
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("TrophiesScene in motion", () => {
  const animate = vi.fn();

  beforeEach(() => {
    stubReducedMotion(false);
    animate.mockClear();
    Object.defineProperty(Element.prototype, "animate", {
      configurable: true,
      value: animate,
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(Element.prototype, "animate");
  });

  it("counts each medal as it lands", () => {
    const { container } = show(viewFixture());
    const count = () => text(container, ".bb-trophies-count-n");

    expect(count()).toBe("0");
    expect(tiers(container)).toEqual(["0gold", "0silver", "0bronze"]);

    // the first drops at 720ms and hits its socket 360ms on
    pass(1079);
    expect(count()).toBe("0");
    pass(1);
    expect(count()).toBe("1");
    expect(tiers(container)).toEqual(["1gold", "0silver", "0bronze"]);
    // the count jumps with it
    expect(animate).toHaveBeenCalledTimes(1);

    pass(190);
    expect(count()).toBe("2");
    expect(tiers(container)).toEqual(["2gold", "0silver", "0bronze"]);
    pass(190);
    expect(tiers(container)).toEqual(["2gold", "1silver", "0bronze"]);
    pass(190);
    expect(count()).toBe("4");
    expect(tiers(container)).toEqual(["2gold", "2silver", "0bronze"]);

    // the captions wait for the last one to settle
    expect(caption(container)).toBeNull();
    pass(2200 - 1650 - 1);
    expect(caption(container)).toBeNull();
    pass(1);
    expect(caption(container)?.[0]).toBe("Iron Streak");
  });

  it("sweeps light over the medal being read out, and now and then another", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    show(viewFixture());

    pass(2200);
    const glints = () =>
      animate.mock.contexts.filter(
        (el) =>
          el instanceof Element && el.classList.contains("bb-trophies-glint"),
      );
    expect(glints()).toHaveLength(1);
    expect(animate).toHaveBeenLastCalledWith(expect.anything(), {
      duration: 850,
      easing: "ease-in-out",
    });

    // a medal he taps catches the light too
    fireEvent.click(medal(/^Fifty Strong/));
    expect(glints()).toHaveLength(2);
    // an empty socket has nothing to shine
    fireEvent.click(medal(/^Centurion/));
    expect(glints()).toHaveLength(2);

    // a caption and a half later, and every other caption after that
    animate.mockClear();
    pass(2600 * 1.5 + 2600 * 2);
    expect(animate).toHaveBeenCalledWith(expect.anything(), {
      duration: 1300,
      easing: "ease-in-out",
    });
  });

  it("throws confetti over a full case, and sweeps it up when it goes", () => {
    const ctx = fakeContext();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      asContext(ctx),
    );
    const { container, unmount } = show(everything());

    expect(text(container, ".bb-trophies-count-n")).toBe("0");
    // twelve medals, the last settled by 3122ms; the paper flies just before
    pass(2900);
    expect(ctx.fill).not.toHaveBeenCalled();
    expect(text(container, ".bb-trophies-count-n")).toBe("12");
    expect(tiers(container)).toEqual(["6gold", "4silver", "2bronze"]);

    pass(100);
    expect(ctx.fill).toHaveBeenCalled();
    // a handful from each bottom corner, drawn again every frame
    ctx.fill.mockClear();
    pass(16);
    expect(ctx.fill).toHaveBeenCalledTimes(140);
    // and then one up the middle
    pass(700);
    ctx.fill.mockClear();
    pass(16);
    expect(ctx.fill).toHaveBeenCalledTimes(200);

    ctx.clearRect.mockClear();
    unmount();
    expect(ctx.clearRect).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("plays the same from the top when its effects run twice", () => {
    const { container, unmount } = render(
      <StrictMode>
        <TrophiesScene data={viewFixture()} advance={vi.fn()} hold={vi.fn()} />
      </StrictMode>,
    );

    pass(1080);
    expect(text(container, ".bb-trophies-count-n")).toBe("1");
    // one landing counted, not two
    expect(animate).toHaveBeenCalledTimes(1);
    pass(2200 - 1080);
    expect(text(container, ".bb-trophies-count-n")).toBe("4");
    expect(caption(container)?.[0]).toBe("Iron Streak");
    pass(2600);
    expect(caption(container)?.[0]).toBe("Every Month");

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves nothing running when it goes mid-drop", () => {
    const { unmount } = show(viewFixture());
    pass(900);
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("confetti", () => {
  const still = (over: Partial<Fetti> = {}): Fetti => ({
    x: 100,
    y: 200,
    wobble: 0,
    wobbleSpeed: 0.1,
    velocity: 10,
    heading: 0,
    tilt: 0,
    color: "#f2c14e",
    round: false,
    tick: 0,
    ...over,
  });

  /** A canvas laid out at a size, which a test can change. */
  const sized = (width: number, height: number) => {
    const stage = { canvas: document.createElement("canvas"), width, height };
    Object.defineProperty(stage.canvas, "clientWidth", {
      get: () => stage.width,
    });
    Object.defineProperty(stage.canvas, "clientHeight", {
      get: () => stage.height,
    });
    return stage;
  };

  it("throws a handful up and out from one spot", () => {
    const pieces = throwBurst({ x: 40, y: 700, angle: 90, count: 60 }, dice());

    expect(pieces).toHaveLength(60);
    for (const piece of pieces) {
      expect(piece.x).toBe(40);
      expect(piece.y).toBe(700);
      expect(piece.tick).toBe(0);
      expect(piece.velocity).toBeGreaterThanOrEqual(23);
      expect(piece.velocity).toBeLessThanOrEqual(69);
      // straight up, give or take half the fan
      expect(Math.abs(piece.heading + Math.PI / 2)).toBeLessThanOrEqual(
        (29 * Math.PI) / 180 + 1e-9,
      );
      expect(piece.wobbleSpeed).toBeLessThanOrEqual(0.11);
    }
    // the metals and the fire, in turn
    expect(pieces.slice(0, 6).map((piece) => piece.color)).toEqual([
      "#f2c14e",
      "#fff2bf",
      "#c9d1d9",
      "#c98850",
      "#ff7a3d",
      "#f2c14e",
    ]);
    expect(new Set(pieces.map((piece) => piece.round)).size).toBe(2);
  });

  it("slows a piece, drops it and ends it", () => {
    const piece = still();

    expect(stepFetti(piece)).toBe(true);
    expect(piece.x).toBe(110);
    expect(piece.y).toBeCloseTo(203.15);
    expect(piece.velocity).toBe(9);
    expect(piece.wobble).toBeCloseTo(0.1);
    expect(piece.tilt).toBeCloseTo(0.1);
    expect(piece.tick).toBe(1);

    let alive = true;
    let ticks = 1;
    while (alive) {
      alive = stepFetti(piece);
      ticks++;
    }
    expect(ticks).toBe(220);
    // thrown sideways, it ends up well below where it began
    expect(piece.y).toBeGreaterThan(800);
  });

  it("draws a square piece as a sliver and a round one as an ellipse", () => {
    const ctx = fakeContext();

    drawFetti(asContext(ctx), still({ tick: 55 }), () => 0.5);
    expect(ctx.fillStyle).toBe("#f2c14e");
    expect(ctx.globalAlpha).toBeCloseTo(0.75);
    expect(ctx.moveTo).toHaveBeenCalledWith(100, 200);
    expect(ctx.lineTo).toHaveBeenCalledTimes(3);
    expect(ctx.ellipse).not.toHaveBeenCalled();
    expect(ctx.fill).toHaveBeenCalledTimes(1);

    drawFetti(asContext(ctx), still({ round: true, tick: 400 }), () => 0.5);
    expect(ctx.globalAlpha).toBe(0);
    expect(ctx.ellipse).toHaveBeenCalledTimes(1);
    expect(ctx.ellipse.mock.calls[0]?.slice(0, 4)).toEqual([
      100,
      200,
      expect.closeTo(5.4),
      0,
    ]);
    expect(ctx.fill).toHaveBeenCalledTimes(2);
  });

  it("does nothing on a browser with no canvas to draw on", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const stop = celebrate(document.createElement("canvas"));

    expect(vi.getTimerCount()).toBe(0);
    expect(() => stop()).not.toThrow();
  });

  it("throws three handfuls and stops itself when the last piece fades", () => {
    const ctx = fakeContext();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      asContext(ctx),
    );
    const canvas = sized(390, 788).canvas;

    const stop = celebrate(canvas, dice());
    // one frame: a handful from each bottom corner
    vi.advanceTimersByTime(16);
    expect(ctx.fill).toHaveBeenCalledTimes(140);
    expect(ctx.clearRect).toHaveBeenLastCalledWith(0, 0, 390, 788);

    // the third, up the middle
    vi.advanceTimersByTime(650);
    ctx.fill.mockClear();
    vi.advanceTimersByTime(16);
    expect(ctx.fill).toHaveBeenCalledTimes(200);

    // all of it has faded a few seconds on, and the loop has ended
    vi.advanceTimersByTime(6000);
    ctx.fill.mockClear();
    vi.advanceTimersByTime(1000);
    expect(ctx.fill).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);

    expect(() => stop()).not.toThrow();
  });

  it("draws to the stage's new size when it changes", () => {
    const ctx = fakeContext();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      asContext(ctx),
    );
    const stage = sized(390, 788);

    const stop = celebrate(stage.canvas, dice());
    vi.advanceTimersByTime(16);
    stage.width = 600;
    vi.advanceTimersByTime(16);
    expect(ctx.clearRect).toHaveBeenLastCalledWith(0, 0, 600, 788);

    stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});
