import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";

import type { Fetti } from "@/components/breakdown/scenes/finale/confetti";
import type { SunCanvas } from "@/components/breakdown/scenes/finale/sunrise";
import type { BreakdownView } from "@/lib/breakdown/view";
import { cardFacts, nameSize } from "@/components/breakdown/scenes/finale/card";
import {
  confettiBurst,
  drawFetti,
  stepFetti,
  throwFetti,
} from "@/components/breakdown/scenes/finale/confetti";
import { FinaleScene } from "@/components/breakdown/scenes/finale/finale-scene";
import {
  drawSunrise,
  sizeSunrise,
} from "@/components/breakdown/scenes/finale/sunrise";
import { buildTrophies } from "@/lib/breakdown/trophies";
import { viewFixture } from "../../lib/breakdown/year-fixture";
import { stubReducedMotion } from "./helpers";

// These tests play whole animations frame by frame on a faked clock, which is
// slow on a busy CI runner: give each test room.
vi.setConfig({ testTimeout: 30_000 });

vi.mock("next/link", () => ({
  default: ({
    href,
    className,
    children,
  }: {
    href: string;
    className?: string;
    children: React.ReactNode;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));

/** One post, ever, with nobody on record beside him. */
const ROOKIE = {
  every: 400,
  postsBefore: 0,
  leadEvery: 0,
  aos: 1,
  crew: 0,
} as const;

const show = (data: BreakdownView = viewFixture()) =>
  render(<FinaleScene data={data} advance={vi.fn()} hold={vi.fn()} />);

const card = () => screen.getByRole("article");
const stats = () =>
  within(card())
    .queryAllByRole("listitem")
    .map((item) => item.textContent);
const one = (selector: string): HTMLElement => {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`nothing matches ${selector}`);
  return el;
};

/** A canvas context that only remembers what was asked of it. */
function fakeContext() {
  const strokes: {
    style: string;
    cap: string;
    width: number;
    blur: number;
  }[] = [];
  const fills: { style: unknown; alpha: number }[] = [];
  const ctx = {
    strokeStyle: "",
    fillStyle: "" as unknown,
    lineWidth: 0,
    lineCap: "butt",
    shadowColor: "",
    shadowBlur: 0,
    globalAlpha: 1,
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    ellipse: vi.fn(),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    stroke: vi.fn(() =>
      strokes.push({
        style: ctx.strokeStyle,
        cap: ctx.lineCap,
        width: ctx.lineWidth,
        blur: ctx.shadowBlur,
      }),
    ),
    fill: vi.fn(() =>
      fills.push({ style: ctx.fillStyle, alpha: ctx.globalAlpha }),
    ),
  };
  return { ctx, strokes, fills };
}

const asContext = (ctx: unknown) => ctx as CanvasRenderingContext2D;

/** Have every canvas hand out this context (or none). */
const canvasGives = (ctx: unknown) =>
  vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockImplementation((() => ctx) as HTMLCanvasElement["getContext"]);

type Prop =
  | "clientWidth"
  | "clientHeight"
  | "scrollWidth"
  | "offsetWidth"
  | "offsetHeight";
type Size = number | ((el: HTMLElement) => number);
type Sizes = Record<string, Partial<Record<Prop, Size>>>;

/** jsdom lays nothing out: give the elements the scene measures a size. */
function layOut(sizes: Sizes) {
  const read = (prop: Prop) =>
    function (this: HTMLElement): number {
      for (const [selector, size] of Object.entries(sizes)) {
        if (!this.matches(selector)) continue;
        const value = size[prop];
        return typeof value === "function" ? value(this) : (value ?? 0);
      }
      return 0;
    };
  for (const prop of ["clientWidth", "clientHeight", "scrollWidth"] as const) {
    vi.spyOn(Element.prototype, prop, "get").mockImplementation(read(prop));
  }
  for (const prop of ["offsetWidth", "offsetHeight"] as const) {
    vi.spyOn(HTMLElement.prototype, prop, "get").mockImplementation(read(prop));
  }
}

const WRAP = "bb-finale-name--wrap";
/** Room for the name and the row under it, on a card 342 wide. */
const ROOM = 300;
/** Strokes in one drawing of a 365-day year: days, month marks, horizon. */
const FRAME = 365 + 11 + 1;
const SPARK = "rgb(246, 242, 234)";
const fontSize = (el: HTMLElement) => parseFloat(el.style.fontSize);

/**
 * A phone's stage: a slot 342 by 520, so a card 342 wide and a unit of
 * 3.42px. The name is as wide as its letters at the size it is set in, and
 * wraps to the room when it is allowed to.
 */
function phone(name: string, metaWidth: Size = 200): Sizes {
  const wide = (box: HTMLElement) => name.length * fontSize(box) * 0.42;
  return {
    ".bb-finale-slot": { clientWidth: 342, clientHeight: 520 },
    ".bb-finale-name": {
      clientWidth: ROOM,
      offsetHeight: (box) =>
        fontSize(box) *
        0.88 *
        (box.classList.contains(WRAP) ? Math.ceil(wide(box) / ROOM) : 1),
    },
    ".bb-finale-name span": {
      offsetWidth: (text) => {
        const box = text.parentElement;
        if (!box) return 0;
        return box.classList.contains(WRAP)
          ? Math.min(wide(box), ROOM)
          : wide(box);
      },
    },
    ".bb-finale-meta": { clientWidth: ROOM, scrollWidth: metaWidth },
    ".bb-finale-sun canvas": { offsetWidth: 300, offsetHeight: 150 },
    ".bb-finale-confetti": { clientWidth: 390, clientHeight: 732 },
  };
}

/** Where things sit on the screen, for what asks with a bounding box. */
function place(boxes: Record<string, [number, number, number, number]>) {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const found = Object.entries(boxes).find(([selector]) =>
        this.matches(selector),
      );
      const [left, top, width, height] = found?.[1] ?? [0, 0, 0, 0];
      return {
        left,
        top,
        width,
        height,
        right: left + width,
        bottom: top + height,
        x: left,
        y: top,
        toJSON: () => ({}),
      };
    },
  );
}

/** Give the browser something jsdom lacks, until the test is over. */
const lent: (() => void)[] = [];
function lend(target: object, name: string, value: unknown) {
  Object.defineProperty(target, name, { configurable: true, value });
  lent.push(() => Reflect.deleteProperty(target, name));
}

const click = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
    await Promise.resolve();
  });
};

beforeEach(() => {
  stubReducedMotion();
});

afterEach(() => {
  cleanup();
  for (const giveBack of lent.splice(0)) giveBack();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** How many trophies a year earned. */
const earned = (view: BreakdownView): number =>
  buildTrophies(view).filter((trophy) => trophy.earned).length;

describe("FinaleScene", () => {
  it("puts a whole year on the card", () => {
    show();

    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      "Your year, in one card",
    );
    expect(screen.getByText("That's a wrap")).toBeDefined();
    expect(within(card()).getByRole("heading", { level: 3 }).textContent).toBe(
      "Sandbag",
    );
    expect(within(card()).getByText("5th year").className).toBe(
      "bb-finale-tag",
    );
    expect(one(".bb-finale-posts").textContent).toBe("91Posts");
    expect(one(".bb-finale-meta").textContent).toBe(
      "Home AOThe DepotBestieHammer",
    );
    expect(stats()).toEqual([
      "11Qs",
      "73Hours",
      "4AOs",
      "46PAX met",
      "52Week streak",
      "4Trophies",
    ]);
    expect(one(".bb-finale-stats").dataset.n).toBe("6");
    expect(one(".bb-finale-dot").style.background).toBe("rgb(255, 122, 61)");
    expect(one(".bb-finale-band").textContent).toBe(
      "F3 Nation2025 Beatdown Breakdown",
    );
    expect(one(".bb-finale-foot").textContent).toBe(
      "F3 Nation · 2025Fitness · Fellowship · Faith",
    );
    expect(one(".bb-finale-sign").textContent).toBe("See you in the gloom.");
  });

  it("reads the card out as one sentence", () => {
    show();
    expect(card().getAttribute("aria-label")).toBe(
      "Sandbag's 2025, 91 posts, 11 Qs, 73 Hours, 4 AOs, 46 PAX met, a 52 week streak, 4 Trophies, home AO The Depot, bestie Hammer",
    );
  });

  it("deals a rookie with one post a rookie card", () => {
    show(viewFixture(ROOKIE));

    expect(within(card()).getByText("Rookie card").className).toContain(
      "bb-finale-tag--rookie",
    );
    expect(one(".bb-finale-posts").textContent).toBe("1Post");
    expect(one(".bb-finale-posts").className).toBe("bb-finale-posts");
    expect(one(".bb-finale-meta").textContent).toBe(
      "Home AOThe DepotFirst postJan 2",
    );
    // no Qs, nobody beside him on record, no streak
    expect(stats()).toEqual(["1Hour", "1AO"]);
    expect(card().getAttribute("aria-label")).toBe(
      "Sandbag's 2025, 1 post, 1 Hour, 1 AO, home AO The Depot",
    );
  });

  it("leaves the stats off altogether when there is none to show", () => {
    const view = viewFixture(ROOKIE);
    show({ ...view, totals: { ...view.totals, aos: 0, hours: 0 } });
    expect(document.querySelector(".bb-finale-stats")).toBeNull();
  });

  it("says nothing of Qs for a man who never led", () => {
    const view = viewFixture({ leadEvery: 0 });
    show(view);

    expect(stats()).toEqual([
      "73Hours",
      "4AOs",
      "46PAX met",
      "52Week streak",
      `${earned(view)}Trophies`,
    ]);
    expect(one(".bb-finale-stats").dataset.n).toBe("5");
    expect(card().getAttribute("aria-label")).not.toContain("Q");
  });

  it("sets a three-figure count a size smaller", () => {
    show(viewFixture({ every: 2 }));
    expect(one(".bb-finale-posts").textContent).toBe("182Posts");
    expect(one(".bb-finale-posts").className).toContain(
      "bb-finale-posts--long",
    );
  });

  it("gives him a way out that a tap on the stage can't mistake", () => {
    show();
    const out = screen.getByRole("link", { name: "Back to your profile" });
    expect(out.getAttribute("href")).toBe("/profile");
    expect(screen.getByRole("button", { name: "Share" }).tagName).toBe(
      "BUTTON",
    );
  });

  it("copes with no canvas at all", () => {
    layOut(phone("Sandbag"));
    canvasGives(null);
    expect(() => show()).not.toThrow();
    expect(one(".bb-finale-rig").style.width).toBe("342px");
  });

  describe("laid out", () => {
    it("sizes the card to the slot and draws the finished sunrise", () => {
      layOut(phone("Sandbag"));
      const { ctx, strokes, fills } = fakeContext();
      canvasGives(ctx);
      show();

      const rig = one(".bb-finale-rig");
      expect(rig.style.width).toBe("342px");
      expect(rig.style.height).toBe("496px");
      expect(rig.style.getPropertyValue("--bb-finale-c")).toBe("3.42px");
      expect(one(".bb-finale-scene").className).not.toContain("--tight");
      // drawn three times as dense as the page, so thin rays stay crisp
      expect(one(".bb-finale-sun canvas")).toHaveProperty("width", 900);
      expect(one(".bb-finale-sun canvas")).toHaveProperty("height", 450);

      // The last drawing is the whole year: a ray for each of his 91 posts
      // in its AO's colour, and a spark on each of the 11 he led
      const last = strokes.slice(-FRAME);
      expect(strokes).toHaveLength(FRAME * 2);
      expect(last.filter((each) => each.style.startsWith("#"))).toHaveLength(
        91,
      );
      expect(last.some((each) => each.style === "#ff7a3d")).toBe(true);
      expect(fills.filter((each) => each.style === SPARK)).toHaveLength(11);
    });

    it("gives up the heading when the card needs the room", () => {
      layOut({
        ...phone("Sandbag"),
        ".bb-finale-slot": { clientWidth: 342, clientHeight: 400 },
      });
      canvasGives(fakeContext().ctx);
      show();

      expect(one(".bb-finale-scene").className).toContain(
        "bb-finale-scene--tight",
      );
      expect(one(".bb-finale-rig").style.width).toBe("275px");
      expect(one(".bb-finale-rig").style.height).toBe("399px");
    });

    it("sets a short name as big as the card allows", () => {
      layOut(phone("Sandbag"));
      canvasGives(fakeContext().ctx);
      show();
      expect(one(".bb-finale-name").style.fontSize).toBe("71.8px");
      expect(one(".bb-finale-name").className).toBe("bb-finale-name");
    });

    it("shrinks one long word to fit on its line", () => {
      const name = "Supercalifragilistic";
      layOut(phone(name));
      canvasGives(fakeContext().ctx);
      show(viewFixture({ f3Name: name }));

      const box = one(".bb-finale-name");
      expect(box.className).toBe("bb-finale-name");
      expect(fontSize(box)).toBeCloseTo(35.7, 1);
      expect(name.length * fontSize(box) * 0.42).toBeLessThanOrEqual(ROOM);
    });

    it("wraps a long name of several words onto two lines", () => {
      const name = "Captain Underpants the Magnificent";
      layOut(phone(name));
      canvasGives(fakeContext().ctx);
      show(viewFixture({ f3Name: name }));

      const box = one(".bb-finale-name");
      expect(box.className).toContain(WRAP);
      expect(fontSize(box)).toBeCloseTo(11.5 * 3.42, 2);
    });

    it("keeps shrinking a name that would run past two lines", () => {
      const name =
        "Captain Underpants the Magnificent of the Order of the Kettlebell";
      layOut(phone(name));
      canvasGives(fakeContext().ctx);
      show(viewFixture({ f3Name: name }));

      const box = one(".bb-finale-name");
      expect(box.className).toContain(WRAP);
      expect(fontSize(box)).toBeLessThan(11.5 * 3.42);
      expect(box.offsetHeight).toBeLessThanOrEqual(fontSize(box) * 2.2);
    });

    /** The row under the name, as wide as its type and what is left in it. */
    const meta =
      (full: number, brief = full): Size =>
      (el) =>
        (el.classList.contains("bb-finale-meta--brief") ? brief : full) *
        Number(el.style.getPropertyValue("--bb-finale-m") || 1);

    it("sets the row under the name smaller when it is a little long", () => {
      layOut(phone("Sandbag", meta(330)));
      canvasGives(fakeContext().ctx);
      show();

      const row = one(".bb-finale-meta");
      expect(row.className).toBe("bb-finale-meta");
      expect(row.style.getPropertyValue("--bb-finale-m")).toBe("0.895");
      expect(row.scrollWidth).toBeLessThanOrEqual(ROOM);
    });

    it("drops the first post from a row that is still too long", () => {
      layOut(phone("Sandbag", meta(500, 380)));
      canvasGives(fakeContext().ctx);
      show(viewFixture({ postsBefore: 0 }));

      const row = one(".bb-finale-meta");
      expect(row.className).toBe("bb-finale-meta bb-finale-meta--brief");
      expect(row.scrollWidth).toBeLessThanOrEqual(ROOM);
    });

    it("cuts the AO's name short only as a last resort", () => {
      layOut(phone("Sandbag", meta(900)));
      canvasGives(fakeContext().ctx);
      show();

      const row = one(".bb-finale-meta");
      expect(row.className).toContain("bb-finale-meta--squeezed");
      expect(row.style.getPropertyValue("--bb-finale-m")).toBe("0.700");
    });

    it("fits the name again once its typeface has arrived", async () => {
      layOut(phone("Sandbag"));
      const get = canvasGives(fakeContext().ctx);
      lend(document, "fonts", { ready: Promise.resolve() });
      show();
      expect(get).toHaveBeenCalledTimes(1);

      await act(async () => {
        await Promise.resolve();
      });
      expect(get).toHaveBeenCalledTimes(2);
    });

    it("leaves a typeface that arrives too late alone", async () => {
      layOut(phone("Sandbag"));
      const get = canvasGives(fakeContext().ctx);
      lend(document, "fonts", { ready: Promise.resolve() });
      const { unmount } = show();
      unmount();

      await act(async () => {
        await Promise.resolve();
      });
      expect(get).toHaveBeenCalledTimes(1);
    });

    it("lays the card out again when the stage changes size", () => {
      const watching: (() => void)[] = [];
      const disconnect = vi.fn();
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(onResize: () => void) {
            watching.push(onResize);
          }
          observe = vi.fn();
          disconnect = disconnect;
        },
      );
      const slot = { clientWidth: 342, clientHeight: 520 };
      layOut({ ...phone("Sandbag"), ".bb-finale-slot": slot });
      const get = canvasGives(fakeContext().ctx);
      const { unmount } = show();
      expect(watching).toHaveLength(1);

      // the same size again: nothing to do
      watching[0]?.();
      expect(get).toHaveBeenCalledTimes(1);

      slot.clientWidth = 300;
      watching[0]?.();
      expect(one(".bb-finale-rig").style.width).toBe("300px");
      expect(get).toHaveBeenCalledTimes(2);

      unmount();
      expect(disconnect).toHaveBeenCalledTimes(1);
    });
  });

  describe("in motion", () => {
    beforeEach(() => {
      stubReducedMotion(false);
      vi.useFakeTimers();
    });

    it("fills the sunrise in once the card is face up, then throws confetti", () => {
      layOut(phone("Sandbag"));
      place({
        ".bb-finale-confetti": [0, 0, 390, 732],
        ".bb-finale-slot": [24, 100, 342, 520],
      });
      const { ctx, strokes, fills } = fakeContext();
      canvasGives(ctx);
      show();

      // dealt face down: the year's ticks, and not a ray lit
      const lit = () => strokes.filter((each) => each.style.startsWith("#"));
      expect(strokes).toHaveLength(FRAME);
      expect(lit()).toHaveLength(0);

      act(() => {
        vi.advanceTimersByTime(1300);
      });
      expect(lit()).toHaveLength(0);
      expect(ctx.ellipse).not.toHaveBeenCalled();

      // part of the way round, and the paper is in the air
      act(() => {
        vi.advanceTimersByTime(900);
      });
      expect(lit().length).toBeGreaterThan(0);
      expect(ctx.ellipse).toHaveBeenCalled();

      // settled: the last drawing has all 91, and the paper has gone
      act(() => {
        vi.advanceTimersByTime(6000);
      });
      const last = strokes.slice(-FRAME);
      expect(last.filter((each) => each.style.startsWith("#"))).toHaveLength(
        91,
      );
      expect(
        fills.filter((each) => each.style === SPARK).length,
      ).toBeGreaterThanOrEqual(11);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("throws no confetti when the stage has no height yet", () => {
      layOut(phone("Sandbag"));
      const { ctx } = fakeContext();
      canvasGives(ctx);
      show();

      act(() => {
        vi.advanceTimersByTime(8000);
      });
      expect(ctx.ellipse).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("leans the card toward a mouse, and lets go when it leaves", () => {
      place({ ".bb-finale-rig": [24, 100, 342, 496] });
      show();
      const rig = one(".bb-finale-rig");
      const tilt = one(".bb-finale-tilt");

      fireEvent.pointerMove(rig, {
        pointerType: "touch",
        clientX: 366,
        clientY: 100,
      });
      expect(tilt.style.transform).toBe("");

      fireEvent.pointerMove(rig, {
        pointerType: "mouse",
        clientX: 366,
        clientY: 100,
      });
      expect(tilt.style.transform).toBe("rotateY(4.50deg) rotateX(3.50deg)");

      fireEvent.pointerLeave(rig);
      expect(tilt.style.transform).toBe("");
    });

    it("stays level under a mouse before the card has a size", () => {
      show();
      fireEvent.pointerMove(one(".bb-finale-rig"), {
        pointerType: "mouse",
        clientX: 200,
        clientY: 200,
      });
      expect(one(".bb-finale-tilt").style.transform).toBe("");
    });

    it("leaves nothing running when the story moves on", () => {
      layOut(phone("Sandbag"));
      place({
        ".bb-finale-confetti": [0, 0, 390, 732],
        ".bb-finale-slot": [24, 100, 342, 520],
      });
      canvasGives(fakeContext().ctx);
      const { unmount } = show();
      expect(vi.getTimerCount()).toBeGreaterThan(0);

      // with the sunrise half drawn and the confetti falling
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(vi.getTimerCount()).toBeGreaterThan(0);

      unmount();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("cleans up after both of Strict Mode's runs", () => {
      const { unmount } = render(
        <StrictMode>
          <FinaleScene data={viewFixture()} advance={vi.fn()} hold={vi.fn()} />
        </StrictMode>,
      );
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("sharing", () => {
    const toast = () => screen.getByRole("status").textContent;

    it("hands the link to the share sheet where there is one", async () => {
      const share = vi.fn(() => Promise.resolve());
      const writeText = vi.fn(() => Promise.resolve());
      lend(navigator, "share", share);
      lend(navigator, "clipboard", { writeText });
      show();

      await click("Share");

      expect(share).toHaveBeenCalledWith({
        title: "Sandbag's 2025 Beatdown Breakdown",
        text: "Sandbag's 2025 in the gloom: 91 posts, 11 Qs, 73 Hours, 4 AOs.",
        url: window.location.href,
      });
      expect(writeText).not.toHaveBeenCalled();
      expect(toast()).toBe("");
    });

    it("says nothing when he closes the share sheet", async () => {
      const closed = Object.assign(new Error("closed"), { name: "AbortError" });
      const writeText = vi.fn(() => Promise.resolve());
      lend(
        navigator,
        "share",
        vi.fn(() => Promise.reject(closed)),
      );
      lend(navigator, "clipboard", { writeText });
      show();

      await click("Share");

      expect(writeText).not.toHaveBeenCalled();
      expect(toast()).toBe("");
    });

    it("copies the link when the share sheet won't open", async () => {
      const writeText = vi.fn(() => Promise.resolve());
      lend(
        navigator,
        "share",
        vi.fn(() => Promise.reject(new Error("not allowed"))),
      );
      lend(navigator, "clipboard", { writeText });
      show();

      await click("Share");

      expect(writeText).toHaveBeenCalledWith(window.location.href);
      expect(toast()).toBe("Link copied");
    });

    it("copies the link without a share sheet, and says so for a while", async () => {
      vi.useFakeTimers();
      const writeText = vi.fn(() => Promise.resolve());
      lend(navigator, "clipboard", { writeText });
      show();
      expect(toast()).toBe("");

      await click("Share");
      expect(writeText).toHaveBeenCalledWith(window.location.href);
      expect(toast()).toBe("Link copied");
      expect(one(".bb-finale-toast-chip").className).toBe(
        "bb-finale-toast-chip",
      );

      act(() => {
        vi.advanceTimersByTime(3500);
      });
      expect(toast()).toBe("Link copied");
      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(toast()).toBe("");
      expect(vi.getTimerCount()).toBe(0);
    });

    it("says so quietly when the link can't be copied", async () => {
      lend(navigator, "clipboard", {
        writeText: vi.fn(() => Promise.reject(new Error("denied"))),
      });
      show();

      await click("Share");

      expect(toast()).toBe("Couldn't copy the link");
      expect(one(".bb-finale-toast-chip").className).toContain(
        "bb-finale-toast-chip--bad",
      );
    });

    it("says so where there is no clipboard either", async () => {
      show();
      await click("Share");
      expect(toast()).toBe("Couldn't copy the link");
    });

    it("takes its toast with it when the story moves on", async () => {
      vi.useFakeTimers();
      lend(navigator, "clipboard", {
        writeText: vi.fn(() => Promise.resolve()),
      });
      const { unmount } = show();
      await click("Share");
      expect(vi.getTimerCount()).toBe(1);

      unmount();
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});

describe("a year that is not over, on the card", () => {
  it("says 'so far' in the heading, the summary and the share text", () => {
    const june = viewFixture({ throughDate: "2025-06-30" });
    show(june);

    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      "Your year so far, in one card",
    );
    expect(screen.getByText("The story so far")).toBeDefined();
    expect(screen.queryByText("That's a wrap")).toBeNull();
    const facts = cardFacts(june);
    expect(facts.summary).toMatch(/^Sandbag's 2025 so far, 45 posts, /);
    expect(facts.shareText).toMatch(
      /^Sandbag's 2025 so far in the gloom: 45 posts/,
    );
  });

  it("says nothing of the kind once the year is over", () => {
    const facts = cardFacts(viewFixture());

    expect(facts.summary).toMatch(/^Sandbag's 2025, 91 posts, /);
    expect(facts.shareText).toMatch(/^Sandbag's 2025 in the gloom: 91 posts/);
    expect(`${facts.summary} ${facts.shareText}`).not.toContain("so far");
  });
});

describe("cardFacts", () => {
  it("names the bestie the rest of the story does, and only a clear one", () => {
    const view = viewFixture();
    const { bestie } = view.crew;
    if (!bestie) throw new Error("the fixture has a crew");
    const withCrew = (crew: Partial<typeof view.crew>) =>
      cardFacts({ ...view, crew: { ...view.crew, ...crew } });

    expect(view.crew.bestieClear).toBe(true);
    expect(cardFacts(view).bestie).toBe("Hammer");
    expect(
      withCrew({ bestie: { ...bestie, displayName: "Anvil" } }).bestie,
    ).toBe("Anvil");
    // a tie for first is a coin toss
    expect(withCrew({ bestieClear: false }).bestie).toBeNull();
    expect(withCrew({ bestie: null, bestieClear: false }).bestie).toBeNull();
    expect(cardFacts(viewFixture({ crew: 0 })).bestie).toBeNull();
  });

  it("counts a streak from two weeks, and one of anything in the singular", () => {
    const view = viewFixture({ every: 30, leadEvery: 13 });
    expect(view.streak.weeks).toBe(1);
    expect(
      cardFacts(view).stats.map((stat) => `${stat.value} ${stat.label}`),
    ).toEqual([
      "1 Q",
      "10 Hours",
      "4 AOs",
      "46 PAX met",
      `${earned(view)} Trophies`,
    ]);
    expect(
      cardFacts({ ...view, totals: { ...view.totals, hours: 1 } }).stats[1],
    ).toEqual({ value: "1", label: "Hour", said: "1 Hour" });
  });

  it("says which year of his it was, and when a rookie first posted", () => {
    const view = viewFixture();
    expect(cardFacts({ ...view, yearsIn: 2 }).badge).toBe("2nd year");
    expect(cardFacts({ ...view, yearsIn: 1 }).badge).toBeNull();

    const rookie = viewFixture({ postsBefore: 0 });
    expect(cardFacts(rookie).debut).toBe("Jan 2");
    expect(cardFacts({ ...rookie, firstPostEver: null }).debut).toBeNull();
    expect(cardFacts({ ...rookie, firstPostEver: "soon" }).debut).toBeNull();
  });

  it("writes thousands with a comma", () => {
    const view = viewFixture();
    const facts = cardFacts({
      ...view,
      totals: { ...view.totals, posts: 1000, paxMet: 1204 },
    });
    expect(facts.posts).toBe("1,000");
    expect(facts.postsDigits).toBe(4);
    expect(facts.stats.find((stat) => stat.label === "PAX met")).toEqual({
      value: "1,204",
      label: "PAX met",
      said: "1,204 PAX met",
    });
  });

  it("counts the trophies he earned, and leaves the cell out at none", () => {
    const view = viewFixture();
    expect(earned(view)).toBe(4);
    expect(cardFacts(view).stats.at(-1)).toEqual({
      value: "4",
      label: "Trophies",
      said: "4 Trophies",
    });

    // One post and nothing else: no trophy, so no cell
    const bare = viewFixture({
      throughDate: "2025-01-02",
      leadEvery: 0,
      aos: 1,
      crew: 0,
      postsBefore: 0,
    });
    expect(earned(bare)).toBe(0);
    expect(cardFacts(bare).stats.map((stat) => stat.label)).not.toContain(
      "Trophies",
    );
  });
});

describe("nameSize", () => {
  it("sets a name that fits at full size", () => {
    expect(nameSize(300, 200, 72, 39, false)).toEqual({
      size: 72,
      wrap: false,
    });
  });

  it("shrinks a single word, however long, to the room", () => {
    expect(nameSize(300, 900, 72, 39, false)).toEqual({
      size: 24,
      wrap: false,
    });
  });

  it("shrinks several words a little, then wraps them", () => {
    expect(nameSize(300, 400, 72, 39, true)).toEqual({ size: 54, wrap: false });
    expect(nameSize(300, 900, 72, 39, true)).toEqual({ size: 39, wrap: true });
  });
});

describe("the sunrise", () => {
  const sunOf = (ctx: unknown): SunCanvas => ({
    ctx: asContext(ctx),
    width: 300,
    height: 150,
    density: 3,
  });

  it("has nothing to size before the canvas is laid out", () => {
    expect(sizeSunrise(document.createElement("canvas"))).toBeNull();
  });

  it("sizes the canvas for thin rays, or says there is no context", () => {
    layOut({ canvas: { offsetWidth: 300, offsetHeight: 150 } });
    const canvas = document.createElement("canvas");

    canvasGives(null);
    expect(sizeSunrise(canvas)).toBeNull();

    const { ctx } = fakeContext();
    canvasGives(ctx);
    expect(sizeSunrise(canvas)).toEqual({
      ctx,
      width: 300,
      height: 150,
      density: 3,
    });
    expect(canvas.width).toBe(900);
    expect(canvas.height).toBe(450);
  });

  it("draws nothing without a card to scale to", () => {
    const { ctx } = fakeContext();
    drawSunrise(sunOf(ctx), 0, viewFixture().days, 91, 1);
    drawSunrise(sunOf(ctx), 3.42, [], 0, 1);
    expect(ctx.clearRect).not.toHaveBeenCalled();
  });

  it("draws a busy year as fine rays, a spark on each he led", () => {
    const view = viewFixture();
    const { ctx, strokes, fills } = fakeContext();
    drawSunrise(sunOf(ctx), 3.42, view.days, view.totals.posts, 1);

    const rays = strokes.filter((each) => each.style.startsWith("#"));
    expect(rays).toHaveLength(91);
    expect(new Set(rays.map((each) => each.style))).toEqual(
      new Set(view.aos.map((ao) => ao.color)),
    );
    expect(rays.every((each) => each.cap === "butt" && each.blur === 0)).toBe(
      true,
    );
    // the glow behind his number, then the sparks
    expect(fills).toHaveLength(1 + 11);
    expect(strokes).toHaveLength(FRAME);
  });

  it("starts with every day a tick and lights them from January", () => {
    const view = viewFixture();
    const { ctx, strokes, fills } = fakeContext();
    drawSunrise(sunOf(ctx), 3.42, view.days, view.totals.posts, 0);
    expect(strokes.filter((each) => each.style.startsWith("#"))).toHaveLength(
      0,
    );
    expect(strokes).toHaveLength(FRAME);
    expect(fills).toHaveLength(1);

    const half = fakeContext();
    drawSunrise(sunOf(half.ctx), 3.42, view.days, view.totals.posts, 0.5);
    const lit = half.strokes.filter((each) => each.style.startsWith("#"));
    expect(lit.length).toBeGreaterThan(30);
    expect(lit.length).toBeLessThan(60);
  });

  it("draws a handful of posts as glowing sunbeams", () => {
    const view = viewFixture({ every: 30, leadEvery: 0 });
    const { ctx, strokes, fills } = fakeContext();
    drawSunrise(sunOf(ctx), 3.42, view.days, view.totals.posts, 1);

    const rays = strokes.filter((each) => each.style.startsWith("#"));
    const ticks = strokes.filter((each) => each.style.includes("0.22"));
    expect(rays).toHaveLength(13);
    expect(rays.every((each) => each.cap === "round" && each.blur > 0)).toBe(
      true,
    );
    expect(rays[0]?.width).toBeGreaterThan((ticks[0]?.width ?? 0) * 3);
    // nobody led: only the glow is filled
    expect(fills).toHaveLength(1);
    expect(ctx.shadowBlur).toBe(0);
  });

  it("draws the days still to come fainter", () => {
    const view = viewFixture({ throughDate: "2025-06-30" });
    const { ctx, strokes } = fakeContext();
    drawSunrise(sunOf(ctx), 3.42, view.days, view.totals.posts, 1);
    expect(strokes.filter((each) => each.style.includes("0.09"))).toHaveLength(
      184,
    );
  });
});

describe("the confetti", () => {
  const middle = () => 0.5;
  const thrown = (): Fetti[] =>
    throwFetti(
      { x: 100, y: 200, count: 6, angle: 90, spread: 60, velocity: 40 },
      middle,
    );

  it("throws a handful from one point, in the stage's colours", () => {
    const pieces = thrown();
    expect(pieces).toHaveLength(6);
    expect(pieces.every((piece) => piece.x === 100 && piece.y === 200)).toBe(
      true,
    );
    expect(pieces.map((piece) => piece.color)).toEqual([
      "#ff7a3d",
      "#ffb347",
      "#f2c14e",
      "#d9481c",
      "#f6f2ea",
      "#ff7a3d",
    ]);
    // dead centre of the spread, at the speed it was thrown
    expect(pieces[0]?.angle).toBeCloseTo(-Math.PI / 2);
    expect(pieces[0]?.velocity).toBe(40);
  });

  it("throws with the roll of the dice when given none", () => {
    const pieces = throwFetti({
      x: 0,
      y: 0,
      count: 40,
      angle: 90,
      spread: 60,
      velocity: 40,
    });
    expect(new Set(pieces.map((piece) => piece.velocity)).size).toBeGreaterThan(
      1,
    );
    expect(
      pieces.every((piece) => piece.velocity >= 20 && piece.velocity <= 60),
    ).toBe(true);
  });

  it("sends a piece up fast, slows it, and lets it fall", () => {
    const [piece] = thrown();
    if (!piece) throw new Error("nothing thrown");

    expect(stepFetti(piece, middle)).toBe(true);
    expect(piece.y).toBeCloseTo(200 - 40 + 3.15);
    expect(piece.x).toBeCloseTo(100);
    expect(piece.velocity).toBeCloseTo(36);
    expect(piece.age).toBe(1);

    for (let i = 0; i < 100; i++) stepFetti(piece, middle);
    // spent its throw: by now it only falls
    const before = piece.y;
    stepFetti(piece, middle);
    expect(piece.y - before).toBeCloseTo(3.15, 1);

    let alive = true;
    while (alive) alive = stepFetti(piece, middle);
    expect(piece.age).toBe(210);
    expect(stepFetti(piece)).toBe(false);
  });

  it("draws round pieces as ovals and the rest as slivers, fading", () => {
    const { ctx, fills } = fakeContext();
    const [round, square] = thrown();
    if (!round || !square) throw new Error("nothing thrown");
    round.round = true;
    square.round = false;
    square.age = 105;

    drawFetti(asContext(ctx), round);
    expect(ctx.ellipse).toHaveBeenCalledTimes(1);
    expect(ctx.lineTo).not.toHaveBeenCalled();
    drawFetti(asContext(ctx), square);
    expect(ctx.ellipse).toHaveBeenCalledTimes(1);
    expect(ctx.lineTo).toHaveBeenCalledTimes(3);
    expect(fills).toEqual([
      { style: "#ff7a3d", alpha: 1 },
      { style: "#ffb347", alpha: 0.5 },
    ]);
  });

  it("does nothing on a canvas with no context", () => {
    canvasGives(null);
    const stop = confettiBurst(document.createElement("canvas"), {
      x: 0,
      y: 0,
    });
    expect(() => stop()).not.toThrow();
  });

  it("bursts, falls, and stops itself with a clean canvas", () => {
    vi.useFakeTimers();
    layOut({ canvas: { clientWidth: 390, clientHeight: 732 } });
    const { ctx, fills } = fakeContext();
    canvasGives(ctx);

    confettiBurst(document.createElement("canvas"), { x: 195, y: 300 });
    vi.advanceTimersByTime(100);
    expect(fills.length).toBeGreaterThanOrEqual(46 + 46 + 26);
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(5000);
    expect(vi.getTimerCount()).toBe(0);
    expect(ctx.globalAlpha).toBe(1);
    const drawn = fills.length;
    vi.advanceTimersByTime(1000);
    expect(fills).toHaveLength(drawn);
  });

  it("can be stopped mid-air", () => {
    vi.useFakeTimers();
    layOut({ canvas: { clientWidth: 390, clientHeight: 732 } });
    const { ctx } = fakeContext();
    canvasGives(ctx);

    const stop = confettiBurst(document.createElement("canvas"), {
      x: 195,
      y: 300,
    });
    vi.advanceTimersByTime(100);
    const cleared = ctx.clearRect.mock.calls.length;
    stop();
    expect(vi.getTimerCount()).toBe(0);
    expect(ctx.clearRect).toHaveBeenCalledTimes(cleared + 1);
  });
});
