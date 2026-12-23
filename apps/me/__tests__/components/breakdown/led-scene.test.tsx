import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Scrap } from "@/components/breakdown/scenes/led/burst";
import type { BreakdownView } from "@/lib/breakdown/view";
import {
  drawScraps,
  goldBurst,
  stepScraps,
  throwScraps,
} from "@/components/breakdown/scenes/led/burst";
import { LedScene } from "@/components/breakdown/scenes/led/led-scene";
import {
  drawRanks,
  formUp,
  HOP,
  MIN_CELL,
  seeded,
  SETTLE_PAUSE,
  startRanks,
  STREAM_START,
  waveSpeed,
} from "@/components/breakdown/scenes/led/ranks";
import {
  buildStubs,
  ledTelling,
  MAX_COLORS,
  MAX_STUBS,
  menLed,
  openTelling,
  scaleNote,
  titleOf,
} from "@/components/breakdown/scenes/led/telling";
import { buildBreakdownView } from "@/lib/breakdown/view";
import { viewFixture, yearFixture } from "../../lib/breakdown/year-fixture";
import { stubReducedMotion } from "./helpers";

// These tests play whole animations frame by frame on a faked clock, which is
// slow on a busy CI runner: give each test room.
vi.setConfig({ testTimeout: 30_000 });

const noop = () => undefined;

function renderScene(data: BreakdownView) {
  return render(<LedScene data={data} advance={noop} hold={noop} />);
}

const heading = () => screen.getByRole("heading", { level: 2 }).textContent;
const sceneText = () => document.querySelector(".bb-led")?.textContent ?? "";
const tally = () => document.querySelector(".bb-led-tally-line")?.textContent;
const note = () =>
  document.querySelector(".bb-led-tally .bb-note")?.textContent;
/** The stubs a reader is told about: the second set is for the eye only. */
const stubs = () =>
  [...document.querySelectorAll(".bb-led-stub:not(.bb-led-stub--echo)")].map(
    (stub) => ({
      headline: stub.querySelector("b")?.textContent,
      detail: stub.querySelector(".bb-led-stub-main span")?.textContent ?? null,
      date: stub.querySelector(".bb-led-stub-date")?.textContent,
    }),
  );

/** A year where the headcounts at his Qs are whatever the test says. */
function withHeadcounts(
  count: (index: number, recorded: number | null) => number | null,
): BreakdownView {
  const data = viewFixture();
  data.q.led.forEach((beatdown, index) => {
    beatdown.paxCount = count(index, beatdown.paxCount);
  });
  return data;
}

/** A year where the names of his Qs are whatever the test says. */
function withTitles(
  name: (index: number, title: string | null) => string | null,
): BreakdownView {
  const data = viewFixture();
  data.q.led.forEach((beatdown, index) => {
    beatdown.title = name(index, beatdown.title);
  });
  return data;
}

/** Everything the scene draws with, counted. */
function fakeContext() {
  const ctx = {
    globalAlpha: 1,
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    arc: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    scale: vi.fn(),
    fillRect: vi.fn(),
  };
  return { ctx, as2d: ctx as unknown as CanvasRenderingContext2D };
}

/** Give jsdom a canvas that draws nowhere, and every element a size. */
function stubLayout(
  size: { width: number; height: number; scroll?: number } = {
    width: 390,
    height: 350,
  },
) {
  const fake = fakeContext();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => fake.as2d,
  );
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(size.width);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(
    size.height,
  );
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(
    size.scroll ?? 0,
  );
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockReturnValue(8);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(68);
  return fake.ctx;
}

/** A ResizeObserver the test fires by hand. */
function stubResizeObserver() {
  const fire: (() => void)[] = [];
  const live = new Set<object>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private readonly callback: () => void;
      constructor(callback: () => void) {
        this.callback = callback;
        fire.push(() => this.callback());
        live.add(this);
      }
      observe = noop;
      disconnect = () => {
        live.delete(this);
      };
    },
  );
  return {
    resize: () => fire.forEach((each) => each()),
    live: () => live.size,
  };
}

beforeEach(() => {
  stubReducedMotion();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("LedScene, for a man who took the Q", () => {
  it("counts his Qs, the men he led and where he led them", () => {
    renderScene(viewFixture());

    expect(screen.getByText("You led")).toBeDefined();
    expect(heading()).toBe("11 times you took the Q");
    // 202 on the headcounts of his 11 Qs, less himself at each
    expect(tally()).toBe("191 PAX led");
    expect(note()).toBe("One figure for every man at every Q. About 17 a Q.");

    expect(screen.getByText("Your set list")).toBeDefined();
    expect(stubs()).toHaveLength(11);
    expect(stubs()[0]).toEqual({
      headline: "Beatdown 8",
      detail: "Ironworks · 16 PAX",
      date: "Jan30",
    });

    const biggest = screen.getByText("Biggest crowd").parentElement;
    expect(biggest?.textContent).toBe("24Biggest crowdBeatdown 16");
    expect(screen.getByText("Qs at Ironworks").parentElement?.textContent).toBe(
      "4Qs at Ironworks",
    );
    const bars = screen.getByRole("img", { name: "Your Qs by month" });
    expect(bars.children).toHaveLength(12);
    expect((bars.children[1] as HTMLElement).style.height).toBe("0%");
    // he led once in each of eleven months: none of them is the busiest
    expect(bars.querySelectorAll(".bb-led-bars-peak")).toHaveLength(0);
    expect(sceneText()).not.toContain("Most in");

    // not his first year of leading: nothing is stamped
    expect(document.querySelector(".bb-led-vq")).toBeNull();
    expect(sceneText()).not.toContain("first Q");
  });

  it("names his busiest month only when one stands alone", () => {
    const data = viewFixture();
    data.q.byMonth = [1, 0, 0, 0, 3, 0, 0, 0, 0, 2, 0, 0];
    const { unmount } = renderScene(data);

    const bars = screen.getByRole("img", { name: "Your Qs by month" });
    expect(bars.querySelectorAll(".bb-led-bars-peak")).toHaveLength(1);
    expect(bars.children[4]?.className).toBe("bb-led-bars-peak");
    expect(screen.getByText("Most in May")).toBeDefined();
    unmount();

    // once in January and once in May is a tie, not "Most in January"
    data.q.byMonth = [1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0];
    renderScene(data);
    expect(
      screen
        .getByRole("img", { name: "Your Qs by month" })
        .querySelectorAll(".bb-led-bars-peak"),
    ).toHaveLength(0);
    expect(sceneText()).not.toContain("Most in");
  });

  it("keeps one Q to the headline and its stub", () => {
    renderScene(viewFixture({ leadEvery: 90 }));

    expect(heading()).toBe("1 time you took the Q");
    expect(tally()).toBe("13 PAX led");
    // one Q is no average
    expect(note()?.trim()).toBe("One figure for every man who came.");
    expect(screen.getByText("Your set list")).toBeDefined();
    expect(stubs()).toEqual([
      { headline: "Beatdown 90", detail: "Quarry · 13 PAX", date: "Dec24" },
    ]);
    expect(screen.queryByText("Biggest crowd")).toBeNull();
    expect(screen.queryByText("Qs by month")).toBeNull();
  });

  it("stamps a first Q taken this year", () => {
    renderScene(viewFixture({ postsBefore: 0 }));

    expect(heading()).toBe("11 times you took the Q");
    expect(screen.getByText(/You took your first Q on/).textContent).toBe(
      "You took your first Q on January 30. Then 10 more.",
    );
    expect(document.querySelector(".bb-led-vq")?.textContent).toBe(
      "First QVQJan 30",
    );
  });

  it("says what came after the first Q, however few", () => {
    renderScene(viewFixture({ postsBefore: 0, leadEvery: 40 }));
    expect(screen.getByText(/You took your first Q on/).textContent).toBe(
      "You took your first Q on June 7. Then you did it again.",
    );
    cleanup();

    renderScene(viewFixture({ postsBefore: 0, leadEvery: 90 }));
    expect(screen.getByText(/You took your first Q on/).textContent).toBe(
      "You took your first Q on December 24. The first one is the hard one.",
    );
  });

  it("samples the stubs of a very big year, with the biggest one in", () => {
    const data = viewFixture({ every: 2, leadEvery: 3 });
    renderScene(data);

    expect(heading()).toBe("60 times you took the Q");
    expect(data.q.led).toHaveLength(60);
    const shown = stubs();
    expect(shown.length).toBeGreaterThanOrEqual(MAX_STUBS);
    expect(shown.length).toBeLessThanOrEqual(MAX_STUBS + 1);
    const big = data.q.biggest;
    expect(big?.paxCount).toBe(26);
    expect(shown.some((stub) => stub.detail?.endsWith("· 25 PAX"))).toBe(true);
    expect(
      screen.getByText("Biggest crowd").parentElement?.textContent,
    ).toMatch(/^25Biggest crowd/);
  });

  it("falls back to the AO on a stub for a Q he gave no name", () => {
    // the first has none, and the second is only spaces
    renderScene(
      withTitles((index, title) =>
        index === 0 ? null : index === 1 ? "   " : title,
      ),
    );

    expect(screen.getByText("Your set list")).toBeDefined();
    expect(stubs()[0]).toEqual({
      headline: "Ironworks",
      detail: "16 PAX",
      date: "Jan30",
    });
    expect(stubs()[1]).toEqual({
      headline: "Summit",
      detail: "24 PAX",
      date: "Mar3",
    });
    expect(stubs()[2]).toEqual({
      headline: "Beatdown 24",
      detail: "Quarry · 15 PAX",
      date: "Apr4",
    });
    // the biggest one is the second, so it is known by where and when
    expect(screen.getByText("Biggest crowd").parentElement?.textContent).toBe(
      "24Biggest crowdSummit, Mar 3",
    );
    expect(sceneText()).not.toMatch(/null|undefined/);
  });

  it("calls them his Qs when none of them had a name", () => {
    renderScene(withTitles(() => null));
    expect(screen.getByText("Your Qs")).toBeDefined();
    expect(screen.queryByText("Your set list")).toBeNull();
    expect(stubs()).toHaveLength(11);
    expect(stubs()[0]).toEqual({
      headline: "Ironworks",
      detail: "16 PAX",
      date: "Jan30",
    });
    cleanup();

    const one = viewFixture({ leadEvery: 90 });
    one.q.led.forEach((beatdown) => (beatdown.title = null));
    renderScene(one);
    expect(screen.getByText("Your Q")).toBeDefined();
    expect(stubs()).toEqual([
      { headline: "Quarry", detail: "13 PAX", date: "Dec24" },
    ]);
  });

  it("shows a title as he typed it, however long or decorated", () => {
    const long =
      "THE ONE WHERE WE RAN EVERY HILL IN THE PARK TWICE AND THEN DID IT AGAIN";
    const festive = "🎄 The 12 Days of Christmas 🎄";
    renderScene(
      withTitles((index, title) =>
        index === 0 ? `  ${long} ` : index === 1 ? festive : title,
      ),
    );

    // whole in the page, trimmed; the stub's own width cuts it short
    expect(stubs()[0]?.headline).toBe(long);
    expect(stubs()[1]?.headline).toBe(festive);
    expect(stubs()[1]?.detail).toBe("Summit · 24 PAX");
    expect(screen.getByText("Biggest crowd").parentElement?.textContent).toBe(
      `24Biggest crowd${festive}`,
    );
  });

  it("never shows a headcount that was not recorded", () => {
    // the first Q has none, and the second had only him at it
    renderScene(
      withHeadcounts((index, recorded) =>
        index === 0 ? null : index === 1 ? 1 : recorded,
      ),
    );

    expect(heading()).toBe("11 times you took the Q");
    expect(stubs()).toHaveLength(11);
    expect(stubs()[0]).toEqual({
      headline: "Beatdown 8",
      detail: "Ironworks",
      date: "Jan30",
    });
    expect(stubs()[1]).toEqual({
      headline: "Beatdown 16",
      detail: "Summit · Just you",
      date: "Mar3",
    });
    expect(sceneText()).not.toMatch(/null|undefined|NaN/);
    expect(sceneText()).not.toMatch(/(^|\D)0 PAX/);
    // 191, less the 16 and the 24 those two had
    expect(tally()).toBe("151 PAX led");
    expect(note()).toBe(
      "One figure for every man counted, at 10 of your 11 Qs. About 15 a Q.",
    );
  });

  it("says so when no headcount was recorded at all", () => {
    renderScene(withHeadcounts(() => null));

    expect(heading()).toBe("11 times you took the Q");
    expect(tally()).toBeUndefined();
    expect(
      screen.getByText("The headcount wasn't recorded. You led all the same."),
    ).toBeDefined();
    // each stub is its title over its AO, and nothing about a count
    expect(stubs().map((stub) => stub.detail)).toEqual(
      viewFixture().q.led.map((beatdown) => beatdown.aoName),
    );
    expect(screen.queryByText("Biggest crowd")).toBeNull();
    expect(screen.getByText("Qs at Ironworks")).toBeDefined();
    expect(sceneText()).not.toMatch(/null|\d PAX/);
  });

  it("salutes a man who led with nobody there", () => {
    renderScene(withHeadcounts(() => 1));

    expect(tally()).toBeUndefined();
    expect(
      screen.getByText("Nobody else made it out. You led anyway."),
    ).toBeDefined();
    expect(stubs().every((stub) => stub.detail?.endsWith("· Just you"))).toBe(
      true,
    );
    expect(screen.queryByText("Biggest crowd")).toBeNull();
  });

  it("does not say nobody came where most headcounts are missing", () => {
    // one Q on record as just him, the rest with no headcount at all
    renderScene(withHeadcounts((index) => (index === 0 ? 1 : null)));

    expect(tally()).toBeUndefined();
    expect(
      screen.getByText(
        "The headcount wasn't recorded for all of them. You led all the same.",
      ),
    ).toBeDefined();
    expect(sceneText()).not.toContain("Nobody else made it out");
  });
});

describe("LedScene, with less motion", () => {
  const view = () => document.querySelector<HTMLElement>(".bb-led-set-view");

  it("lets him scroll a set list too long to fit, since it will not roll", () => {
    stubLayout({ width: 390, height: 350, scroll: 1400 });
    renderScene(viewFixture());

    expect(
      document.querySelector<HTMLElement>(".bb-led-set-track")?.dataset.run,
    ).toBeUndefined();
    // his to drag and to reach by keyboard, and the story leaves both alone
    expect(view()?.tabIndex).toBe(0);
    expect(view()?.hasAttribute("data-bb-hold")).toBe(true);
    expect(view()?.getAttribute("role")).toBe("group");
    expect(view()?.getAttribute("aria-label")).toBe(
      "Your Qs, scroll sideways for more",
    );
  });

  it("leaves a set list that fits, or one that rolls, out of the tab order", () => {
    stubLayout({ width: 390, height: 350, scroll: 300 });
    const { unmount } = renderScene(viewFixture());
    expect(view()?.hasAttribute("tabindex")).toBe(false);
    expect(view()?.hasAttribute("data-bb-hold")).toBe(false);
    unmount();

    stubReducedMotion(false);
    stubLayout({ width: 390, height: 350, scroll: 1400 });
    renderScene(viewFixture());
    expect(
      document.querySelector<HTMLElement>(".bb-led-set-track")?.dataset.run,
    ).toBe("true");
    expect(view()?.hasAttribute("tabindex")).toBe(false);
    expect(view()?.hasAttribute("data-bb-hold")).toBe(false);
  });
});

describe("LedScene, for a man who did not", () => {
  it("shows a man who has never led the open spot, and how to take it", () => {
    renderScene(viewFixture({ leadEvery: 0 }));

    expect(screen.getByText("The Q")).toBeDefined();
    expect(heading()).toBe("The spot out front is open.");
    expect(document.querySelector(".bb-led-open .bb-lede")?.textContent).toBe(
      "Every man leads. 2026 has a Q with your name on it.",
    );
    expect(document.querySelector(".bb-led-ask")?.textContent).toBe(
      "Take the Q. Ask your Site Q for an open date.",
    );
    expect(document.querySelector(".bb-led-hero--open")).not.toBeNull();
    expect(document.querySelector(".bb-led-ghost")).not.toBeNull();

    // none of the telling for a man who led
    expect(screen.queryByText("You led")).toBeNull();
    expect(tally()).toBeUndefined();
    expect(stubs()).toHaveLength(0);
    expect(screen.queryByText("Qs by month")).toBeNull();
    expect(sceneText()).not.toMatch(/\b0\b/);
  });

  it("reminds a man who has led before, and points at the year still going", () => {
    const data = viewFixture({ leadEvery: 0, throughDate: "2025-08-15" });
    data.q.firstEver = "2022-05-01";
    renderScene(data);

    expect(document.querySelector(".bb-led-open .bb-lede")?.textContent).toBe(
      "Every man leads. 2025 still has a Q with your name on it. You've done it before.",
    );
  });

  it("points at next year once December is under way", () => {
    renderScene(viewFixture({ leadEvery: 0, throughDate: "2025-12-10" }));

    expect(document.querySelector(".bb-led-open .bb-lede")?.textContent).toBe(
      "Every man leads. 2026 has a Q with your name on it.",
    );
  });

  it("never points a man reading an old year at a year already gone", () => {
    // 2023, opened in 2026
    const old = buildBreakdownView(
      yearFixture({ year: 2023, leadEvery: 0 }),
      null,
      2026,
    );
    expect(openTelling(old)).toMatchObject({ year: 2026, still: false });
    renderScene(old);

    expect(document.querySelector(".bb-led-open .bb-lede")?.textContent).toBe(
      "Every man leads. 2026 has a Q with your name on it.",
    );
    expect(sceneText()).not.toContain("2024");
  });
});

describe("LedScene, drawn", () => {
  it("stands every man in the ranks at once with reduced motion", () => {
    const ctx = stubLayout();
    renderScene(viewFixture());

    // a figure for each of the 191
    expect(ctx.fill).toHaveBeenCalledTimes(191);
    expect(tally()).toBe("191 PAX led");
    expect(note()).toBe("One figure for every man at every Q. About 17 a Q.");
    // the stubs stay put for a viewer who asked for less motion
    expect(
      document.querySelector<HTMLElement>(".bb-led-set-track")?.dataset.run,
    ).toBeUndefined();
  });

  it("lets each figure stand for several men when there is no room", () => {
    const ctx = stubLayout({ width: 200, height: 130 });
    renderScene(viewFixture({ every: 2, leadEvery: 3 }));

    const said = /^Each figure is (\d+) men\./.exec(note() ?? "");
    const per = Number(said?.[1]);
    expect(per).toBeGreaterThan(1);
    const men = Number(tally()?.replace(/\D/g, ""));
    expect(men).toBeGreaterThan(900);
    expect(ctx.fill.mock.calls.length).toBe(Math.ceil(men / per));
  });

  it("waits with full ranks on a man who has not led", () => {
    const ctx = stubLayout();
    renderScene(viewFixture({ leadEvery: 0 }));

    expect(ctx.fill.mock.calls.length).toBeGreaterThan(20);
    expect(ctx.stroke).not.toHaveBeenCalled();
  });

  it("brings the men in, counts them, and calls the count through the ranks", () => {
    stubReducedMotion(false);
    vi.useFakeTimers();
    const ctx = stubLayout({ width: 390, height: 350, scroll: 1800 });
    renderScene(viewFixture());

    const count = document.querySelector(".bb-led-count");
    expect(count?.textContent).toBe("0");
    act(() => {
      vi.advanceTimersByTime(STREAM_START + 900);
    });
    // some are in their places, the rest still on their way
    const arriving = Number(tally()?.replace(/\D/g, ""));
    expect(arriving).toBeGreaterThan(0);
    expect(arriving).toBeLessThan(191);

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(count?.textContent).toBe("11");
    expect(count?.classList.contains("bb-led-count--done")).toBe(true);
    expect(tally()).toBe("191 PAX led");

    // more stubs than fit: they roll, at a pace set by how many there are
    const track = document.querySelector<HTMLElement>(".bb-led-set-track");
    expect(track?.dataset.run).toBe("true");
    expect(track?.style.animationDuration).toBe("60s");

    // the count goes out from the front and he hops as he calls it
    const leader = document.querySelector<HTMLElement>(".bb-led-q");
    const hops = new Set<string>();
    for (let i = 0; i < 40; i++) {
      act(() => {
        vi.advanceTimersByTime(100);
      });
      hops.add(leader?.style.transform ?? "");
    }
    expect([...hops].some((hop) => hop.startsWith("translateY(-"))).toBe(true);
    expect(hops.has("")).toBe(true);
    expect(ctx.stroke).toHaveBeenCalled();
  });

  it("throws gold when a first Q is stamped", () => {
    stubReducedMotion(false);
    vi.useFakeTimers();
    const ctx = stubLayout();
    renderScene(viewFixture({ postsBefore: 0 }));

    act(() => {
      vi.advanceTimersByTime(3600);
    });
    expect(ctx.fillRect).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(ctx.fillRect).toHaveBeenCalled();
  });

  it("forms up again when the stage changes size", () => {
    const observers = stubResizeObserver();
    const ctx = stubLayout();
    renderScene(viewFixture());
    expect(ctx.fill).toHaveBeenCalledTimes(191);

    // nothing moved: nothing redrawn
    act(() => observers.resize());
    expect(ctx.fill).toHaveBeenCalledTimes(191);

    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(300);
    act(() => observers.resize());
    expect(ctx.fill).toHaveBeenCalledTimes(382);
    expect(tally()).toBe("191 PAX led");
  });

  it("starts the ranks when the canvas only gets its size later", () => {
    stubReducedMotion(false);
    vi.useFakeTimers();
    const observers = stubResizeObserver();
    const ctx = stubLayout({ width: 0, height: 0 });
    renderScene(viewFixture());
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(ctx.clearRect).not.toHaveBeenCalled();

    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(390);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(350);
    act(() => observers.resize());
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(tally()).toBe("191 PAX led");
  });

  it("leaves nothing running when the story moves on", () => {
    stubReducedMotion(false);
    vi.useFakeTimers();
    const observers = stubResizeObserver();
    stubLayout({ width: 390, height: 350, scroll: 1800 });
    const { unmount } = renderScene(viewFixture({ postsBefore: 0 }));

    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    expect(observers.live()).toBeGreaterThan(0);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(observers.live()).toBe(0);
  });

  it("leaves nothing running when it goes before the gold flies", () => {
    stubReducedMotion(false);
    vi.useFakeTimers();
    const { unmount } = renderScene(viewFixture({ postsBefore: 0 }));
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("what the scene tells", () => {
  it("counts the men led as the headcount less himself", () => {
    const beatdown = {
      date: "2025-03-01",
      aoKey: "org-1",
      aoName: "The Depot",
      color: "#fff",
      title: null,
    };
    expect(menLed({ ...beatdown, paxCount: 12 })).toBe(11);
    expect(menLed({ ...beatdown, paxCount: 1 })).toBe(0);
    expect(menLed({ ...beatdown, paxCount: null })).toBeNull();
    // a headcount of nobody at a workout he led is a missing record
    expect(menLed({ ...beatdown, paxCount: 0 })).toBeNull();
  });

  it("takes a title as typed, less the space around it, or not at all", () => {
    const beatdown = {
      date: "2025-03-01",
      aoKey: "org-1",
      aoName: "The Depot",
      color: "#fff",
      paxCount: 12,
    };
    expect(titleOf({ ...beatdown, title: " Leg Day  " })).toBe("Leg Day");
    expect(titleOf({ ...beatdown, title: "" })).toBeNull();
    expect(titleOf({ ...beatdown, title: " \n" })).toBeNull();
    expect(titleOf({ ...beatdown, title: null })).toBeNull();
    expect(buildStubs([{ ...beatdown, title: "Leg Day" }], null)).toEqual([
      {
        headline: "Leg Day",
        detail: "The Depot · 11 PAX",
        titled: true,
        month: "Mar",
        day: "1",
        color: "#fff",
      },
    ]);
    expect(
      buildStubs([{ ...beatdown, title: null, paxCount: null }], null),
    ).toEqual([
      {
        headline: "The Depot",
        detail: null,
        titled: false,
        month: "Mar",
        day: "1",
        color: "#fff",
      },
    ]);
  });

  it("gives every man in the ranks the colour of the AO he came out to", () => {
    const data = viewFixture();
    const told = ledTelling(data);
    const first = data.q.led[0];

    expect(told.colors).toHaveLength(191);
    expect(told.paxLed).toBe(191);
    expect(told.counted).toBe(11);
    expect(told.colors.slice(0, 16).every((c) => c === first?.color)).toBe(
      true,
    );
    expect(told.colors[16]).toBe(data.q.led[1]?.color);
  });

  it("adds up a headcount of any size without a list as long", () => {
    // whatever was typed in on the backblast, up to the API's limit
    const data = withHeadcounts((index) => (index === 0 ? 2_147_483_647 : 3));
    const told = ledTelling(data);

    expect(told.paxLed).toBe(2_147_483_646 + 10 * 2);
    expect(told.colors).toHaveLength(MAX_COLORS);
    // nearly every man came to the first Q, and the sample says so
    expect(told.colors[0]).toBe(data.q.led[0]?.color);
    expect(told.colors[MAX_COLORS - 2]).toBe(data.q.led[0]?.color);
  });

  it("samples a big crowd's colours evenly, in the order the men came", () => {
    const data = withHeadcounts((index) => (index < 2 ? 3001 : null));
    const told = ledTelling(data);

    // 3,000 men at each of two Qs: half the sample wears each colour
    expect(told.paxLed).toBe(6000);
    expect(told.colors).toHaveLength(MAX_COLORS);
    expect(told.colors[MAX_COLORS / 2 - 1]).toBe(data.q.led[0]?.color);
    expect(told.colors[MAX_COLORS / 2]).toBe(data.q.led[1]?.color);
    expect(data.q.led[0]?.color).not.toBe(data.q.led[1]?.color);
  });

  it("keeps every stub of an ordinary year, oldest first", () => {
    const data = viewFixture();
    const all = buildStubs(data.q.led, data.q.biggest);
    expect(all.map((stub) => `${stub.month} ${stub.day}`)).toEqual([
      "Jan 30",
      "Mar 3",
      "Apr 4",
      "May 6",
      "Jun 7",
      "Jul 9",
      "Aug 10",
      "Sep 11",
      "Oct 13",
      "Nov 14",
      "Dec 16",
    ]);
    expect(buildStubs([], null)).toEqual([]);
  });

  it("says what a figure stands for", () => {
    expect(scaleNote(1, 21, 21)).toBe("One figure for every man at every Q.");
    expect(scaleNote(1, 1, 1)).toBe("One figure for every man who came.");
    expect(scaleNote(1, 18, 21)).toBe(
      "One figure for every man counted, at 18 of your 21 Qs.",
    );
    expect(scaleNote(5, 60, 60)).toBe("Each figure is 5 men.");
    expect(scaleNote(5, 52, 60)).toBe(
      "Each figure is 5 men. Counted at 52 of your 60 Qs.",
    );
  });

  it("only calls it leading before when it was before this year", () => {
    const data = viewFixture({ leadEvery: 0 });
    expect(openTelling(data)).toEqual({
      year: 2026,
      still: false,
      ledBefore: false,
    });
    // looking back at a year from before his first Q
    data.q.firstEver = "2026-02-01";
    expect(openTelling(data).ledBefore).toBe(false);
    data.q.firstEver = "2024-12-31";
    expect(openTelling(data).ledBefore).toBe(true);
  });
});

describe("the ranks", () => {
  const ground = { width: 390, height: 350, front: { top: 8, height: 68 } };
  const colors = Array.from({ length: 107 }, (_, i) =>
    i < 50 ? "#ff7a3d" : "#7fd0ff",
  );
  const muster = { led: true, total: 107, colors, seed: 42 };

  it("colours the ranks from a sample when there are more men than colours", () => {
    // 100,000 men, and a colour for every 50,000 of them
    const formation = formUp(ground, {
      led: true,
      total: 100_000,
      colors: ["#ff7a3d", "#7fd0ff"],
      seed: 42,
    });
    const worn = formation.figures.map((figure) => figure.color);
    const half = Math.ceil(50_000 / formation.per);

    expect(formation.per).toBeGreaterThan(1);
    expect(worn.slice(0, half).every((c) => c === "#ff7a3d")).toBe(true);
    expect(worn.slice(half).every((c) => c === "#7fd0ff")).toBe(true);
    expect(worn.length).toBeGreaterThan(half);
  });

  it("shuffles the same way for the same man", () => {
    const a = seeded(7);
    const b = seeded(7);
    const first = [a(), a(), a()];
    expect([b(), b(), b()]).toEqual(first);
    expect(first.every((n) => n >= 0 && n < 1)).toBe(true);
    expect(seeded(8)()).not.toBe(first[0]);
    // a seed of nothing still shuffles
    expect(seeded(0)()).toBeGreaterThan(0);
  });

  it("stands one figure for every man, inside the canvas, below the front", () => {
    const formation = formUp(ground, muster);

    expect(formation.per).toBe(1);
    expect(formation.figures).toHaveLength(107);
    expect(formation.cell).toBeGreaterThanOrEqual(MIN_CELL);
    for (const figure of formation.figures) {
      expect(figure.x).toBeGreaterThan(0);
      expect(figure.x).toBeLessThan(ground.width);
      expect(figure.y - formation.cell * 0.62).toBeGreaterThan(76);
      expect(figure.y + formation.cell * 0.5).toBeLessThanOrEqual(
        ground.height,
      );
      expect(figure.at).toBeGreaterThanOrEqual(STREAM_START);
      expect(figure.shade).toBeGreaterThanOrEqual(0.5);
      expect(figure.shade).toBeLessThanOrEqual(1);
    }
    expect(formation.focus).toEqual({ x: 195, y: 8 + 68 * 0.55 });
    // the men keep the order they came in
    expect(formation.figures[0]?.color).toBe("#ff7a3d");
    expect(formation.figures[106]?.color).toBe("#7fd0ff");
    // and it comes out the same on a second look
    expect(formUp(ground, muster)).toEqual(formation);
  });

  it("widens the ranks as they go back", () => {
    const { figures } = formUp(ground, muster);
    const rows = new Map<number, number>();
    for (const figure of figures) {
      // men in one rank are bowed, so group them by the nearest row
      const row = Math.round(figure.y / 5);
      rows.set(row, (rows.get(row) ?? 0) + 1);
    }
    const xs = figures.map((figure) => figure.x);
    const front = figures.slice(0, 5).map((figure) => figure.x);
    expect(Math.max(...front) - Math.min(...front)).toBeLessThan(
      Math.max(...xs) - Math.min(...xs),
    );
    expect(rows.size).toBeGreaterThan(3);
  });

  it("has each figure stand for more men when they will not fit", () => {
    const many = formUp(ground, { ...muster, total: 3000 });
    expect(many.per).toBeGreaterThan(1);
    expect(many.figures.length * many.per).toBeGreaterThanOrEqual(3000);
    expect(many.figures.length).toBe(Math.ceil(3000 / many.per));

    // hardly any room at all: draw what fits, and own up to the scale
    const cramped = formUp(
      { width: 80, height: 60, front: null },
      { ...muster, total: 100_000 },
    );
    expect(cramped.cell).toBe(MIN_CELL);
    expect(cramped.figures.length).toBeGreaterThan(0);
    expect(cramped.figures.length * cramped.per).toBeGreaterThanOrEqual(
      100_000,
    );
  });

  it("stands nobody when nobody else came", () => {
    const empty = formUp(ground, { ...muster, total: 0, colors: [] });
    expect(empty.figures).toHaveLength(0);
    expect(empty.per).toBe(1);
  });

  it("fills a few dim ranks for a man who has not led", () => {
    const waiting = formUp(ground, {
      led: false,
      total: 0,
      colors: [],
      seed: 1,
    });
    expect(waiting.figures.length).toBeGreaterThan(20);
    expect(waiting.per).toBe(1);
    for (const figure of waiting.figures) {
      expect(figure.color).toBe("rgb(246, 242, 234)");
      expect(figure.shade).toBeLessThanOrEqual(0.62);
      expect(figure.shade).toBeGreaterThanOrEqual(0.32 - 1e-9);
    }
  });

  it("draws them jogging in, standing, and answering the count", () => {
    const formation = formUp(ground, muster);
    const { ctx, as2d } = fakeContext();

    // before anyone sets off
    expect(drawRanks(as2d, ground, formation, 0, true)).toEqual({
      landed: 0,
      lift: 0,
    });
    expect(ctx.fill).not.toHaveBeenCalled();

    // part way: some landed, some still coming, all of those drawn
    const part = drawRanks(as2d, ground, formation, STREAM_START + 900, true);
    expect(part.landed).toBeGreaterThan(0);
    expect(part.landed).toBeLessThan(107);
    expect(ctx.fill.mock.calls.length).toBeGreaterThan(part.landed);

    // all in, and still until the count
    ctx.fill.mockClear();
    const settled = drawRanks(
      as2d,
      ground,
      formation,
      formation.settleAt,
      true,
    );
    expect(settled).toEqual({ landed: 107, lift: 0 });
    expect(ctx.fill).toHaveBeenCalledTimes(107);
    expect(ctx.stroke).not.toHaveBeenCalled();

    // the count: he hops first, then the ring goes out
    const calling = formation.settleAt + SETTLE_PAUSE;
    const hop = drawRanks(as2d, ground, formation, calling + HOP / 2, true);
    expect(hop.lift).toBeCloseTo(7, 1);
    drawRanks(as2d, ground, formation, calling + HOP, true);
    expect(ctx.stroke).toHaveBeenCalled();
    expect(
      drawRanks(as2d, ground, formation, calling + HOP * 2, true).lift,
    ).toBe(0);

    // nobody calls it for ranks that are only waiting
    ctx.stroke.mockClear();
    expect(
      drawRanks(as2d, ground, formation, calling + HOP / 2, false).lift,
    ).toBe(0);
    expect(ctx.stroke).not.toHaveBeenCalled();
    expect(ctx.globalAlpha).toBe(1);
  });

  it("sends the count back faster through deeper ranks", () => {
    expect(waveSpeed(90)).toBe(0.22);
    expect(waveSpeed(900)).toBe(1);
  });

  it("stops waiting ranks once they are in, and draws nothing without a canvas", () => {
    stubReducedMotion(false);
    vi.useFakeTimers();
    const ctx = stubLayout();
    const canvas = document.createElement("canvas");
    const stop = startRanks(
      { canvas, front: null, leader: null },
      { led: false, total: 0, colors: [], seed: 3 },
    );
    vi.advanceTimersByTime(8000);
    // they are standing: no frame is asked for any more
    expect(vi.getTimerCount()).toBe(0);
    expect(ctx.fill).toHaveBeenCalled();
    stop();

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const onScale = vi.fn();
    startRanks({ canvas, front: null, leader: null }, muster, { onScale })();
    expect(onScale).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the gold", () => {
  it("throws a handful up and out from one spot", () => {
    const scraps = throwScraps({ x: 100, y: 200 }, seeded(5));
    expect(scraps).toHaveLength(70);
    for (const scrap of scraps) {
      expect(scrap.x).toBe(100);
      expect(scrap.y).toBe(200);
      // upward, within the spread
      expect(Math.sin(scrap.angle)).toBeLessThan(0);
      expect(scrap.velocity).toBeGreaterThanOrEqual(15);
      expect(scrap.velocity).toBeLessThanOrEqual(45);
    }
    expect(new Set(scraps.map((scrap) => scrap.color)).size).toBe(4);
  });

  it("slows each scrap and lets it fall", () => {
    const scrap: Scrap = {
      x: 0,
      y: 0,
      angle: -Math.PI / 2,
      velocity: 30,
      spin: 0,
      turn: 0.2,
      wobble: 0,
      wobbleSpeed: 0.1,
      size: 6,
      color: "#f2c14e",
    };
    stepScraps([scrap], 1);
    expect(scrap.y).toBeCloseTo(-30 + 2.85);
    expect(scrap.velocity).toBeCloseTo(27);
    expect(scrap.spin).toBeCloseTo(0.2);
    let peak = scrap.y;
    for (let i = 0; i < 149; i++) {
      stepScraps([scrap], 1);
      peak = Math.min(peak, scrap.y);
    }
    // it stalls well short of 300 up, and ends below where it was thrown
    expect(peak).toBeGreaterThan(-300);
    expect(peak).toBeLessThan(-150);
    expect(scrap.y).toBeGreaterThan(0);
  });

  it("draws every scrap, fading as the burst ages", () => {
    const { ctx, as2d } = fakeContext();
    const alphas: number[] = [];
    ctx.save.mockImplementation(() => alphas.push(ctx.globalAlpha));
    const scraps = throwScraps({ x: 10, y: 10 }, seeded(2));

    drawScraps(as2d, { width: 100, height: 100 }, scraps, 0.25);
    expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, 100, 100);
    expect(ctx.fillRect).toHaveBeenCalledTimes(70);
    expect(alphas[0]).toBe(0.75);
    expect(ctx.globalAlpha).toBe(1);

    drawScraps(as2d, { width: 100, height: 100 }, scraps, 2);
    expect(alphas.at(-1)).toBe(0);
  });

  it("burns out on its own, and clears up when stopped early", () => {
    stubReducedMotion(false);
    vi.useFakeTimers();
    const ctx = stubLayout();
    const canvas = document.createElement("canvas");
    const anchor = document.createElement("div");

    goldBurst(canvas, anchor);
    vi.advanceTimersByTime(1000);
    expect(ctx.fillRect).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(3000);
    expect(vi.getTimerCount()).toBe(0);

    const stop = goldBurst(canvas, anchor);
    vi.advanceTimersByTime(100);
    ctx.clearRect.mockClear();
    stop();
    expect(ctx.clearRect).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does nothing without a canvas to draw on", () => {
    vi.useFakeTimers();
    const canvas = document.createElement("canvas");
    const anchor = document.createElement("div");
    // jsdom lays nothing out: the canvas has no size
    goldBurst(canvas, anchor)();
    expect(vi.getTimerCount()).toBe(0);

    stubLayout();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    goldBurst(canvas, anchor)();
    expect(vi.getTimerCount()).toBe(0);
  });
});
