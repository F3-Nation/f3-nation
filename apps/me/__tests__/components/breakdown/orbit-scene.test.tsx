import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";

import type { DustView } from "@/components/breakdown/scenes/orbit/orbit-system";
import type { BreakdownView, ViewCrewMate } from "@/lib/breakdown/view";
import { OrbitScene } from "@/components/breakdown/scenes/orbit/orbit-scene";
import {
  distribute,
  drawDust,
  orbitDust,
  orbitSystem,
  seeded,
} from "@/components/breakdown/scenes/orbit/orbit-system";
import { viewFixture } from "../../lib/breakdown/year-fixture";
import { stubReducedMotion } from "./helpers";

// These tests play whole animations frame by frame on a faked clock, which is
// slow on a busy CI runner: give each test room.
vi.setConfig({ testTimeout: 30_000 });

const mates = (n: number): ViewCrewMate[] =>
  Array.from({ length: n }, (_, i) => ({
    key: `user-${i}`,
    displayName: `Man ${i}`,
    photoUrl: null,
    together: 40 - i,
    share: 50 - i,
    days: [],
    firstTogether: null,
  }));

/** The same year with a tie for first: no one man to hold back. */
const tied = (data: BreakdownView): BreakdownView => ({
  ...data,
  crew: { ...data.crew, bestieClear: false },
});

const NOT_NAMED = "A man you posted with more than anyone. Not named yet.";

const show = (data: BreakdownView) =>
  render(<OrbitScene data={data} advance={vi.fn()} hold={vi.fn()} />);

const faces = () =>
  within(
    screen.getByRole("group", { name: "The men you posted with most" }),
  ).queryAllByRole("button");

/** A canvas context that only remembers what was asked of it. */
function fakeContext() {
  const alphas: number[] = [];
  const ctx = {
    globalAlpha: 1,
    fillStyle: "",
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(() => alphas.push(ctx.globalAlpha)),
    setTransform: vi.fn(),
  };
  return { ctx, alphas };
}

const viewOf = (ctx: unknown): DustView => ({
  ctx: ctx as CanvasRenderingContext2D,
  w: 400,
  h: 800,
  d: 400,
  cx: 200,
  cy: 400,
  dimAbove: 80,
  dimBelow: 640,
});

beforeEach(() => stubReducedMotion());

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("distribute", () => {
  it("shares faces over the orbits by what each holds", () => {
    expect(distribute(3, [5])).toEqual([3]);
    expect(distribute(6, [4, 7])).toEqual([2, 4]);
    expect(distribute(10, [4, 7])).toEqual([4, 6]);
    expect(distribute(12, [4, 5, 7])).toEqual([3, 4, 5]);
    expect(distribute(16, [4, 5, 7])).toEqual([4, 5, 7]);
  });

  it("never fills an orbit past what it holds", () => {
    for (let n = 0; n <= 11; n++) {
      const [inner = 0, outer = 0] = distribute(n, [4, 7]);
      expect(inner + outer).toBe(n);
      expect(inner).toBeLessThanOrEqual(4);
      expect(outer).toBeLessThanOrEqual(7);
    }
  });
});

describe("seeded", () => {
  it("gives the same numbers for the same text, between 0 and 1", () => {
    const a = seeded("Sandbag:2025");
    const b = seeded("Sandbag:2025");
    const other = seeded("Sandbag:2026");
    const first = [a(), a(), a()];
    expect([b(), b(), b()]).toEqual(first);
    expect([other(), other(), other()]).not.toEqual(first);
    for (const value of first) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });
});

describe("orbitSystem", () => {
  it("puts three men on one orbit, evenly spaced, all named", () => {
    const system = orbitSystem(mates(3));
    expect(system.shown).toBe(3);
    expect(system.sun).toBe(0.3);
    expect(system.rings).toHaveLength(1);
    const [ring] = system.rings;
    expect(ring?.back).toBe(false);
    expect(ring?.bodies.map((body) => body.angle)).toEqual([-58, 62, 182]);
    expect(ring?.bodies.map((body) => body.delay)).toEqual([450, 580, 710]);
    expect(ring?.bodies.every((body) => body.label)).toBe(true);
  });

  it("puts ten men on two orbits, the men he saw most closest", () => {
    const top = mates(10);
    const system = orbitSystem(top);
    expect(system.shown).toBe(10);
    expect(system.rings.map((ring) => ring.bodies.length)).toEqual([4, 6]);
    expect(system.rings.map((ring) => ring.back)).toEqual([false, true]);
    expect(system.rings.map((ring) => ring.dur)).toEqual(["84s", "120s"]);
    // closer orbits sit above the ones outside them
    expect(system.rings.map((ring) => ring.z)).toEqual([4, 3]);
    expect(
      system.rings.flatMap((ring) => ring.bodies.map((body) => body.key)),
    ).toEqual(top.map((mate) => mate.key));
    expect(system.rings[0]?.r).toBeLessThan(system.rings[1]?.r ?? 0);
  });

  it("puts sixteen men on three orbits, only the closest named", () => {
    const top = mates(16);
    const system = orbitSystem(top);
    expect(system.shown).toBe(16);
    expect(system.secret).toBe(false);
    expect(system.sun).toBe(0.19);
    expect(system.rings.map((ring) => ring.bodies.length)).toEqual([4, 5, 7]);
    expect(system.rings.map((ring) => ring.back)).toEqual([false, true, false]);
    expect(system.rings.map((ring) => ring.dur)).toEqual([
      "84s",
      "120s",
      "164s",
    ]);
    expect(system.rings.map((ring) => ring.bodies[0]?.label)).toEqual([
      true,
      false,
      false,
    ]);
    expect(
      system.rings.flatMap((ring) => ring.bodies.map((body) => body.key)),
    ).toEqual(top.map((mate) => mate.key));
    // the last man lands 1.5s after he sets off
    expect(system.landed).toBe(450 + 15 * 130 + 1500);
    // the outermost faces stay inside the system
    const outer = system.rings[2];
    expect((outer?.r ?? 1) + (outer?.size ?? 1) / 2).toBeLessThanOrEqual(0.5);
  });

  it("leaves men past sixteen to the sparks", () => {
    const system = orbitSystem(mates(20));
    expect(system.shown).toBe(16);
    expect(system.rings.map((ring) => ring.bodies.length)).toEqual([4, 5, 7]);
  });

  it("holds one man back on a secret orbit inside the others", () => {
    const top = mates(16);
    const system = orbitSystem(top, top[0]);
    expect(system.secret).toBe(true);
    // fifteen faces and the one held back
    expect(system.shown).toBe(16);
    expect(system.sun).toBe(0.15);
    expect(system.rings.map((ring) => ring.key)).toEqual([
      "ring-0",
      "ring-1",
      "ring-2",
      "mystery",
    ]);
    expect(system.rings.map((ring) => ring.bodies.length)).toEqual([
      4, 5, 6, 1,
    ]);
    expect(
      system.rings.flatMap((ring) => ring.bodies.map((body) => body.key)),
    ).toEqual([...top.slice(1).map((mate) => mate.key), "?"]);
    // the secret orbit turns clockwise, and the men's first against it
    expect(system.rings.map((ring) => ring.back)).toEqual([
      true,
      false,
      true,
      false,
    ]);

    expect(system.landed).toBe(450 + 14 * 130 + 1500);
    const mystery = system.rings[3];
    expect(mystery).toMatchObject({ mystery: true, dur: "26s", z: 1 });
    expect(mystery?.r).toBeLessThan(system.rings[0]?.r ?? 0);
    // he shows half a second before the last face lands, started far
    // enough back to have turned to 60 degrees by then
    expect(mystery?.bodies[0]).toEqual({
      key: "?",
      mate: null,
      mystery: true,
      angle: 15,
      delay: 3270,
      label: false,
      aria: NOT_NAMED,
    });
  });

  it("picks the secret system by the men left to show", () => {
    const four = mates(4);
    const small = orbitSystem(four, four[0]);
    expect(small.sun).toBe(0.23);
    expect(small.rings.map((ring) => ring.bodies.length)).toEqual([3, 1]);

    const ten = mates(10);
    const middle = orbitSystem(ten, ten[0]);
    expect(middle.sun).toBe(0.165);
    expect(middle.rings.map((ring) => ring.bodies.length)).toEqual([3, 6, 1]);
    // both orbits of men are named; the secret one is not
    expect(middle.rings.map((ring) => ring.bodies[0]?.label)).toEqual([
      true,
      true,
      false,
    ]);

    // a man held back who is alone still gets his orbit
    const [only] = mates(1);
    const alone = orbitSystem(only ? [only] : [], only);
    expect(alone.rings.map((ring) => ring.key)).toEqual(["mystery"]);
    expect(alone.shown).toBe(1);
  });

  it("copes with one man and with none", () => {
    expect(orbitSystem([])).toEqual({
      sun: 0.3,
      rings: [],
      shown: 0,
      secret: false,
      landed: 1950,
    });
    const alone = orbitSystem(mates(1));
    expect(alone.rings).toHaveLength(1);
    expect(alone.rings[0]?.bodies).toHaveLength(1);
  });

  it("says how many beatdowns each man shared", () => {
    const [many, once] = mates(2);
    const system = orbitSystem([
      { ...many!, together: 1200 },
      { ...once!, together: 1 },
    ]);
    expect(system.rings[0]?.bodies.map((body) => body.aria)).toEqual([
      "Man 0, 1,200 beatdowns together",
      "Man 1, 1 beatdown together",
    ]);
  });
});

describe("orbitDust", () => {
  it("makes a spark for every other man, the same sky every time", () => {
    const dust = orbitDust("Sandbag:2025", 36, 0.2);
    expect(dust.motes).toHaveLength(36);
    expect(dust.stars).toHaveLength(46);
    expect(orbitDust("Sandbag:2025", 36, 0.2)).toEqual(dust);
    for (const mote of dust.motes) {
      // outside his own face, and no further than the belt reaches
      expect(mote.r).toBeGreaterThanOrEqual(0.15);
      expect(mote.r).toBeLessThanOrEqual(0.8);
      expect(mote.alpha).toBeLessThanOrEqual(0.9);
    }
  });

  it("caps the sparks, and brings up the stars when there are none", () => {
    expect(orbitDust("x", 5000, 0.2).motes).toHaveLength(420);
    const empty = orbitDust("x", -4, 0.3);
    expect(empty.motes).toHaveLength(0);
    expect(empty.stars).toHaveLength(70);
  });
});

describe("drawDust", () => {
  it("draws every star and spark of the still picture", () => {
    const { ctx } = fakeContext();
    const dust = orbitDust("Sandbag:2025", 60, 0.2);
    drawDust(viewOf(ctx), dust, 0, true);

    expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, 400, 800);
    expect(ctx.fillRect).toHaveBeenCalledTimes(dust.stars.length);
    // a few sit past the sides of the stage, where nothing is drawn
    expect(ctx.arc.mock.calls.length).toBeGreaterThan(40);
    expect(ctx.arc.mock.calls.length).toBeLessThanOrEqual(60);
    expect(ctx.globalAlpha).toBe(1);
  });

  it("brings the sparks in over time", () => {
    const dust = orbitDust("Sandbag:2025", 60, 0.2);
    const early = fakeContext();
    drawDust(viewOf(early.ctx), dust, 200, false);
    expect(early.ctx.arc).not.toHaveBeenCalled();
    expect(early.ctx.fillRect).toHaveBeenCalledTimes(dust.stars.length);

    const late = fakeContext();
    drawDust(viewOf(late.ctx), dust, 6000, false);
    expect(late.ctx.arc.mock.calls.length).toBeGreaterThan(40);
  });

  it("dims the sparks behind the words", () => {
    const mote = {
      r: 0.9,
      speed: 0,
      size: 1,
      alpha: 0.5,
      twinkle: 1,
      phase: 0,
      color: "246, 242, 234",
      delay: 0,
    };
    const dust = {
      stars: [],
      motes: [
        { ...mote, angle: -Math.PI / 2 }, // straight up, over the eyebrow
        { ...mote, angle: 0, r: 0.3 }, // beside the sun
        { ...mote, angle: Math.PI / 2 }, // straight down, under the words
      ],
    };
    const { ctx, alphas } = fakeContext();
    drawDust(viewOf(ctx), dust, 0, true);
    expect(alphas).toHaveLength(3);
    expect(alphas[0]).toBeCloseTo(0.15);
    expect(alphas[1]).toBeCloseTo(0.5);
    expect(alphas[2]).toBeCloseTo(0.2);
  });
});

describe("OrbitScene", () => {
  it("tells a normal year: how many men, and the ones he saw most", () => {
    const data = tied(viewFixture());
    show(data);

    expect(
      screen.getByRole("heading", {
        level: 2,
        name: "46 men stood in the gloom with you.",
      }).textContent,
    ).toBe("46 men stood in the gloom with you.");
    expect(screen.getByText("Your orbit")).toBeDefined();
    expect(
      screen.getByRole("img", { name: "Sandbag, at the centre" }),
    ).toBeDefined();

    // six men: two on the inner orbit, four on the outer
    expect(faces().map((face) => face.getAttribute("aria-label"))).toEqual(
      data.crew.top.map(
        (mate) => `${mate.displayName}, ${mate.together} beatdowns together`,
      ),
    );
    const hammer = screen.getByRole("button", { name: /^Hammer, / });
    expect(hammer.querySelector("img")?.getAttribute("src")).toBe(
      "https://example.test/hammer.png",
    );
    // a man with no name and no photo still gets a face and a chip
    const nameless = screen.getByRole("button", { name: /^A PAX, / });
    expect(nameless.querySelector("svg text")?.textContent).toBe("A");
    expect(nameless.querySelector(".bb-orbit-chip")?.textContent).toBe(
      `A PAX${data.crew.top[1]?.together}`,
    );

    expect(screen.getByText("Every spark, another man")).toBeDefined();
    expect(screen.queryByText(/new to you a year ago/)).toBeNull();
    // with a tie for first there is no one to hold back
    expect(screen.queryByRole("button", { name: NOT_NAMED })).toBeNull();
    expect(screen.queryByText(/One man was closer/)).toBeNull();
  });

  it("holds a clear bestie back for the next scene, and says so", () => {
    const data = viewFixture();
    expect(data.crew.bestieClear).toBe(true);
    const { container } = show(data);

    // the five other men, then the one with no face yet
    expect(faces().map((face) => face.getAttribute("aria-label"))).toEqual([
      ...data.crew.top
        .slice(1)
        .map(
          (mate) => `${mate.displayName}, ${mate.together} beatdowns together`,
        ),
      NOT_NAMED,
    ]);
    expect(screen.queryByRole("button", { name: /^Hammer, / })).toBeNull();
    expect(container.textContent).not.toContain("Hammer");

    const mystery = screen.getByRole("button", { name: NOT_NAMED });
    expect(mystery.querySelector("img")).toBeNull();
    expect(mystery.querySelector(".bb-orbit-who text")?.textContent).toBe("?");
    expect(mystery.querySelector(".bb-orbit-chip")?.textContent).toBe(
      "Not yet",
    );
    expect(mystery.closest(".bb-orbit-ring")?.className).toContain(
      "bb-orbit-ring--mystery",
    );
    expect(container.querySelectorAll(".bb-orbit-trace--mystery")).toHaveLength(
      1,
    );

    // the tease waits for the last face: 450 + 4 * 130 + 1500, and 500 more
    const tease = screen.getByText("One man was closer than all of them…");
    expect(tease.style.getPropertyValue("--d")).toBe("2970ms");

    // he still counts as one of the 46
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      "46 men stood in the gloom with you.",
    );

    // a tap on him gives nothing away
    fireEvent.click(mystery);
    expect(mystery.className).toContain("bb-orbit-body--on");
    expect(mystery.className).toContain("bb-orbit-body--mystery");
  });

  it("counts the man held back before it draws a spark for anyone", () => {
    const data = viewFixture({ crew: 3 });
    show({ ...data, crew: { ...data.crew, totalMet: 3 } });
    expect(faces()).toHaveLength(3);
    expect(screen.getByRole("button", { name: NOT_NAMED })).toBeDefined();
    expect(screen.queryByText("Every spark, another man")).toBeNull();
  });

  it("shows all ten men when he has ten", () => {
    show(tied(viewFixture({ crew: 10 })));
    expect(faces()).toHaveLength(10);
    expect(
      screen.getByRole("heading", { level: 2 }).getAttribute("aria-label"),
    ).toBe("50 men stood in the gloom with you.");
  });

  it("shows sixteen men on three orbits, with or without a secret", () => {
    const data = viewFixture({ crew: 16 });
    expect(data.crew.top).toHaveLength(16);
    const orbits = (container: HTMLElement) =>
      [...container.querySelectorAll(".bb-orbit-ring")].map(
        (ring) => ring.querySelectorAll("button").length,
      );
    const labelled = (container: HTMLElement) =>
      container.querySelectorAll(".bb-orbit-body--label").length;

    const open = show(tied(data));
    expect(orbits(open.container)).toEqual([4, 5, 7]);
    expect(labelled(open.container)).toBe(4);
    expect(
      open.container
        .querySelector<HTMLElement>(".bb-orbit-sys")
        ?.style.getPropertyValue("--sun"),
    ).toBe("0.19");
    open.unmount();

    const secret = show(data);
    expect(orbits(secret.container)).toEqual([4, 5, 6, 1]);
    expect(labelled(secret.container)).toBe(4);
    expect(faces()).toHaveLength(16);
    expect(screen.getByText(/One man was closer/)).toBeDefined();
  });

  it("keeps a long name whole for the chip to clip", () => {
    const data = tied(viewFixture({ crew: 3 }));
    const long = "Captain Insano The Magnificent";
    const first = data.crew.top[0];
    show({
      ...data,
      crew: {
        ...data.crew,
        top: [
          ...(first ? [{ ...first, displayName: long }] : []),
          ...data.crew.top.slice(1),
        ],
      },
    });
    expect(faces()).toHaveLength(3);
    expect(
      screen.getByRole("button", { name: new RegExp(`^${long}, `) }),
    ).toBeDefined();
    expect(screen.getByText(long).className).toBe("bb-orbit-chip-name");
  });

  it("tells a first year that every man was new", () => {
    show(viewFixture({ postsBefore: 0, crew: 3 }));
    expect(
      screen.getByText("Every one of them").parentElement?.textContent,
    ).toBe("Every one of them new to you a year ago.");
  });

  it("leaves the sparks out of it when every man has a face", () => {
    const data = tied(viewFixture({ crew: 3 }));
    show({ ...data, crew: { ...data.crew, totalMet: 3 } });
    expect(faces()).toHaveLength(3);
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      "3 men stood in the gloom with you.",
    );
    expect(screen.queryByText("Every spark, another man")).toBeNull();
  });

  it("stands up with one man, and with none", () => {
    const data = tied(viewFixture({ crew: 1 }));
    const { unmount } = show({
      ...data,
      crew: { ...data.crew, totalMet: 1 },
    });
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      "1 man stood in the gloom with you.",
    );
    expect(faces()).toHaveLength(1);
    unmount();

    show(viewFixture({ crew: 0 }));
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      "0 men stood in the gloom with you.",
    );
    expect(faces()).toHaveLength(0);
    expect(
      screen.getByRole("img", { name: "Sandbag, at the centre" }),
    ).toBeDefined();
  });

  it("brings a tapped man's name up, and puts it away again", () => {
    vi.useFakeTimers();
    show(viewFixture());
    const [first, second] = faces();
    if (!first || !second) throw new Error("no faces");
    const ring = (face: HTMLElement) =>
      face.closest<HTMLElement>(".bb-orbit-ring");

    fireEvent.click(first);
    expect(first.className).toContain("bb-orbit-body--on");
    expect(ring(first)?.style.zIndex).toBe("7");
    expect(first.style.getPropertyValue("--nx")).toBe("0px");

    // another man takes over
    fireEvent.click(second);
    expect(first.className).not.toContain("bb-orbit-body--on");
    expect(second.className).toContain("bb-orbit-body--on");

    // a second tap on him puts it away
    fireEvent.click(second);
    expect(second.className).not.toContain("bb-orbit-body--on");
    expect(ring(second)?.style.zIndex).toBe("4");

    // and left alone, it goes on its own
    fireEvent.click(first);
    act(() => {
      vi.advanceTimersByTime(2799);
    });
    expect(first.className).toContain("bb-orbit-body--on");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(first.className).not.toContain("bb-orbit-body--on");
  });

  it("draws the dust once the stage has a size, and again when it changes", () => {
    const { ctx } = fakeContext();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      ctx as unknown as CanvasRenderingContext2D,
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(390);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(500);
    const resized: (() => void)[] = [];
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(onResize: () => void) {
          resized.push(onResize);
        }
        observe = vi.fn();
        disconnect = disconnect;
      },
    );

    const { container, unmount } = show(viewFixture());
    const sys = container.querySelector<HTMLElement>(".bb-orbit-sys");
    expect(sys?.style.getPropertyValue("--od")).toBe("390px");
    expect(sys?.style.left).toBe("195px");
    expect(sys?.style.getPropertyValue("--sun")).toBe("0.23");
    expect(ctx.clearRect).toHaveBeenCalledTimes(1);
    expect(ctx.arc).toHaveBeenCalled();

    for (const onResize of resized) onResize();
    expect(ctx.clearRect).toHaveBeenCalledTimes(2);

    unmount();
    expect(disconnect).toHaveBeenCalled();
  });

  it("counts up from nothing and leaves no timer behind", () => {
    stubReducedMotion(false);
    vi.useFakeTimers();
    const { unmount } = show(viewFixture());

    // the number starts at zero; the heading's name already has the total
    const heading = screen.getByRole("heading", { level: 2 });
    expect(heading.textContent).toBe("0 men stood in the gloom with you.");
    expect(heading.getAttribute("aria-label")).toBe(
      "46 men stood in the gloom with you.",
    );
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(heading.textContent).toBe("46 men stood in the gloom with you.");

    const [first] = faces();
    if (first) fireEvent.click(first);
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
