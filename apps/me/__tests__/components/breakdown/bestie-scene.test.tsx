import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";

import type { Fetti } from "@/components/breakdown/scenes/bestie/confetti";
import type { BreakdownView, ViewCrewMate } from "@/lib/breakdown/view";
import {
  bestiePlan,
  fitName,
  yearStrip,
} from "@/components/breakdown/scenes/bestie/bestie-plan";
import { BestieScene } from "@/components/breakdown/scenes/bestie/bestie-scene";
import {
  burstThrows,
  confettiCannon,
  drawFetti,
  stepFetti,
  throwFetti,
} from "@/components/breakdown/scenes/bestie/confetti";
import { viewFixture } from "../../lib/breakdown/year-fixture";
import { stubReducedMotion } from "./helpers";

// These tests play whole animations frame by frame on a faked clock, which is
// slow on a busy CI runner: give each test room.
vi.setConfig({ testTimeout: 30_000 });

const mate = (
  i: number,
  together: number,
  more: Partial<ViewCrewMate> = {},
): ViewCrewMate => ({
  key: `user-${i}`,
  displayName: `Man ${i}`,
  photoUrl: null,
  together,
  share: together,
  days: Array.from({ length: together }, (_, n) => 10 + n * 2),
  firstTogether: "2025-01-11",
  ...more,
});

/** A year with this crew in place of the fixture's, most first. */
const withCrew = (
  top: ViewCrewMate[],
  guess: ViewCrewMate[] = [],
  base: BreakdownView = viewFixture(),
): BreakdownView => ({
  ...base,
  crew: {
    totalMet: top.length,
    top,
    bestie: top[0] ?? null,
    bestieClear: true,
    guess,
  },
});

const show = (data: BreakdownView) => {
  const hold = vi.fn<(held: boolean) => void>();
  const view = render(
    <BestieScene data={data} advance={vi.fn()} hold={hold} />,
  );
  return { ...view, hold };
};

const tick = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });

const cards = () =>
  screen.queryAllByRole("button").filter((el) => el.tagName === "BUTTON");

const card = (name: string) => {
  const found = cards().find(
    (el) => el.querySelector(".bb-bestie-pick-name")?.textContent === name,
  );
  if (!found) throw new Error(`no card for ${name}`);
  return found as HTMLButtonElement;
};

const verdict = (container: HTMLElement) =>
  container.querySelector(".bb-bestie-verdict")?.textContent ?? null;

/** A canvas context that only remembers what was asked of it. */
function fakeContext() {
  return {
    globalAlpha: 1,
    fillStyle: "",
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    ellipse: vi.fn(),
    fill: vi.fn(),
    setTransform: vi.fn(),
  };
}

/** Give every canvas a size and a context, as a browser would. */
function fakeCanvas(width = 390, height = 788) {
  const ctx = fakeContext();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    ctx as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(
    height,
  );
  return ctx;
}

/** Lay the stage out: the canvas, a card's face and the face it flies to. */
function fakeLayout() {
  const rect = (left: number, top: number, size: number, tall = size) =>
    ({
      left,
      top,
      width: size,
      height: tall,
      right: left + size,
      bottom: top + tall,
      x: left,
      y: top,
      toJSON: () => ({}),
    }) as DOMRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.classList.contains("bb-bestie-pick-face")) {
        return rect(200, 500, 100);
      }
      if (this.classList.contains("bb-bestie-hero-face")) {
        return rect(120, 100, 150);
      }
      if (this.tagName === "CANVAS") return rect(0, 0, 390, 788);
      return rect(0, 0, 0);
    },
  );
}

const fetti = (more: Partial<Fetti> = {}): Fetti => ({
  x: 100,
  y: 100,
  wobble: 0,
  wobbleSpeed: 0.1,
  velocity: 10,
  heading: 0,
  tilt: 0,
  gravity: 3,
  decay: 0.9,
  scalar: 1,
  color: "#ff7a3d",
  round: false,
  tick: 0,
  ticks: 2,
  ...more,
});

beforeEach(() => {
  stubReducedMotion();
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("fitName", () => {
  it("sets a short name at the most, and shrinks a long one to fit", () => {
    expect(fitName("AM", 5.2, 25, 3.3)).toBe(5.2);
    // twelve letters in 25 units: 25 / (12 * 0.57)
    expect(fitName("Sledgehammer", 5.2, 25, 3.3)).toBe(3.655);
    expect(fitName("Captain Insano The Magnificent", 5.2, 25, 3.3)).toBe(3.3);
    expect(fitName("", 0.17, 0.85, 0.1)).toBe(0.17);
  });
});

describe("yearStrip", () => {
  it("marks each day they shared, once, the first one apart", () => {
    const data = viewFixture();
    const strip = yearStrip(mate(0, 0, { days: [40, 3, 40, 364, 100] }), data);
    expect(strip.ticks.map((each) => each.day)).toEqual([3, 40, 100, 364]);
    expect(strip.ticks.map((each) => each.first)).toEqual([
      true,
      false,
      false,
      false,
    ]);
    // the year fills in from January over a second and a half
    expect(strip.ticks[0]?.delay).toBe(1762);
    expect(strip.ticks[3]?.delay).toBe(3246);
    expect(strip.ticks[0]?.left).toBeCloseTo((3.5 / 365) * 100);
    expect(strip.sparse).toBe(true);
    expect(strip.label).toBe(
      "2025, with a mark on each of the 4 days you posted together",
    );
    expect(strip.ahead).toBeNull();
  });

  it("gives every month its share of the year", () => {
    const strip = yearStrip(mate(0, 1), viewFixture({ year: 2024 }));
    expect(strip.months.map((month) => month.initial).join("")).toBe(
      "JFMAMJJASOND",
    );
    expect(strip.months[1]?.width).toBeCloseTo((29 / 366) * 100);
    expect(
      strip.months.reduce((sum, month) => sum + month.width, 0),
    ).toBeCloseTo(100);
    expect(strip.label).toContain("the 1 day you posted together");
  });

  it("shows where a year still going has got to", () => {
    const data = viewFixture({ throughDate: "2025-06-30" });
    const strip = yearStrip(mate(0, 20), data);
    expect(strip.ahead).toBeCloseTo((181 / 365) * 100);
    expect(strip.months.map((month) => month.future)).toEqual([
      ...Array.from({ length: 6 }, () => false),
      ...Array.from({ length: 6 }, () => true),
    ]);
    expect(strip.label).toBe(
      "2025 so far, with a mark on each of the 20 days you posted together",
    );
    expect(strip.sparse).toBe(false);
  });
});

describe("bestiePlan", () => {
  it("names the man, the two behind him and the cards to guess from", () => {
    const data = viewFixture();
    const plan = bestiePlan(data);
    expect(plan?.man.displayName).toBe("Hammer");
    expect(plan?.man.together).toBe(data.crew.bestie?.together);
    expect(plan?.cards.map((each) => each.key)).toEqual(
      data.crew.guess.map((each) => each.key),
    );
    expect(plan?.cards[plan.rightIndex]?.key).toBe(data.crew.bestie?.key);
    expect(plan?.runners.map((each) => each.displayName)).toEqual([
      "A PAX",
      "Chisel",
    ]);
    expect(plan?.nameClass).toBe("bb-bestie-name--l");
    expect(plan?.nameSize).toBeNull();
    expect(plan?.share).toBe(`${data.crew.bestie?.share}%`);
    expect(plan?.firstDate).toBe("January 2");
    expect(plan?.storyTail).toBe("");
  });

  it("sizes his name by its length", () => {
    const named = (displayName: string) =>
      bestiePlan(withCrew([mate(0, 9, { displayName }), mate(1, 4)]));
    expect(named("Hammer")?.nameClass).toBe("bb-bestie-name--l");
    expect(named("Sledgehamm")?.nameClass).toBe("bb-bestie-name--m");
    expect(named("Sledgehammers")?.nameClass).toBe("bb-bestie-name--s");
    expect(named("Sledgehammers")?.nameSize).toBeNull();
    // past what the smallest stock size holds, it is fitted to the stage
    expect(named("Wolfeschlegelstein")?.nameSize).toBe(
      "min(calc(var(--bb-u) * 8.187), calc(var(--bb-v) * 6.4))",
    );
    expect(named("Captain Insano The Magnificent")?.nameSize).toContain(
      "* 6.2)",
    );
  });

  it("says his share in words at either end", () => {
    const year = viewFixture();
    year.totals.posts = 200;
    const shared = (together: number, share: number) =>
      bestiePlan(withCrew([mate(0, together, { share })], [], year))?.share;
    expect(shared(200, 100)).toBe("every one");
    expect(shared(1, 0)).toBe("under 1%");
    expect(shared(76, 38)).toBe("38%");
  });

  it("goes by the counts, not a share rounded up, to say every one", () => {
    const year = viewFixture();
    year.totals.posts = 200;
    // 199 of 200 rounds to 100%, and is still one short
    expect(
      bestiePlan(withCrew([mate(0, 199, { share: 100 })], [], year))?.share,
    ).toBe("99%");
  });

  it("only speaks of a rookie year in one", () => {
    const top = [mate(0, 9), mate(1, 4)];
    expect(bestiePlan(withCrew(top))?.storyTail).toBe("");
    expect(
      bestiePlan(withCrew(top, [], viewFixture({ postsBefore: 0 })))?.storyTail,
    ).toBe("Rookie year, and you already found your guy.");
  });

  it("deals no cards unless there are three with him among them", () => {
    const top = [mate(0, 9), mate(1, 4), mate(2, 3), mate(3, 2)];
    expect(bestiePlan(withCrew(top))?.cards).toEqual([]);
    expect(bestiePlan(withCrew(top, top.slice(1, 4)))?.cards).toEqual([]);
    expect(bestiePlan(withCrew(top, top.slice(0, 2)))?.rightIndex).toBe(-1);
    const dealt = bestiePlan(
      withCrew(top, [...top.slice(2, 3), ...top.slice(0, 2)]),
    );
    expect(dealt?.rightIndex).toBe(1);
    expect(dealt?.cardNameSizes).toEqual([
      "calc(var(--card) * 0.17)",
      "calc(var(--card) * 0.17)",
      "calc(var(--card) * 0.17)",
    ]);
  });

  it("falls back to the man at the top, and to nobody", () => {
    const data = withCrew([mate(0, 9), mate(1, 4)]);
    expect(
      bestiePlan({ ...data, crew: { ...data.crew, bestie: null } })?.man.key,
    ).toBe("user-0");
    expect(bestiePlan(viewFixture({ crew: 0 }))).toBeNull();
  });
});

describe("confetti", () => {
  it("throws a handful upwards, in the colours of the fire", () => {
    const pieces = throwFetti(
      {
        x: 50,
        y: 60,
        count: 8,
        spread: 80,
        startVelocity: 30,
        gravity: 1.05,
        ticks: 170,
        scalar: 0.9,
      },
      () => 0.5,
    );
    expect(pieces).toHaveLength(8);
    expect(new Set(pieces.map((piece) => piece.color)).size).toBe(6);
    for (const piece of pieces) {
      expect([piece.x, piece.y]).toEqual([50, 60]);
      // the middle of the spread is straight up
      expect(piece.heading).toBeCloseTo(-Math.PI / 2);
      expect(piece.velocity).toBe(30);
      expect(piece.gravity).toBeCloseTo(3.15);
      expect(piece.ticks).toBe(170);
    }
  });

  it("moves a piece on until its time is up", () => {
    const piece = fetti();
    expect(stepFetti(piece)).toBe(true);
    expect(piece.x).toBe(110);
    expect(piece.y).toBe(103);
    expect(piece.velocity).toBe(9);
    expect(stepFetti(piece)).toBe(false);
    expect(piece.tick).toBe(2);
  });

  it("draws a square as a sliver and a disc as an ellipse, fading", () => {
    const ctx = fakeContext();
    const on = ctx as unknown as CanvasRenderingContext2D;
    drawFetti(on, fetti({ tick: 1 }), () => 0.5);
    expect(ctx.globalAlpha).toBe(0.5);
    expect(ctx.fillStyle).toBe("#ff7a3d");
    expect(ctx.moveTo).toHaveBeenCalledWith(100, 100);
    expect(ctx.lineTo).toHaveBeenCalledTimes(3);
    expect(ctx.ellipse).not.toHaveBeenCalled();

    drawFetti(on, fetti({ round: true, tick: 5 }), () => 0.5);
    expect(ctx.globalAlpha).toBe(0);
    expect(ctx.ellipse).toHaveBeenCalledTimes(1);
    expect(ctx.fill).toHaveBeenCalledTimes(2);
  });

  it("makes a celebration of two handfuls and a few sparks of one", () => {
    const big = burstThrows(10, 20, true, 1);
    expect(big.map((each) => each.count)).toEqual([80, 36]);
    expect(big.map((each) => each.spread)).toEqual([80, 150]);
    const small = burstThrows(10, 20, false, 0.75);
    expect(small).toHaveLength(1);
    expect(small[0]).toMatchObject({
      x: 10,
      y: 20,
      count: 34,
      spread: 360,
      startVelocity: 11.25,
    });
  });

  it("draws while there is paper in the air, then stops itself", () => {
    const ctx = fakeCanvas();
    const cannon = confettiCannon(document.createElement("canvas"), () => 0.5);
    cannon.burst(100, 200, false);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(500);
    expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, 390, 788);
    expect(ctx.fill.mock.calls.length).toBeGreaterThan(34);

    // a second burst joins the first rather than starting another loop
    cannon.burst(100, 200, true);
    expect(vi.getTimerCount()).toBe(1);

    // the longest piece lasts 170 ticks, just under three seconds
    vi.advanceTimersByTime(4000);
    expect(vi.getTimerCount()).toBe(0);
    expect(ctx.globalAlpha).toBe(1);
  });

  it("clears up when told to, and does nothing on a canvas with no size", () => {
    const ctx = fakeCanvas();
    const cannon = confettiCannon(document.createElement("canvas"));
    cannon.burst(100, 200, true);
    vi.advanceTimersByTime(100);
    ctx.clearRect.mockClear();
    cannon.reset();
    expect(vi.getTimerCount()).toBe(0);
    expect(ctx.clearRect).toHaveBeenCalledTimes(1);

    vi.restoreAllMocks();
    const flat = confettiCannon(document.createElement("canvas"));
    flat.burst(1, 1, true);
    flat.reset();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("BestieScene", () => {
  it("deals three cards and holds the story until he picks", () => {
    const data = viewFixture();
    const { hold, container } = show(data);

    expect(screen.getByText("Pop quiz")).toBeDefined();
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      "Who did you post with most?",
    );
    expect(
      cards().map(
        (el) => el.querySelector(".bb-bestie-pick-name")?.textContent,
      ),
    ).toEqual(data.crew.guess.map((each) => each.displayName));
    expect(cards().every((el) => !(el as HTMLButtonElement).disabled)).toBe(
      true,
    );
    expect(verdict(container)).toBe("Tap your guess");
    expect(hold.mock.calls).toEqual([[true]]);

    // his photo on his card; an initial for a man with none
    expect(card("Hammer").querySelector("img")?.getAttribute("src")).toBe(
      "https://example.test/hammer.png",
    );
    expect(card("A PAX").querySelector("svg text")?.textContent).toBe("A");

    // left alone, it waits
    tick(60_000);
    expect(screen.queryByText("Your bestie")).toBeNull();
    expect(hold.mock.calls).toEqual([[true]]);
  });

  it("tells a right guess so, then reveals the man and the year they shared", () => {
    const data = viewFixture();
    const bestie = data.crew.bestie;
    if (!bestie) throw new Error("the fixture has no bestie");
    const { hold, container } = show(data);

    fireEvent.click(card("Hammer"));
    expect(verdict(container)).toBe("You know your people.");
    expect(card("Hammer").className).toContain("bb-bestie-pick--right");
    expect(card("Hammer").className).toContain("bb-bestie-pick--spin");
    expect(card("A PAX").className).toContain("bb-bestie-pick--out");
    expect(cards().every((el) => (el as HTMLButtonElement).disabled)).toBe(
      true,
    );
    // a second tap changes nothing
    fireEvent.click(card("Chisel"));
    expect(verdict(container)).toBe("You know your people.");

    tick(1299);
    expect(screen.queryByText("Your bestie")).toBeNull();
    tick(1);
    expect(screen.getByText("Your bestie")).toBeDefined();
    expect(container.querySelector(".bb-bestie-guess")?.className).toContain(
      "bb-bestie-guess--leaving",
    );
    tick(450);
    expect(container.querySelector(".bb-bestie-guess")).toBeNull();
    expect(cards()).toHaveLength(0);

    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      "Hammer",
    );
    expect(container.querySelector(".bb-bestie-tally-num")?.textContent).toBe(
      String(bestie.together),
    );
    expect(
      screen.getByText(`${bestie.together} beatdowns together`).className,
    ).toBe("bb-sr");
    expect(container.querySelector(".bb-bestie-share")?.textContent).toBe(
      `That's ${bestie.share}% of your posts.`,
    );
    expect(
      screen.getByRole("img", {
        name: `2025, with a mark on each of the ${bestie.together} days you posted together`,
      }),
    ).toBeDefined();
    expect(container.querySelectorAll(".bb-bestie-year-tick")).toHaveLength(
      bestie.together,
    );
    expect(
      container.querySelectorAll(".bb-bestie-year-tick--first"),
    ).toHaveLength(1);
    expect(container.querySelector(".bb-bestie-year-ahead")).toBeNull();
    expect(container.querySelector(".bb-bestie-story")?.textContent).toBe(
      "First one this year: January 2.",
    );

    const corner = within(screen.getByRole("list"));
    expect(
      corner
        .getAllByRole("listitem")
        .map(
          (item) => item.querySelector(".bb-bestie-corner-who")?.textContent,
        ),
    ).toEqual([
      `A PAX${data.crew.top[1]?.together} together`,
      `Chisel${data.crew.top[2]?.together} together`,
    ]);
    expect(screen.getByText("Iron sharpens iron.")).toBeDefined();
    // nothing here knows whether they had posted together before
    expect(container.textContent).not.toMatch(/never posted|side by side/i);

    expect(hold.mock.calls).toEqual([[true], [false]]);
  });

  it("owns up to a wrong guess before the reveal", () => {
    stubReducedMotion(false);
    const { hold, container } = show(viewFixture());

    fireEvent.click(card("Chisel"));
    expect(verdict(container)).toBe("Close. Not him.");
    expect(card("Chisel").className).toContain("bb-bestie-pick--wrong");
    expect(card("Hammer").className).not.toContain("bb-bestie-pick--right");

    tick(800);
    expect(verdict(container)).toBe("It's Hammer.");
    expect(
      container.querySelector<HTMLElement>(".bb-bestie-verdict-line")?.style
        .fontSize,
    ).toBe("calc(var(--bb-u) * 8.2)");
    expect(card("Hammer").className).toContain("bb-bestie-pick--right");
    expect(card("Hammer").className).not.toContain("bb-bestie-pick--spin");
    expect(card("A PAX").className).toContain("bb-bestie-pick--out");
    expect(card("Chisel").className).not.toContain("bb-bestie-pick--out");
    expect(screen.queryByText("Your bestie")).toBeNull();

    tick(1300);
    expect(screen.getByText("Your bestie")).toBeDefined();
    tick(450);
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      "Hammer",
    );
    tick(2000);
    expect(hold).toHaveBeenLastCalledWith(false);
  });

  it("skips the staging of a wrong guess for a man who asked for less motion", () => {
    const { hold, container } = show(viewFixture());

    fireEvent.click(card("Chisel"));
    // the right card is lit at once, with no beat before it
    expect(verdict(container)).toBe("It's Hammer.");
    expect(card("Hammer").className).toContain("bb-bestie-pick--right");
    expect(screen.queryByText("Your bestie")).toBeNull();

    // the verdict still gets its moment to be read
    tick(1299);
    expect(screen.queryByText("Your bestie")).toBeNull();
    tick(1);
    expect(screen.getByText("Your bestie")).toBeDefined();
    // and the guess does not linger to fade under the reveal
    tick(1);
    expect(container.querySelector(".bb-bestie-verdict")).toBeNull();
    expect(hold).toHaveBeenLastCalledWith(false);
  });

  it("skips the game for a drum roll when there is nobody to guess from", () => {
    stubReducedMotion(false);
    const data = viewFixture({ crew: 2 });
    expect(data.crew.guess).toEqual([]);
    const { hold, container } = show(data);

    expect(cards()).toHaveLength(0);
    expect(screen.getByText("You posted with him most")).toBeDefined();
    expect(
      screen.getByText("One man stood beside you more than any other."),
    ).toBeDefined();
    expect(container.querySelector(".bb-bestie-hero-coin")?.textContent).toBe(
      "?",
    );
    expect(
      container.querySelector(".bb-bestie-reveal")?.className,
    ).not.toContain("bb-bestie-reveal--open");
    // a tap may move on whenever he likes
    expect(hold).not.toHaveBeenCalled();

    tick(1500);
    expect(screen.getByText("Your bestie")).toBeDefined();
    expect(container.querySelector(".bb-bestie-hero-coin")).toBeNull();
    expect(
      screen.queryByText("One man stood beside you more than any other."),
    ).toBeNull();
    expect(container.querySelector(".bb-bestie-hero")?.className).toContain(
      "bb-bestie-hero--pop",
    );

    // the number counts up from nothing
    const num = container.querySelector(".bb-bestie-tally-num");
    expect(num?.textContent).toBe("0");
    tick(2200);
    expect(num?.textContent).toBe(String(data.crew.bestie?.together));
    expect(hold.mock.calls).toEqual([[false]]);

    // one man behind him: one runner-up
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  it("opens at once, with nobody to guess from, when less motion is asked for", () => {
    const { container } = show(viewFixture({ crew: 1 }));
    tick(0);
    expect(screen.getByText("Your bestie")).toBeDefined();
    expect(container.querySelector(".bb-bestie-hero-coin")).toBeNull();
    expect(container.querySelector(".bb-bestie-tally-num")?.textContent).toBe(
      String(viewFixture({ crew: 1 }).crew.bestie?.together),
    );
    // nobody else in his corner
    expect(screen.queryByText("Also in your corner")).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("stands up for a bestie of two beatdowns, in a first year", () => {
    const top = [
      mate(0, 2, {
        displayName: "Anvil",
        share: 100,
        days: [65, 261],
        firstTogether: "2025-03-07",
      }),
      mate(1, 1),
    ];
    const { container } = show(
      withCrew(top, [], viewFixture({ postsBefore: 0, every: 200 })),
    );
    tick(0);

    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Anvil");
    expect(container.querySelector(".bb-bestie-tally-num")?.textContent).toBe(
      "2",
    );
    expect(container.querySelector(".bb-bestie-share")?.textContent).toBe(
      "That's every one of your posts.",
    );
    expect(container.querySelector(".bb-bestie-year")?.className).toContain(
      "bb-bestie-year--sparse",
    );
    expect(container.querySelectorAll(".bb-bestie-year-tick")).toHaveLength(2);
    expect(container.querySelector(".bb-bestie-story")?.textContent).toBe(
      "First one this year: March 7.Rookie year, and you already found your guy.",
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  it("stands up for 150 together, a long name and an undated first", () => {
    const long = "Captain Insano The Magnificent";
    const him = mate(0, 150, { displayName: long, firstTogether: null });
    const second = mate(1, 80, { displayName: "Wolfeschlegelsteinhausen" });
    const third = mate(2, 1, { displayName: "A PAX" });
    const { container } = show(
      withCrew([him, second, third], [second, third, him]),
    );

    // the cards size each name to fit
    expect(
      card(long).querySelector<HTMLElement>(".bb-bestie-pick-name")?.style
        .fontSize,
    ).toBe("calc(var(--card) * 0.1)");
    fireEvent.click(card("A PAX"));
    tick(800);
    expect(verdict(container)).toBe(`It's ${long}.`);
    // set small enough to keep as much of it as will go on one line
    expect(
      container.querySelector<HTMLElement>(".bb-bestie-verdict-line")?.style
        .fontSize,
    ).toBe("calc(var(--bb-u) * 4.8)");
    tick(1300 + 450);

    const name = screen.getByRole("heading", { level: 2 });
    expect(name.textContent).toBe(long);
    expect(name.className).toContain("bb-bestie-name--s");
    expect(name.style.fontSize).toContain("* 6.2)");
    expect(container.querySelector(".bb-bestie-tally-num")?.textContent).toBe(
      "150",
    );
    expect(container.querySelectorAll(".bb-bestie-year-tick")).toHaveLength(
      150,
    );
    expect(container.querySelector(".bb-bestie-year")?.className).not.toContain(
      "bb-bestie-year--sparse",
    );
    // no date to give: the line is left out
    expect(container.querySelector(".bb-bestie-story")).toBeNull();
    const runner = screen.getAllByRole("listitem")[0];
    expect(runner?.querySelector("b")?.style.fontSize).toBe(
      "calc(var(--bb-u) * 3.3)",
    );
  });

  it("marks the days still to come in a year that is not over", () => {
    const data = viewFixture({ throughDate: "2025-06-30" });
    const { container } = show(data);
    fireEvent.click(card("Hammer"));
    tick(1300);

    const ahead = container.querySelector<HTMLElement>(".bb-bestie-year-ahead");
    expect(parseFloat(ahead?.style.left ?? "")).toBeCloseTo((181 / 365) * 100);
    expect(
      container.querySelectorAll(".bb-bestie-year-month--ahead"),
    ).toHaveLength(6);
    expect(
      screen.getByRole("img", { name: /^2025 so far, with a mark on each/ }),
    ).toBeDefined();
    expect(container.querySelectorAll(".bb-bestie-year-tick")).toHaveLength(
      new Set(data.crew.bestie?.days).size,
    );
  });

  it("says so plainly when he posted with nobody", () => {
    const { hold, container } = show(viewFixture({ crew: 0 }));
    tick(5000);
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      "Nobody yet.",
    );
    expect(cards()).toHaveLength(0);
    expect(container.querySelector(".bb-bestie-reveal")).toBeNull();
    expect(hold).not.toHaveBeenCalled();
  });

  it("throws confetti for a right guess and flies his face up from the card", () => {
    stubReducedMotion(false);
    const ctx = fakeCanvas();
    fakeLayout();
    const { hold, container } = show(viewFixture());

    fireEvent.click(card("Hammer"));
    tick(100);
    expect(ctx.fill.mock.calls.length).toBeGreaterThan(100);

    tick(1200);
    // the face starts where the card's was: 85px right, 375px down, smaller
    const face = container.querySelector<HTMLElement>(".bb-bestie-hero-face");
    expect(face?.style.transform).toMatch(
      /^translate\(55px, 375px\) scale\(0\.6666\d+\)$/,
    );
    expect(container.querySelector(".bb-bestie-reveal")?.className).toContain(
      "bb-bestie-reveal--fly",
    );
    expect(container.querySelector(".bb-bestie-hero")?.className).not.toContain(
      "bb-bestie-hero--pop",
    );
    tick(900);
    expect(face?.style.transform).toBe("");

    // the story stays held until the reveal has landed
    expect(hold.mock.calls).toEqual([[true]]);
    tick(1100);
    expect(hold.mock.calls).toEqual([[true], [false]]);
  });

  it("gives a wrong guess a few sparks when the ring closes instead", () => {
    stubReducedMotion(false);
    const ctx = fakeCanvas();
    fakeLayout();
    show(viewFixture());

    fireEvent.click(card("Chisel"));
    tick(800 + 1300);
    tick(1700);
    expect(ctx.fill).not.toHaveBeenCalled();
    tick(200);
    expect(ctx.fill.mock.calls.length).toBeGreaterThan(30);
  });

  it("keeps the paper in its box when less motion is asked for", () => {
    const ctx = fakeCanvas();
    fakeLayout();
    const { container } = show(viewFixture());
    fireEvent.click(card("Hammer"));
    tick(5000);
    expect(ctx.fill).not.toHaveBeenCalled();
    expect(
      container.querySelector<HTMLElement>(".bb-bestie-hero-face")?.style
        .transform,
    ).toBe("");
  });

  it("leaves nothing running when the story moves on mid-game", () => {
    stubReducedMotion(false);
    fakeCanvas();
    fakeLayout();
    const first = show(viewFixture());
    fireEvent.click(card("Hammer"));
    tick(200);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    first.unmount();
    expect(vi.getTimerCount()).toBe(0);

    // and mid-reveal, with the count, the flight and the sparks all going
    const second = show(viewFixture());
    fireEvent.click(card("Chisel"));
    tick(800 + 1300);
    tick(300);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    second.unmount();
    expect(vi.getTimerCount()).toBe(0);

    // and during the drum roll
    const third = show(viewFixture({ crew: 2 }));
    tick(700);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    third.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
