import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";

import type { Slot } from "@/components/breakdown/scenes/count/ember-pile";
import type { BreakdownView } from "@/lib/breakdown/view";
import { factsOf, ledeOf } from "@/components/breakdown/scenes/count/copy";
import { CountScene } from "@/components/breakdown/scenes/count/count-scene";
import {
  EmberPile,
  landingTimes,
  stack,
} from "@/components/breakdown/scenes/count/ember-pile";
import {
  fitLegend,
  legendOf,
} from "@/components/breakdown/scenes/count/legend";
import { viewFixture } from "../../lib/breakdown/year-fixture";
import { stubReducedMotion } from "./helpers";

// These tests play whole animations frame by frame on a faked clock, which is
// slow on a busy CI runner: give each test room.
vi.setConfig({ testTimeout: 30_000 });

const show = (data: BreakdownView) =>
  render(<CountScene data={data} advance={vi.fn()} hold={vi.fn()} />);

/** The big number, which a screen reader gets from the heading instead. */
const bigNumber = (container: HTMLElement) => {
  const el = container.querySelector(".bb-count-num");
  if (!el) throw new Error("no number");
  return el;
};

const lede = (container: HTMLElement) =>
  container.querySelector(".bb-count-lede")?.textContent;

const facts = (container: HTMLElement) =>
  Array.from(container.querySelectorAll(".bb-stat")).map((stat) =>
    Array.from(stat.children)
      .map((part) => part.textContent)
      .join(" "),
  );

const legend = () =>
  within(screen.getByRole("list"))
    .getAllByRole("listitem")
    .map((item) => item.textContent);

/** A man with one post, on January 2: new to it, or five years in. */
const onePost = (postsBefore: number) =>
  viewFixture({ throughDate: "2025-01-02", postsBefore });

/** Three posts in his first ten days. */
const threePosts = (postsBefore: number) =>
  viewFixture({ throughDate: "2025-01-10", postsBefore });

/** A canvas context that takes any drawing call and counts the images. */
function fakeContext() {
  const drawImage = vi.fn();
  const known: Record<string, unknown> = {
    drawImage,
    createRadialGradient: () => ({ addColorStop: vi.fn() }),
    createLinearGradient: () => ({ addColorStop: vi.fn() }),
    getImageData: () => ({ data: [127, 208, 255, 255] }),
  };
  const ctx = new Proxy(known, {
    get: (target, prop: string) => target[prop] ?? (() => undefined),
    set: (target, prop: string, value: unknown) => {
      target[prop] = value;
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, drawImage };
}

/** Give every canvas a context, and every element a size on a phone's stage. */
function stubCanvas() {
  const fake = fakeContext();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => fake.ctx,
  );
  for (const [prop, value] of [
    ["offsetWidth", 342],
    ["offsetHeight", 300],
    ["clientWidth", 342],
    ["clientHeight", 300],
  ] as const) {
    vi.spyOn(HTMLElement.prototype, prop, "get").mockReturnValue(value);
  }
  return fake;
}

function pileOf(n: number) {
  const onCount = vi.fn<(landed: number) => void>();
  const onLanded = vi.fn<() => void>();
  const pile = new EmberPile({
    canvas: document.createElement("canvas"),
    pit: document.createElement("div"),
    colors: Array.from({ length: n }, (_, i) =>
      i % 3 ? "#ff7a3d" : "#7fd0ff",
    ),
    onCount,
    onLanded,
  });
  return { pile, onCount, onLanded };
}

/** Run a pile from the start to `until` ms, a frame every 16. */
function play(pile: EmberPile, until: number) {
  for (let time = 0; time <= until; time += 16) pile.frame(16, time);
}

beforeEach(() => stubReducedMotion());

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("CountScene", () => {
  it("says how often he posted, and what that comes to", () => {
    const data = viewFixture();
    const { container } = show(data);

    expect(screen.getByText("You posted")).toBeDefined();
    expect(
      screen.getByRole("heading", { level: 2, name: "91 times in 2025" }),
    ).toBeDefined();
    expect(bigNumber(container).textContent).toBe("91");
    expect(container.querySelector(".bb-count-times")?.textContent).toBe(
      "times in 2025",
    );
    expect(lede(container)).toBe("That's 91 mornings you beat the fartsack.");
    expect(container.querySelector(".bb-count-lede strong")?.textContent).toBe(
      "91 mornings",
    );
    expect(facts(container)).toEqual([
      "73 hours in the gloom",
      "291 posts all time",
    ]);
  });

  it("shows the finished count at once for a man who asked for less motion", () => {
    const { container } = show(viewFixture());
    const classes = bigNumber(container).classList;
    expect(classes.contains("bb-count-num--on")).toBe(true);
    expect(classes.contains("bb-count-num--landed")).toBe(true);
  });

  it("names his top three AOs under the pile, and counts the rest", () => {
    show(viewFixture());
    expect(legend()).toEqual([
      "The Depot46",
      "Ironworks15",
      "Summit15",
      "+1 more",
    ]);
    expect(screen.getByRole("list").getAttribute("aria-label")).toBe(
      "One ember for every post, coloured by AO: The Depot 46, Ironworks 15, Summit 15",
    );
  });

  it("counts the rest from his real number of AOs, past where the list stops", () => {
    const data = viewFixture();
    // the list of AOs is capped; the total is not
    data.totals.aos = 60;
    show(data);

    expect(legend().at(-1)).toBe("+57 more");
  });

  it("keeps the canvas and the pit away from a screen reader", () => {
    const { container } = show(viewFixture());
    expect(container.querySelector("canvas")?.getAttribute("aria-hidden")).toBe(
      "true",
    );
    expect(
      container.querySelector(".bb-count-pit")?.getAttribute("aria-hidden"),
    ).toBe("true");
  });

  it("speaks of a year still going as one still going", () => {
    show(viewFixture({ throughDate: "2025-06-30" }));
    expect(screen.getByText("You've posted")).toBeDefined();
    expect(
      screen.getByRole("heading", { level: 2, name: "45 times in 2025" }),
    ).toBeDefined();
  });

  it("welcomes a man whose one post was his first", () => {
    const { container } = show(onePost(0));

    expect(
      screen.getByRole("heading", { level: 2, name: "1 time in 2025" }),
    ).toBeDefined();
    expect(container.querySelector(".bb-count-times")?.textContent).toBe(
      "time in 2025",
    );
    expect(lede(container)).toBe(
      "Welcome to the gloom. Every streak starts with one.",
    );
    // one hour, and the men he spent it with
    expect(facts(container)).toEqual([
      "1 hour in the gloom",
      "46 PAX beside you",
    ]);
    // the one ember is named for where and when, and there are no more
    expect(legend()).toEqual(["The Depot, January 2"]);
    expect(screen.getByRole("list").getAttribute("aria-label")).toBe(
      "One ember for every post, coloured by AO: The Depot, January 2",
    );
  });

  it("lets the hour stand alone when there is nothing true to set beside it", () => {
    const alone = viewFixture({ ...onePostOptions, crew: 0 });
    const { container, unmount } = show(alone);
    expect(facts(container)).toEqual(["1 hour in the gloom"]);
    unmount();

    // and a short one that rounds to no hours says nothing at all
    const short = { ...alone, totals: { ...alone.totals, hours: 0 } };
    const again = show(short);
    expect(again.container.querySelector(".bb-count-facts")).toBeNull();
    expect(facts(again.container)).toEqual([]);
  });

  it("names one AO alone when he only went to one", () => {
    show(viewFixture({ aos: 1 }));
    expect(legend()).toEqual(["The Depot91"]);
  });

  it("draws the finished pile, an ember a post, when there is a canvas", () => {
    const { drawImage } = stubCanvas();
    const data = viewFixture();
    show(data);
    // each ember is drawn into the settled layer at least once
    expect(drawImage.mock.calls.length).toBeGreaterThan(data.posts.length);
  });

  it("counts up as the embers land, with or without a canvas", () => {
    stubReducedMotion(false);
    vi.useFakeTimers();
    const { container } = show(viewFixture());
    const num = bigNumber(container);

    // nothing has landed: the number holds its place, unseen
    act(() => void vi.advanceTimersByTime(400));
    expect(num.classList.contains("bb-count-num--on")).toBe(false);

    act(() => void vi.advanceTimersByTime(1600));
    const midway = Number(num.textContent);
    expect(num.classList.contains("bb-count-num--on")).toBe(true);
    expect(num.classList.contains("bb-count-num--landed")).toBe(false);
    expect(midway).toBeGreaterThan(0);
    expect(midway).toBeLessThan(91);

    act(() => void vi.advanceTimersByTime(4000));
    expect(num.textContent).toBe("91");
    expect(num.classList.contains("bb-count-num--landed")).toBe(true);
    // and his hours have run up behind it
    expect(facts(container)).toEqual([
      "73 hours in the gloom",
      "291 posts all time",
    ]);
  });

  it("lands a man's only ember with its own flourish", () => {
    stubReducedMotion(false);
    vi.useFakeTimers();
    const { container } = show(onePost(0));
    const num = bigNumber(container);

    act(() => void vi.advanceTimersByTime(1000));
    expect(num.classList.contains("bb-count-num--on")).toBe(false);
    act(() => void vi.advanceTimersByTime(1000));
    expect(num.textContent).toBe("1");
    expect(num.classList.contains("bb-count-num--only")).toBe(true);
    expect(num.classList.contains("bb-count-num--landed")).toBe(false);
  });

  it("holds the words back until the last ember has landed", () => {
    const { container } = show(viewFixture());
    const last = landingTimes(91).at(-1) ?? 0;
    expect(
      container
        .querySelector<HTMLElement>(".bb-count-scene")
        ?.style.getPropertyValue("--bb-count-reveal"),
    ).toBe(`${last + 260}ms`);
  });

  it("leaves nothing running when the story moves on", () => {
    stubReducedMotion(false);
    vi.useFakeTimers();
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe = vi.fn();
        disconnect = disconnect;
      },
    );
    const { unmount } = show(viewFixture());
    act(() => void vi.advanceTimersByTime(600));
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});

const onePostOptions = { throughDate: "2025-01-02", postsBefore: 0 };

describe("ledeOf", () => {
  const text = (data: BreakdownView) => {
    const { lead, loud, tail } = ledeOf(data);
    return `${lead}[${loud}]${tail}`;
  };

  it("tells a returning man with one post that it is a start", () => {
    expect(text(onePost(200))).toBe(
      "One morning you beat the fartsack. [Every streak starts with one.]",
    );
  });

  it("spells out a handful, for a new man and an old hand", () => {
    expect(text(threePosts(0))).toBe(
      "Welcome to the gloom. Every streak starts with one, and [you've got three].",
    );
    expect(text(threePosts(200))).toBe(
      "[Three mornings] you beat the fartsack. Every streak starts with one.",
    );
    const sameDay = threePosts(200);
    expect(
      text({ ...sameDay, totals: { ...sameDay.totals, activeDays: 1 } }),
    ).toBe(
      "[One morning] you beat the fartsack. Every streak starts with one.",
    );
  });

  it("gives a first full year its due", () => {
    expect(text(viewFixture({ postsBefore: 0 }))).toBe(
      "That's [91 mornings] you beat the fartsack in your first year. Not bad for an FNG.",
    );
  });

  it("counts the days he went back for seconds", () => {
    const data = viewFixture();
    expect(
      text({
        ...data,
        totals: { ...data.totals, activeDays: 90, doubleDays: 2 },
      }),
    ).toBe(
      "That's [90 mornings] you beat the fartsack, and two you went back for seconds.",
    );
    expect(
      text({
        ...data,
        totals: { ...data.totals, activeDays: 80, doubleDays: 12 },
      }),
    ).toContain("and 12 you went back for seconds.");
  });
});

describe("factsOf", () => {
  const said = (data: BreakdownView) =>
    factsOf(data).map((fact) => `${fact.text} ${fact.label}`);
  const withHours = (data: BreakdownView, hours: number): BreakdownView => ({
    ...data,
    totals: { ...data.totals, hours },
  });

  it("puts his hours first, as a number to count up", () => {
    const [hours] = factsOf(viewFixture());
    expect(hours).toEqual({
      value: 73,
      text: "73",
      label: "hours in the gloom",
    });
    // thousands are grouped, and one is one
    expect(said(withHours(viewFixture(), 1040))[0]).toBe(
      "1,040 hours in the gloom",
    );
    expect(said(withHours(viewFixture(), 1))[0]).toBe("1 hour in the gloom");
  });

  it("sets a veteran's year beside all his time", () => {
    expect(said(viewFixture())).toEqual([
      "73 hours in the gloom",
      "291 posts all time",
    ]);
    expect(said(onePost(200))).toEqual([
      "1 hour in the gloom",
      "201 posts all time",
    ]);
  });

  it("tells a first-year man how it began", () => {
    expect(said(viewFixture({ postsBefore: 0 }))).toEqual([
      "73 hours in the gloom",
      "Jan 2 your first post",
    ]);
    expect(said(threePosts(0))).toEqual([
      "2 hours in the gloom",
      "Jan 2 your first post",
    ]);
  });

  it("names the men beside him when his history adds nothing", () => {
    // one post, his first: its date is under the pile already
    expect(said(onePost(0))).toEqual([
      "1 hour in the gloom",
      "46 PAX beside you",
    ]);
    const data = viewFixture();
    expect(said({ ...data, allTimePosts: data.totals.posts })).toEqual([
      "73 hours in the gloom",
      "46 PAX beside you",
    ]);
  });

  it("leaves out what it cannot say truly", () => {
    const alone = viewFixture({ ...onePostOptions, crew: 0 });
    expect(said(alone)).toEqual(["1 hour in the gloom"]);
    expect(said(withHours(alone, 0))).toEqual([]);
    // no hours on record: his all-time count takes the lead, and counts up
    expect(factsOf(withHours(viewFixture(), 0))).toEqual([
      { value: 291, text: "291", label: "posts all time" },
    ]);
  });
});

describe("legendOf", () => {
  it("names at most three AOs, most posts first, each in its colour", () => {
    const data = viewFixture();
    expect(legendOf(data)).toEqual(
      data.aos.slice(0, 3).map((ao) => ({
        key: ao.key,
        name: ao.name,
        color: ao.color,
        posts: ao.posts,
      })),
    );
  });

  it("names a lone post for where and when it was", () => {
    const data = onePost(0);
    expect(legendOf(data)).toEqual([
      {
        key: data.posts[0]?.aoKey,
        name: "The Depot, January 2",
        color: data.posts[0]?.color,
        posts: null,
      },
    ]);
  });
});

describe("fitLegend", () => {
  /** A legend whose names are 100px wide each, on a line this wide. */
  function legendList(names: number, room: number, withMore = true) {
    const list = document.createElement("ul");
    for (let i = 0; i < names; i++) {
      const item = document.createElement("li");
      item.setAttribute("data-ao", "");
      list.append(item);
    }
    if (withMore) {
      const more = document.createElement("li");
      more.className = "bb-count-legend-more";
      list.append(more);
    }
    Object.defineProperty(list, "clientWidth", {
      configurable: true,
      get: () => room,
    });
    Object.defineProperty(list, "scrollWidth", {
      get: () =>
        Array.from(list.children).filter(
          (item) => !(item as HTMLElement).hidden,
        ).length * 100,
    });
    return list;
  }
  const shown = (list: HTMLElement) =>
    Array.from(list.querySelectorAll<HTMLElement>("[data-ao]")).filter(
      (item) => !item.hidden,
    ).length;
  const more = (list: HTMLElement) =>
    list.querySelector<HTMLElement>(".bb-count-legend-more");

  it("keeps every name when they fit", () => {
    const list = legendList(3, 400);
    expect(fitLegend(list, 3)).toBe(3);
    expect(shown(list)).toBe(3);
    expect(more(list)?.hidden).toBe(true);
    expect(list.classList.contains("bb-count-legend--alone")).toBe(false);
  });

  it("says how many more AOs there are than it names", () => {
    const list = legendList(3, 400);
    expect(fitLegend(list, 13)).toBe(3);
    expect(more(list)?.hidden).toBe(false);
    expect(more(list)?.textContent).toBe("+10 more");
  });

  it("drops names off the end until the line fits", () => {
    const list = legendList(3, 300);
    expect(fitLegend(list, 5)).toBe(2);
    expect(shown(list)).toBe(2);
    expect(more(list)?.textContent).toBe("+3 more");

    const tight = legendList(3, 150);
    expect(fitLegend(tight, 3)).toBe(1);
    expect(shown(tight)).toBe(1);
    expect(more(tight)?.textContent).toBe("+2 more");
    // one name and the count of the rest still run over: it is cut short
    expect(tight.classList.contains("bb-count-legend--alone")).toBe(true);
  });

  it("leaves the last name whole when it fits beside the count of the rest", () => {
    const list = legendList(3, 250);
    expect(fitLegend(list, 3)).toBe(1);
    expect(more(list)?.textContent).toBe("+2 more");
    expect(list.classList.contains("bb-count-legend--alone")).toBe(false);
  });

  it("brings names back when there is room again", () => {
    let room = 150;
    const list = legendList(3, 0);
    Object.defineProperty(list, "clientWidth", { get: () => room });
    expect(fitLegend(list, 3)).toBe(1);
    expect(list.classList.contains("bb-count-legend--alone")).toBe(true);
    room = 400;
    expect(fitLegend(list, 3)).toBe(3);
    expect(more(list)?.hidden).toBe(true);
    expect(list.classList.contains("bb-count-legend--alone")).toBe(false);
  });

  it("lets a name that stands alone be cut short", () => {
    const list = legendList(1, 50, false);
    expect(fitLegend(list, 0)).toBe(1);
    expect(shown(list)).toBe(1);
    expect(list.classList.contains("bb-count-legend--alone")).toBe(true);
  });
});

describe("landingTimes", () => {
  it("has nothing to time without a post", () => {
    expect(landingTimes(0)).toEqual([]);
  });

  it("gives one ember a long fall, and a few a beat each", () => {
    expect(landingTimes(1)).toEqual([1500]);
    expect(landingTimes(2)).toEqual([950, 1510]);
    expect(landingTimes(3)).toEqual([950, 1510, 2070]);
  });

  it.each([4, 12, 96, 364, 1000])(
    "lands %i in order and in about the same time",
    (n) => {
      const times = landingTimes(n);
      expect(times).toHaveLength(n);
      expect(times[0]).toBe(780);
      expect(times.at(-1)).toBe(Math.min(3600, 2100 + n * 45));
      for (let i = 1; i < n; i++) {
        expect(times[i]).toBeGreaterThan(times[i - 1] ?? Infinity);
      }
    },
  );

  it("lets the last ember land on its own", () => {
    const times = landingTimes(96);
    const gap = (i: number) => (times[i] ?? 0) - (times[i - 1] ?? 0);
    expect(gap(95)).toBeGreaterThan(gap(48) * 5);
    // and the first few plink in one at a time
    expect(gap(1)).toBeGreaterThan(gap(48) * 3);
  });
});

describe("stack", () => {
  const id = (slot: Slot) => `${slot.hx},${slot.row}`;
  const rows = (slots: Slot[]) => {
    const counts: number[] = [];
    for (const slot of slots) counts[slot.row] = (counts[slot.row] ?? 0) + 1;
    return counts;
  };

  it("has no pile without a post", () => {
    expect(stack(0, 2)).toEqual([]);
  });

  it("racks the smallest piles by hand", () => {
    expect(stack(1, 2)).toEqual([{ hx: 0, row: 0 }]);
    expect(rows(stack(2, 2))).toEqual([2]);
    expect(rows(stack(3, 2))).toEqual([2, 1]);
    expect(rows(stack(6, 2))).toEqual([3, 2, 1]);
    expect(rows(stack(10, 2))).toEqual([4, 3, 2, 1]);
  });

  it.each([4, 5, 7, 12, 45, 96, 97, 364, 1000])(
    "gives each of %i embers a place of its own, resting on two below",
    (n) => {
      const slots = stack(n, 2);
      expect(slots).toHaveLength(n);
      expect(new Set(slots.map(id)).size).toBe(n);

      const placed = new Set<string>();
      for (const slot of slots) {
        if (slot.row > 0) {
          // never one dot before the two it rests on
          expect(placed.has(id({ hx: slot.hx - 1, row: slot.row - 1 }))).toBe(
            true,
          );
          expect(placed.has(id({ hx: slot.hx + 1, row: slot.row - 1 }))).toBe(
            true,
          );
        }
        placed.add(id(slot));
      }

      // each row is narrower than the one under it
      const counts = rows(slots);
      for (let row = 1; row < counts.length; row++) {
        expect(counts[row]).toBeLessThan(counts[row - 1] ?? 0);
      }
    },
  );

  it("heaps up from the middle of the ground out", () => {
    const slots = stack(96, 2);
    const ground = slots.filter((slot) => slot.row === 0);
    expect(slots[0]).toEqual(ground[0]);
    expect(Math.abs(ground[0]?.hx ?? 99)).toBeLessThanOrEqual(1);
    // the ends of the bottom row go down after the heap has begun to rise
    const firstUp = slots.findIndex((slot) => slot.row > 0);
    expect(firstUp).toBeLessThan(ground.length);
    // and it is never left lopsided for long
    const lean = slots
      .slice(0, 48)
      .reduce((sum, slot) => sum + Math.sign(slot.hx), 0);
    expect(Math.abs(lean)).toBeLessThanOrEqual(2);
  });

  it("makes a wider pile for a wider pit", () => {
    const base = (aspect: number) => rows(stack(364, aspect))[0] ?? 0;
    expect(base(2.4)).toBeGreaterThan(base(1.75));
  });
});

describe("EmberPile", () => {
  it("knows how many embers it holds and when the last one lands", () => {
    const { pile } = pileOf(96);
    expect(pile.count).toBe(96);
    expect(pile.end).toBe(landingTimes(96).at(-1));
    expect(pileOf(0).pile.end).toBe(0);
  });

  it("has nothing to lay out until the canvas has a size", () => {
    const { pile } = pileOf(12);
    expect(pile.layout()).toBe(false);
  });

  it("gives up on a browser with no 2D context, and tries again later", () => {
    for (const prop of ["offsetWidth", "offsetHeight"] as const) {
      vi.spyOn(HTMLElement.prototype, prop, "get").mockReturnValue(300);
    }
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(null);
    const { pile } = pileOf(12);
    expect(pile.layout()).toBe(false);
    pile.still();

    getContext.mockImplementation(() => fakeContext().ctx);
    expect(pile.layout()).toBe(true);
  });

  it("lays out once per size", () => {
    stubCanvas();
    const { pile } = pileOf(12);
    expect(pile.layout()).toBe(true);
    expect(pile.layout()).toBe(false);

    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(500);
    expect(pile.layout()).toBe(true);
  });

  it("keeps count as embers land, and says once when the last has", () => {
    const { drawImage } = stubCanvas();
    const { pile, onCount, onLanded } = pileOf(40);
    pile.layout();

    play(pile, 700);
    expect(onCount).not.toHaveBeenCalled();
    // but they are already falling
    expect(drawImage).toHaveBeenCalled();

    play(pile, pile.end - 100);
    const counts = onCount.mock.calls.map(([landed]) => landed);
    expect(counts.length).toBeGreaterThan(10);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    expect(counts.at(-1)).toBe(39);
    expect(onLanded).not.toHaveBeenCalled();

    play(pile, pile.end + 3000);
    expect(onCount).toHaveBeenLastCalledWith(40);
    expect(onLanded).toHaveBeenCalledTimes(1);
  });

  it("draws every other frame once the pile is only breathing", () => {
    const { drawImage } = stubCanvas();
    const { pile } = pileOf(5);
    pile.layout();
    play(pile, pile.end + 1800);

    const drawn = () => {
      drawImage.mockClear();
      pile.frame(16, pile.end + 2000);
      return drawImage.mock.calls.length > 0;
    };
    const frames = [drawn(), drawn(), drawn(), drawn()];
    expect(frames.filter(Boolean)).toHaveLength(2);
    expect(frames[0]).not.toBe(frames[1]);
  });

  it.each([1, 3, 400])("plays a pile of %i through to the end", (n) => {
    stubCanvas();
    const { pile, onCount, onLanded } = pileOf(n);
    pile.layout();
    play(pile, pile.end + 2500);
    expect(onCount).toHaveBeenLastCalledWith(n);
    expect(onLanded).toHaveBeenCalledTimes(1);
  });

  it("keeps time with nothing to draw on", () => {
    const { pile, onCount, onLanded } = pileOf(12);
    play(pile, pile.end);
    expect(onCount).toHaveBeenLastCalledWith(12);
    expect(onLanded).toHaveBeenCalledTimes(1);
  });

  it("draws the finished pile standing still", () => {
    const { drawImage } = stubCanvas();
    const { pile, onCount } = pileOf(30);
    pile.layout();
    pile.still();
    // each ember into the settled layer, the layer, and the glow on each
    expect(drawImage.mock.calls.length).toBeGreaterThanOrEqual(61);
    expect(onCount).not.toHaveBeenCalled();
  });

  it("falls back to its own orange for a colour it cannot read", () => {
    const fake = fakeContext();
    for (const prop of ["offsetWidth", "offsetHeight"] as const) {
      vi.spyOn(HTMLElement.prototype, prop, "get").mockReturnValue(300);
    }
    // the first canvas asked is the stage; the probe after it gets nothing
    let asked = 0;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => (asked++ === 1 ? null : fake.ctx),
    );
    const { pile } = pileOf(3);
    expect(pile.layout()).toBe(true);
    pile.still();
    expect(fake.drawImage).toHaveBeenCalled();
  });
});
