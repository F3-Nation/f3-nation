import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

import { paintSky } from "@/components/breakdown/scenes/roam/roam-draw";
import type { Box } from "@/components/breakdown/scenes/roam/roam-layout";
import {
  clamp01,
  colorPrefix,
  compressGaps,
  fitPoints,
  hashString,
  JOURNEY_MILES,
  median,
  milesBetween,
  placeBeside,
  placeNear,
  seededRandom,
  spread,
  textWidth,
  unwrapLongitudes,
} from "@/components/breakdown/scenes/roam/roam-layout";
import type {
  Measure,
  RoamStage,
} from "@/components/breakdown/scenes/roam/roam-model";
import {
  buildRoam,
  countShown,
  layoutRoam,
  ROUTE_AT,
  STILL,
} from "@/components/breakdown/scenes/roam/roam-model";
import { RoamScene } from "@/components/breakdown/scenes/roam/roam-scene";
import type { BreakdownView } from "@/lib/breakdown/view";
import { AO_COLORS } from "@/lib/breakdown/view";
import { viewFixture } from "../../lib/breakdown/year-fixture";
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

const show = (data: BreakdownView) =>
  render(<RoamScene data={data} advance={vi.fn()} hold={vi.fn()} />);

const heading = () => screen.getByRole("heading", { level: 2 });
const one = (container: HTMLElement, selector: string) => {
  const el = container.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`nothing matches ${selector}`);
  return el;
};
const texts = (container: HTMLElement, selector: string) =>
  Array.from(container.querySelectorAll(selector), (el) => el.textContent);

interface Flag {
  name: string;
  lat: number;
  lng: number;
  posts?: number;
  region?: string | null;
}

/**
 * A year with its map swapped for these flags, in the order he got to them.
 * The first is home unless another has more posts.
 */
function roamed(flags: Flag[], offMap: string[] = []): BreakdownView {
  const data = viewFixture();
  const placed = flags.map((flag, i) => ({
    key: `flag-${i}`,
    name: flag.name,
    posts: flag.posts ?? (i === 0 ? 20 : 1),
    coords: { lat: flag.lat, lng: flag.lng },
    regionLabel: flag.region === undefined ? "Riverside" : flag.region,
    reached: i,
  }));
  const ranked = placed
    .slice()
    .sort((a, b) => b.posts - a.posts || a.reached - b.reached)
    .map((ao, rank) => ({
      ...ao,
      color: AO_COLORS[Math.min(rank, AO_COLORS.length - 1)] ?? "#9aa4b2",
    }));
  const day = (i: number) => `2025-01-${String(i + 1).padStart(2, "0")}`;
  const route = [
    ...ranked
      .slice()
      .sort((a, b) => a.reached - b.reached)
      .map(({ key, name, color, reached }) => ({
        key,
        name,
        color,
        date: day(reached),
      })),
    ...offMap.map((name, i) => ({
      key: `nowhere-${i}`,
      name,
      color: "#9aa4b2",
      date: day(flags.length + i),
    })),
  ];
  const perRegion = new Map<string, number>();
  for (const ao of ranked) {
    if (ao.regionLabel === null) continue;
    perRegion.set(
      ao.regionLabel,
      (perRegion.get(ao.regionLabel) ?? 0) + ao.posts,
    );
  }
  let spanMiles = 0;
  for (const a of ranked) {
    for (const b of ranked) {
      spanMiles = Math.max(spanMiles, milesBetween(a.coords, b.coords));
    }
  }
  const aos = ranked.map((ao) => ({
    key: ao.key,
    name: ao.name,
    color: ao.color,
    posts: ao.posts,
    qs: 0,
    share: 0,
    firstDate: day(ao.reached),
    lastDate: day(ao.reached),
    regionLabel: ao.regionLabel,
  }));
  return {
    ...data,
    aos,
    home: aos[0] ?? data.home,
    totals: {
      ...data.totals,
      aos: route.length,
      regions: perRegion.size,
    },
    map: {
      aos: ranked.map(({ key, name, color, coords, posts, regionLabel }) => ({
        key,
        name,
        color,
        coords,
        posts,
        regionLabel,
      })),
      route,
      regions: [...perRegion.entries()]
        .map(([label, posts]) => ({ label, posts }))
        .sort((a, b) => b.posts - a.posts),
      spanMiles: Math.round(spanMiles),
    },
  };
}

/** A town's worth of flags within a few miles of a point. */
function town(
  prefix: string,
  lat: number,
  lng: number,
  count: number,
  region: string,
): Flag[] {
  return Array.from({ length: count }, (_, i) => ({
    name: `${prefix} ${i + 1}`,
    lat: lat + Math.sin(i * 2.4) * 0.05 * Math.sqrt(i + 1),
    lng: lng + Math.cos(i * 2.4) * 0.06 * Math.sqrt(i + 1),
    region,
  }));
}

const PHONE: RoamStage = { w: 390, h: 788, ox: 0, oy: 180, mw: 390, mh: 450 };
/** Six pixels a letter, whatever the face. */
const measure: Measure = (text, _weight, _size, tracking) =>
  text.length * (6 + tracking);

interface Call {
  name: string;
  args: unknown[];
}

/** A stand-in 2D context that notes what was drawn on it. */
function recorder() {
  const calls: Call[] = [];
  const state: Record<string | symbol, unknown> = {};
  const gradient = { addColorStop: () => undefined };
  const ctx = new Proxy(state, {
    get(target, key) {
      if (key === "measureText") {
        return (text: string) => ({ width: text.length * 5 });
      }
      if (key in target) return target[key];
      return (...args: unknown[]) => {
        calls.push({ name: String(key), args });
        return String(key).startsWith("create") ? gradient : undefined;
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
    count: (name: string) => named(name).length,
    args: (name: string) => named(name).map((call) => call.args),
    reset: () => calls.splice(0),
  };
}

/** Give every canvas a context, and the scene a phone's stage to lay out on. */
function stubStage(ctx: CanvasRenderingContext2D | null) {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    (() => ctx) as HTMLCanvasElement["getContext"],
  );
  for (const [prop, value] of [
    ["clientWidth", PHONE.w],
    ["clientHeight", PHONE.h],
    ["offsetWidth", PHONE.mw],
    ["offsetHeight", PHONE.mh],
    ["offsetLeft", PHONE.ox],
    ["offsetTop", PHONE.oy],
  ] as const) {
    vi.spyOn(HTMLElement.prototype, prop, "get").mockReturnValue(value);
  }
}

describe("roam layout", () => {
  it("keeps small numbers small", () => {
    expect(clamp01(-2)).toBe(0);
    expect(clamp01(0.4)).toBe(0.4);
    expect(clamp01(7)).toBe(1);
    expect(median([])).toBe(0);
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it("gives the same random numbers for the same seed", () => {
    const a = seededRandom(hashString("Sandbag2025"));
    const b = seededRandom(hashString("Sandbag2025"));
    const c = seededRandom(hashString("Hammer2025"));
    const first = [a(), a(), a()];
    expect([b(), b(), b()]).toEqual(first);
    expect([c(), c(), c()]).not.toEqual(first);
    for (const n of first) {
      expect(n).toBeGreaterThanOrEqual(0);
      expect(n).toBeLessThan(1);
    }
  });

  it("opens a colour up for an alpha", () => {
    expect(colorPrefix("#ff7a3d")).toBe("rgba(255, 122, 61, ");
    expect(colorPrefix(" rgb(1, 2, 3) ")).toBe("rgba(1, 2, 3, ");
    expect(colorPrefix("hsla(20, 50%, 40%, 0.5)")).toBe("hsla(20, 50%, 40%, ");
    // anything it can't read is drawn in the ink
    expect(colorPrefix("tomato")).toBe("rgba(246, 242, 234, ");
    expect(colorPrefix("rgb(1 2 3)")).toBe("rgba(246, 242, 234, ");
  });

  it("measures the miles between two points", () => {
    const a = { lat: 35.2, lng: -80.8 };
    expect(milesBetween(a, a)).toBe(0);
    // a degree of latitude is about 69 miles
    expect(milesBetween(a, { lat: 36.2, lng: -80.8 })).toBeCloseTo(69.1, 0);
  });

  describe("compressGaps", () => {
    it("has nothing to do for one value, or for values all the same", () => {
      expect(compressGaps([])).toEqual([]);
      expect(compressGaps([4])).toEqual([0]);
      expect(compressGaps([4, 4, 4])).toEqual([0, 0, 0]);
    });

    it("leaves an even row alone", () => {
      const out = compressGaps([0, 10, 20, 30]);
      // every gap is squeezed alike, so they stay equal
      expect(out[1]! - out[0]!).toBeCloseTo(out[2]! - out[1]!);
      expect(out[2]! - out[1]!).toBeCloseTo(out[3]! - out[2]!);
    });

    it("squeezes one empty stretch and keeps the order", () => {
      // six AOs a mile apart and one forty miles out
      const out = compressGaps([40, 2, 0, 1, 3, 4, 5], 0.07, 0.18, 0);
      expect(out[2]).toBe(0);
      expect(out.slice(1)).toEqual([2, 0, 1, 3, 4, 5]);
      // the far one keeps the cap and 18% of what is over: 2.8 + 0.18 * 32.2
      expect(out[0]).toBeCloseTo(5 + 2.8 + 0.18 * 32.2);
    });

    it("blends in an even spacing to open up a crowd", () => {
      const tight = compressGaps([0, 0.1, 0.2, 10], 0.5, 1, 0);
      const opened = compressGaps([0, 0.1, 0.2, 10], 0.5, 1, 0.5);
      expect(tight[1]).toBeCloseTo(0.1);
      expect(opened[1]!).toBeGreaterThan(1);
      expect(opened[3]).toBeCloseTo(tight[3]!);
    });

    it("draws a journey as a share of the town, however long it was", () => {
      const home = [0, 3, 6, 9, 12];
      const share = (far: number) => {
        const out = compressGaps([...home, far], 0.5, 1, 0, JOURNEY_MILES);
        return (out[5]! - out[4]!) / out[5]!;
      };
      // a state away or an ocean away: the town keeps most of the picture
      expect(share(400)).toBeGreaterThan(0.15);
      expect(share(400)).toBeLessThan(0.35);
      expect(share(5000)).toBeLessThan(0.35);
      // and the longer journey is drawn the longer
      expect(share(5000)).toBeGreaterThan(share(400));
      // short of a journey, it is to scale
      const near = compressGaps([...home, 40], 1, 1, 0, JOURNEY_MILES);
      expect(near[5]).toBe(40);
    });

    it("never draws a journey shorter than the widest gap in town", () => {
      const out = compressGaps([0, 1, 31, 32, 500], 1, 1, 0, JOURNEY_MILES);
      expect(out[4]! - out[3]!).toBeGreaterThanOrEqual(30);
    });

    it("spaces lone flags out when every hop is a journey", () => {
      const out = compressGaps([0, 300, 2300], 0.07, 0.18, 0, JOURNEY_MILES);
      expect(out[0]).toBe(0);
      expect(out[1]!).toBeGreaterThan(0.9);
      const second = out[2]! - out[1]!;
      expect(second).toBeGreaterThan(out[1]!);
      expect(second).toBeLessThan(out[1]! * 2);
    });
  });

  it("keeps flags on both sides of the date line together", () => {
    expect(unwrapLongitudes([])).toEqual([]);
    expect(unwrapLongitudes([-80.8])).toEqual([-80.8]);
    expect(unwrapLongitudes([-116, -80, -100])).toEqual([-116, -80, -100]);
    // one flag just west of the line, two just east of it
    expect(unwrapLongitudes([179, -179, -178])).toEqual([179, 181, 182]);
  });

  describe("fitPoints", () => {
    const area: Box = { x: 20, y: 30, w: 300, h: 400 };
    const within = (points: { x: number; y: number }[]) => {
      for (const p of points) {
        expect(p.x).toBeGreaterThanOrEqual(area.x - 0.001);
        expect(p.x).toBeLessThanOrEqual(area.x + area.w + 0.001);
        expect(p.y).toBeGreaterThanOrEqual(area.y - 0.001);
        expect(p.y).toBeLessThanOrEqual(area.y + area.h + 0.001);
      }
    };

    it("has nothing to place, or puts one flag in the middle", () => {
      expect(fitPoints([], area)).toEqual([]);
      expect(fitPoints([{ lat: 35, lng: -80 }], area)).toEqual([
        { x: 170, y: 230 },
      ]);
    });

    it("puts north up and west on the left, edge to edge", () => {
      const [nw, se, mid] = fitPoints(
        [
          { lat: 35.3, lng: -80.9 },
          { lat: 35.1, lng: -80.7 },
          { lat: 35.2, lng: -80.8 },
        ],
        area,
      );
      within([nw!, se!, mid!]);
      expect(nw!.x).toBeLessThan(mid!.x);
      expect(mid!.x).toBeLessThan(se!.x);
      expect(nw!.y).toBeLessThan(mid!.y);
      expect(mid!.y).toBeLessThan(se!.y);
      expect(nw!.x).toBeCloseTo(area.x);
      expect(se!.x).toBeCloseTo(area.x + area.w);
    });

    it("narrows longitude by the latitude, so shapes keep their shape", () => {
      // a degree each way at 60 north is half as wide as it is tall
      const [a, b] = fitPoints(
        [
          { lat: 59.5, lng: 10 },
          { lat: 60.5, lng: 11 },
        ],
        area,
        1,
      );
      expect((b!.x - a!.x) / (a!.y - b!.y)).toBeCloseTo(0.5, 2);
    });

    it("stretches one axis only so far to fill the box", () => {
      const wide = fitPoints(
        [
          { lat: 0, lng: 0 },
          { lat: 0.01, lng: 1 },
        ],
        area,
      );
      // all the width, and no more than 1.7 times as tall as true
      expect(wide[1]!.x - wide[0]!.x).toBeCloseTo(300);
      expect(wide[0]!.y - wide[1]!.y).toBeCloseTo(3 * 1.7);
      // a row along one latitude sits across the middle
      const row = fitPoints(
        [
          { lat: 35, lng: -80 },
          { lat: 35, lng: -81 },
        ],
        area,
      );
      expect(row.map((p) => p.y)).toEqual([230, 230]);
    });

    it("gives two towns far apart room for both", () => {
      const west = town("West", 43.6, -116.3, 6, "Riverside");
      const east = town("East", 35.2, -80.8, 6, "Highlands");
      const points = fitPoints(
        [...west, ...east].map(({ lat, lng }) => ({ lat, lng })),
        area,
      );
      within(points);
      const xs = (from: number) => points.slice(from, from + 6).map((p) => p.x);
      const width = (from: number) =>
        Math.max(...xs(from)) - Math.min(...xs(from));
      // each town is a real shape, not a dot: a quarter of the width or more
      expect(width(0)).toBeGreaterThan(area.w * 0.25);
      expect(width(6)).toBeGreaterThan(area.w * 0.25);
      // with the west one wholly to the west and north of the other
      expect(Math.max(...xs(0))).toBeLessThan(Math.min(...xs(6)));
      const ys = (from: number) => points.slice(from, from + 6).map((p) => p.y);
      expect(Math.max(...ys(0))).toBeLessThan(Math.min(...ys(6)));
    });

    it("draws lone flags to scale, however far apart", () => {
      // nothing is near anything: there is no town to make room for
      const [west, east] = fitPoints(
        [
          { lat: 40, lng: -120 },
          { lat: 40.5, lng: -80 },
        ],
        area,
      );
      expect(east!.x - west!.x).toBeCloseTo(300);
      // almost due east of the other, and drawn so
      expect(Math.abs(east!.y - west!.y)).toBeLessThan(15);
    });

    it("draws a far flag well clear of a town strung along one road", () => {
      // ten AOs in a line east to west, and a flag 500 miles north
      const road = Array.from({ length: 10 }, (_, i) => ({
        lat: 35 + (i % 2) * 0.01,
        lng: -81 + i * 0.07,
      }));
      const points = fitPoints([...road, { lat: 42.3, lng: -80.7 }], area);
      within(points);
      const top = Math.min(...points.slice(0, 10).map((p) => p.y));
      // the journey is sized by the town's length, not its thickness
      expect(top - points[10]!.y).toBeGreaterThan(area.h * 0.2);
    });

    it("keeps a home town its room among far-flung lone flags", () => {
      const home = town("Home", 39.1, -94.6, 8, "Riverside");
      const lone: Flag[] = [
        { name: "A", lat: 47.6, lng: -122.3 },
        { name: "B", lat: 32.8, lng: -96.8 },
        { name: "C", lat: 41.9, lng: -87.6 },
        { name: "D", lat: 33.7, lng: -84.4 },
        { name: "E", lat: 40.7, lng: -74.0 },
      ];
      const points = fitPoints(
        [...home, ...lone].map(({ lat, lng }) => ({ lat, lng })),
        area,
      );
      within(points);
      const xs = points.slice(0, 8).map((p) => p.x);
      const ys = points.slice(0, 8).map((p) => p.y);
      expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(area.w * 0.25);
      expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(area.h * 0.25);
      // the flag in the far north-west is up in that corner
      expect(points[8]!.x).toBeCloseTo(area.x);
      expect(points[8]!.y).toBeCloseTo(area.y);
    });

    it("lays one small town out as it is", () => {
      // a few miles across: nothing is a journey, the town fills the box
      const points = fitPoints(
        town("Home", 35.2, -80.8, 10, "Riverside").map(({ lat, lng }) => ({
          lat,
          lng,
        })),
        area,
      );
      within(points);
      const xs = points.map((p) => p.x);
      expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(area.w);
    });

    it("draws flags across the date line as neighbours", () => {
      const [west, east] = fitPoints(
        [
          { lat: -17, lng: 179.5 },
          { lat: -17.2, lng: -179.5 },
        ],
        area,
      );
      // the one past the line is to the east, not at the far left
      expect(east!.x).toBeGreaterThan(west!.x);
    });
  });

  it("eases apart stars that sit on each other, inside the box", () => {
    const bounds: Box = { x: 0, y: 0, w: 100, h: 100 };
    const points = [
      { x: 50, y: 50, r: 10 },
      { x: 50, y: 50, r: 4 },
      { x: 51, y: 50, r: 4 },
      { x: 99, y: 2, r: 5 },
    ];
    spread(points, bounds);
    const gap = (a: number, b: number) =>
      Math.hypot(points[a]!.x - points[b]!.x, points[a]!.y - points[b]!.y);
    expect(gap(0, 1)).toBeGreaterThan(12);
    expect(gap(0, 2)).toBeGreaterThan(12);
    expect(gap(1, 2)).toBeGreaterThan(6);
    // the big one barely gives way
    expect(Math.hypot(points[0]!.x - 50, points[0]!.y - 50)).toBeLessThan(8);
    // and the one in the corner is brought inside
    expect(points[3]).toEqual({ x: 95, y: 5, r: 5 });

    const apart = [
      { x: 10, y: 10, r: 3 },
      { x: 60, y: 60, r: 3 },
    ];
    spread(apart, bounds);
    expect(apart[0]).toEqual({ x: 10, y: 10, r: 3 });
  });

  describe("placeBeside", () => {
    const bounds: Box = { x: 0, y: 0, w: 200, h: 200 };
    const star = { x: 100, y: 100, r: 5 };

    it("takes the right of the star when it is free", () => {
      expect(placeBeside(star, 40, 12, [], bounds, false)).toEqual({
        x: 109,
        y: 94,
        w: 40,
        h: 12,
      });
    });

    it("goes round to the left when the right is taken", () => {
      const taken: Box[] = [{ x: 106, y: 90, w: 60, h: 20 }];
      expect(placeBeside(star, 40, 12, taken, bounds, false)?.x).toBe(51);
    });

    it("gives up when there is no room, unless it has to be shown", () => {
      const everywhere: Box[] = [{ x: 0, y: 0, w: 200, h: 200 }];
      expect(placeBeside(star, 40, 12, everywhere, bounds, false)).toBeNull();
      // forced: the nearest spot is as good as any
      expect(placeBeside(star, 40, 12, everywhere, bounds, true)?.x).toBe(109);
    });

    it("pushes a forced name back inside, clear of its own star", () => {
      const corner = { x: 195, y: 100, r: 5 };
      const spot = placeBeside(corner, 60, 12, [], bounds, true);
      // no room on the right at the edge: it hangs on the left
      expect(spot).toEqual({ x: 126, y: 94, w: 60, h: 12 });
      // wider than the room on either side: kept in, and off the star
      const wide = placeBeside(corner, 196, 12, [], bounds, true);
      expect(wide!.x).toBeGreaterThanOrEqual(0);
      expect(wide!.x + wide!.w).toBeLessThanOrEqual(200);
      expect(wide!.y >= 105 || wide!.y + wide!.h <= 95).toBe(true);
      // unforced, a name that fits nowhere is left out
      expect(placeBeside(corner, 196, 12, [], bounds, false)).toBeNull();
    });
  });

  it("finds a region's name room near the middle of its AOs", () => {
    const bounds: Box = { x: 0, y: 0, w: 300, h: 300 };
    expect(placeNear(150, 150, 60, 13, [], bounds)).toEqual({
      x: 120,
      y: 143.5,
      w: 60,
      h: 13,
    });
    const middle: Box[] = [{ x: 100, y: 140, w: 100, h: 20 }];
    expect(placeNear(150, 150, 60, 13, middle, bounds)?.y).toBe(123.5);
    // near an edge it is kept inside
    expect(placeNear(5, 5, 60, 13, [], bounds)).toMatchObject({ x: 0, y: 0 });
    expect(
      placeNear(150, 150, 60, 13, [{ x: 0, y: 0, w: 300, h: 300 }], bounds),
    ).toBeNull();
  });

  describe("textWidth", () => {
    const font = '600 11px "Display Face"';
    const fonts = (check: () => boolean) =>
      Object.defineProperty(document, "fonts", {
        configurable: true,
        value: { check },
      });
    afterEach(() => {
      Reflect.deleteProperty(document, "fonts");
    });

    it("works it out from the average capital until the face is in", () => {
      // no font loading here at all
      expect(textWidth("QUARRY", font, 10, 1)).toBeCloseTo(6 * 4.7 + 6);
      fonts(() => false);
      expect(textWidth("QUARRY", font, 10, 0)).toBeCloseTo(28.2);
      // a font string the browser can't read: the estimate, and a report
      const bad = new Error("bad font");
      fonts(() => {
        throw bad;
      });
      expect(captureException).not.toHaveBeenCalled();
      expect(textWidth("QUARRY", font, 10, 0)).toBeCloseTo(28.2);
      expect(captureException).toHaveBeenCalledWith(bad);
    });

    it("measures on a canvas once the face has loaded", () => {
      fonts(() => true);
      const getContext = vi
        .spyOn(HTMLCanvasElement.prototype, "getContext")
        .mockImplementation((() => null) as HTMLCanvasElement["getContext"]);
      // no canvas to measure on: the estimate again
      expect(textWidth("QUARRY", font, 10, 0)).toBeCloseTo(28.2);

      const pen = recorder();
      getContext.mockImplementation(() => pen.ctx);
      expect(textWidth("QUARRY", font, 10, 0.5)).toBe(6 * 5 + 3);
      expect(pen.ctx.font).toBe(font);
    });
  });
});

describe("roam model", () => {
  it("tells a year from the order he reached each AO", () => {
    const plan = buildRoam(viewFixture());

    // three of his four AOs have a place on a map
    expect(plan.stars.map((s) => s.name)).toEqual([
      "The Depot",
      "Ironworks",
      "Quarry",
    ]);
    expect(plan.stars.map((s) => s.home)).toEqual([true, false, false]);
    expect(plan.aosCount).toBe(4);
    expect(plan.year).toBe(2025);

    // he got to Summit third, so the count jumps it on the way to Quarry
    expect(plan.order.map((i) => plan.stars[i]?.name)).toEqual([
      "The Depot",
      "Ironworks",
      "Quarry",
    ]);
    expect(plan.stars.map((s) => s.count)).toEqual([1, 2, 4]);
    expect(plan.stars.map((s) => s.litAt)).toEqual([
      ROUTE_AT,
      ROUTE_AT + 650,
      ROUTE_AT + 1300,
    ]);
    expect(plan.routeEnd).toBe(ROUTE_AT + 1300);
    expect(plan.factsDelay).toBe(ROUTE_AT + 1050);
    expect(plan.stars.some((s) => s.journey)).toBe(false);

    expect(plan.regionLine).toBe("Two regions.");
    expect(plan.spanMiles).toBe(18);
    expect(plan.chips).toEqual([
      { label: "Riverside", posts: 76 },
      { label: "Highlands", posts: 15 },
    ]);
    expect(plan.moreRegions).toBe(0);
    expect(plan.offMap).toBe("+ Summit, off the map");
    expect(plan.inWords).toBe(
      "You posted at The Depot (46), Ironworks (15), Summit (15), Quarry (15).",
    );
    expect(plan.dust).toHaveLength(90);
    expect(buildRoam(viewFixture()).dust).toEqual(plan.dust);
  });

  it("speeds the line up when there are many AOs to get round", () => {
    const plan = buildRoam(roamed(town("Flag", 35.2, -80.8, 40, "Riverside")));
    expect(plan.segmentMs).toBeCloseTo(2800 / 39);
    expect(plan.routeEnd).toBeCloseTo(ROUTE_AT + 2800);
    expect(plan.stars.at(-1)?.count).toBe(40);
  });

  it("names the AOs that have no place on a map", () => {
    const flags = town("Flag", 35.2, -80.8, 2, "Riverside");
    expect(buildRoam(roamed(flags)).offMap).toBe("");
    expect(buildRoam(roamed(flags, ["Ruck", "Run"])).offMap).toBe(
      "+ Ruck & Run, off the map",
    );
    expect(
      buildRoam(roamed(flags, ["The Long Way Round", "Out of Bounds"])).offMap,
    ).toBe("+ The Long Way Round and 1 more, off the map");
    expect(buildRoam(roamed(flags, ["Ruck", "Run", "Row"])).offMap).toBe(
      "+ Ruck and 2 more, off the map",
    );
  });

  it("lights an AO the route forgot last, and makes home the top one", () => {
    const data = roamed(town("Flag", 35.2, -80.8, 3, "Riverside"));
    const plan = buildRoam({
      ...data,
      // a home with no place on the map, and a route missing its first stop
      home: { ...data.home, key: "elsewhere" },
      map: { ...data.map, route: data.map.route.slice(1) },
    });
    expect(plan.order).toEqual([1, 2, 0]);
    expect(plan.stars.map((s) => s.home)).toEqual([true, false, false]);
    expect(plan.stars.map((s) => s.count)).toEqual([3, 1, 2]);
  });

  it("says how many regions, or the only one, or nothing", () => {
    const flags = town("Flag", 35.2, -80.8, 3, "Riverside");
    expect(buildRoam(roamed(flags)).regionLine).toBe("All in Riverside.");

    const nameless = buildRoam(
      roamed(flags.map((flag) => ({ ...flag, region: null }))),
    );
    expect(nameless.regionLine).toBe("");
    expect(nameless.chips).toEqual([]);

    // one region on record, and one AO with none: not "all" in Riverside
    const mixed = buildRoam(
      roamed(
        flags.map((flag, i) => (i === 2 ? { ...flag, region: null } : flag)),
      ),
    );
    expect(mixed.regionLine).toBe("");
    expect(mixed.chips.map((chip) => chip.label)).toEqual(["Riverside"]);

    const many = (count: number) =>
      buildRoam(
        roamed(
          Array.from({ length: count }, (_, i) => ({
            name: `Flag ${i}`,
            lat: 30 + i,
            lng: -100 + i * 2,
            region: `Region ${i}`,
          })),
        ),
      );
    expect(many(6).regionLine).toBe("Six regions.");
    expect(many(6).chips).toHaveLength(6);
    expect(many(6).moreRegions).toBe(0);
    // past six, the last chip's place goes to the count of the rest
    expect(many(9).chips).toHaveLength(5);
    expect(many(9).moreRegions).toBe(4);
    expect(many(14).regionLine).toBe("14 regions.");
  });

  it("leaves the miles out when they are not worth saying", () => {
    const close: Flag[] = [
      { name: "One", lat: 35.2, lng: -80.8 },
      { name: "Two", lat: 35.21, lng: -80.81 },
    ];
    expect(buildRoam(roamed(close)).spanMiles).toBe(0);
    expect(buildRoam(roamed(close.slice(0, 1))).spanMiles).toBe(0);
  });

  it("marks the long hauls on his route as journeys", () => {
    const plan = buildRoam(
      roamed([
        { name: "Home", lat: 43.6, lng: -116.3 },
        { name: "Up the road", lat: 43.7, lng: -116.4 },
        { name: "Away", lat: 35.2, lng: -80.8, region: "Highlands" },
        { name: "Away again", lat: 35.3, lng: -80.9, region: "Highlands" },
        { name: "Back home", lat: 43.5, lng: -116.2 },
      ]),
    );
    expect(
      plan.order.map((i) => [plan.stars[i]?.name, plan.stars[i]?.journey]),
    ).toEqual([
      ["Home", false],
      ["Up the road", false],
      ["Away", true],
      ["Away again", false],
      ["Back home", true],
    ]);
    expect(plan.regionLine).toBe("Two regions.");
    expect(plan.spanMiles).toBeGreaterThan(1900);
  });

  describe("layoutRoam", () => {
    const inMap = (p: { x: number; y: number }) => {
      expect(p.x).toBeGreaterThanOrEqual(10);
      expect(p.x).toBeLessThanOrEqual(PHONE.mw - 10);
      expect(p.y).toBeGreaterThanOrEqual(8);
      expect(p.y).toBeLessThanOrEqual(PHONE.mh - 8);
    };

    it("places every star, its name and its region inside the map", () => {
      const plan = buildRoam(viewFixture());
      const sky = layoutRoam(plan, PHONE, measure);

      expect(sky.stars).toHaveLength(3);
      sky.stars.forEach(inMap);
      // the most posts makes the biggest star
      const [depot, ironworks, quarry] = sky.stars;
      expect(depot!.r).toBe(10);
      expect(ironworks!.r).toBeLessThan(depot!.r);
      // north-west of home, and south-east of it
      expect(ironworks!.x).toBeLessThan(depot!.x);
      expect(ironworks!.y).toBeLessThan(depot!.y);
      expect(quarry!.x).toBeGreaterThan(depot!.x);
      // the dim sky comes in from the west
      expect(ironworks!.skyAt).toBeLessThan(quarry!.skyAt);
      expect(sky.stops.map((s) => s.name)).toEqual([
        "The Depot",
        "Ironworks",
        "Quarry",
      ]);

      expect(sky.labels.map((label) => label.name)).toEqual([
        "The Depot",
        "Ironworks",
        "Quarry",
      ]);
      expect(sky.labels[0]).toMatchObject({ home: true, color: "#ff7a3d" });
      expect(sky.labels[1]).toMatchObject({ home: false, color: null });
      for (const label of sky.labels) {
        expect(label.x).toBeGreaterThanOrEqual(6);
        expect(label.x).toBeLessThanOrEqual(PHONE.mw - 6);
        expect(["0", "-50%", "-100%"]).toContain(label.shift);
      }
      expect(sky.regions.map((mark) => mark.label)).toEqual(["Riverside"]);
      inMap(sky.regions[0]!);
    });

    it("draws a few flags closer in, and bigger on a bigger stage", () => {
      const pair = buildRoam(
        roamed([
          { name: "Home", lat: 43.6, lng: -116.3 },
          { name: "Away", lat: 35.2, lng: -80.8, region: "Highlands" },
        ]),
      );
      const sky = layoutRoam(pair, PHONE, measure);
      const [home, away] = sky.stars;
      // not flung into the corners: a sixth of the map in from each side
      expect(home!.x).toBeGreaterThan(PHONE.mw * 0.16);
      expect(home!.y).toBeGreaterThan(PHONE.mh * 0.16);
      expect(away!.x).toBeLessThan(PHONE.mw * 0.84);
      expect(away!.y).toBeLessThan(PHONE.mh * 0.84);
      expect(sky.regions.map((mark) => mark.label).sort()).toEqual([
        "Highlands",
        "Riverside",
      ]);

      const wide = layoutRoam(pair, { ...PHONE, w: 480, mw: 480 }, measure);
      expect(wide.stars[0]!.r).toBeCloseTo(11.5);
      const narrow = layoutRoam(pair, { ...PHONE, w: 300, mw: 300 }, measure);
      expect(narrow.stars[0]!.r).toBeCloseTo(8.5);
    });

    it("keeps the home star's rings clear of the edges", () => {
      // home is the north-west corner of a town of ten
      const flags = town("Flag", 35.2, -80.8, 9, "Riverside");
      const plan = buildRoam(
        roamed([{ name: "Home", lat: 36, lng: -82, posts: 50 }, ...flags]),
      );
      const home = layoutRoam(plan, PHONE, measure).stars[0];
      expect(home!.x).toBeGreaterThanOrEqual(43.9);
      expect(home!.y).toBeGreaterThanOrEqual(43.9);
    });

    it("cuts a long name short, and leaves out a region's that won't fit", () => {
      const plan = buildRoam(
        roamed([
          {
            name: "The Slaughterhouse at Old Mill Park",
            lat: 35.2,
            lng: -80.8,
            region: "The Greater Riverside and Lake Country Metropolitan Area",
          },
          { name: "Quarry", lat: 35.3, lng: -80.9, region: "Highlands" },
        ]),
      );
      const sky = layoutRoam(plan, PHONE, measure);
      expect(sky.labels.map((label) => label.name)).toEqual([
        "The Slaughterhouse at O…",
        "Quarry",
      ]);
      expect(sky.regions.map((mark) => mark.label)).toEqual(["Highlands"]);
    });

    it("names every one of forty AOs it has room for, the top three always", () => {
      const plan = buildRoam(
        roamed(
          town("Flag", 35.2, -80.8, 40, "Riverside").map((flag, i) => ({
            ...flag,
            posts: 40 - i,
          })),
        ),
      );
      const sky = layoutRoam(plan, { ...PHONE, mh: 200 }, measure);
      expect(sky.stars).toHaveLength(40);
      const named = sky.labels.map((label) => label.name);
      expect(named.slice(0, 3)).toEqual(["Flag 1", "Flag 2", "Flag 3"]);
      // a crowded map leaves some out rather than pile names up
      expect(named.length).toBeGreaterThan(3);
      expect(named.length).toBeLessThan(40);
      // no two stars on top of each other
      sky.stars.forEach((a, i) => {
        for (const b of sky.stars.slice(i + 1)) {
          expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(1);
        }
      });
    });

    it("copes with a map of one flag, or of none", () => {
      const one = buildRoam(viewFixture({ aos: 1 }));
      expect(one.stars).toHaveLength(1);
      expect(one.segmentMs).toBe(0);
      expect(one.routeEnd).toBe(ROUTE_AT);
      const sky = layoutRoam(one, PHONE, measure);
      // a lone flag sits in the middle of the map
      expect(sky.stars[0]).toMatchObject({ x: 195, y: 225, home: true });
      expect(sky.labels.map((label) => label.name)).toEqual(["The Depot"]);
      expect(countShown(sky, 0, 1)).toBe(0);
      expect(countShown(sky, ROUTE_AT, 1)).toBe(1);

      const data = viewFixture({ aos: 1 });
      const none = buildRoam({
        ...data,
        map: { ...data.map, aos: [], spanMiles: 0 },
      });
      expect(none.stars).toEqual([]);
      expect(none.offMap).toBe("+ The Depot, off the map");
      const empty = layoutRoam(none, PHONE, measure);
      expect(empty.stars).toEqual([]);
      expect(empty.labels).toEqual([]);
      expect(empty.regions).toEqual([]);
      // nothing to wait for: the count is simply his AOs
      expect(countShown(empty, 0, 1)).toBe(1);
    });

    it("counts up as each star lights", () => {
      const sky = layoutRoam(buildRoam(viewFixture()), PHONE, measure);
      expect(countShown(sky, 0, 4)).toBe(0);
      expect(countShown(sky, ROUTE_AT, 4)).toBe(1);
      expect(countShown(sky, ROUTE_AT + 700, 4)).toBe(2);
      expect(countShown(sky, STILL, 4)).toBe(4);
    });
  });
});

describe("paintSky", () => {
  const skyOf = (data: BreakdownView) =>
    layoutRoam(buildRoam(data), PHONE, measure);

  it("starts with a dark sky: dust on its way in, no star lit", () => {
    const pen = recorder();
    paintSky(pen.ctx, skyOf(viewFixture()), 0);
    expect(pen.args("clearRect")).toEqual([[0, 0, 390, 788]]);
    // the dust only: his own stars have not joined the sky yet
    expect(pen.count("arc")).toBe(90);
    expect(pen.count("stroke")).toBe(0);
    expect(pen.args("translate")).toEqual([[0, 180]]);
  });

  it("shows his unlit stars dim, then lights them along the route", () => {
    const sky = skyOf(viewFixture());
    const pen = recorder();
    paintSky(pen.ctx, sky, 700);
    // three dim stars, two arcs each
    expect(pen.count("arc")).toBe(90 + 6);
    expect(pen.count("createRadialGradient")).toBe(0);

    pen.reset();
    // home has lit and the line is half way to the second
    paintSky(pen.ctx, sky, ROUTE_AT + 325);
    expect(pen.count("createLinearGradient")).toBe(1);
    // the glow and the core of home, and the spark at the line's head
    expect(pen.count("createRadialGradient")).toBe(3);
    const [from] = pen.args("moveTo");
    const head = pen.args("lineTo").at(-1);
    const [home, next] = sky.stops;
    // the line has left home and is not there yet
    expect(
      Math.hypot(Number(from?.[0]) - home!.x, Number(from?.[1]) - home!.y),
    ).toBeCloseTo(home!.r + 3);
    expect(
      Math.hypot(Number(head?.[0]) - next!.x, Number(head?.[1]) - next!.y),
    ).toBeGreaterThan(next!.r + 3);
  });

  it("settles into the finished picture, home with its rays", () => {
    const sky = skyOf(viewFixture());
    const pen = recorder();
    paintSky(pen.ctx, sky, STILL);
    // two legs, each a soft wide stroke under a fine one
    expect(pen.count("createLinearGradient")).toBe(2 + 2);
    // a glow and a core for every star, and no spark
    expect(pen.count("createRadialGradient")).toBe(6);
    expect(pen.args("setLineDash")).toEqual([[[]], [[]]]);

    pen.reset();
    // moving, long after: the same, with home's two rings pulsing
    paintSky(pen.ctx, sky, sky.routeEnd + 5000);
    expect(pen.count("createLinearGradient")).toBe(4);
    expect(pen.count("createRadialGradient")).toBe(6);
  });

  it("dots a journey, and skips a hop too short to draw", () => {
    const sky = skyOf(
      roamed([
        { name: "Home", lat: 43.6, lng: -116.3 },
        { name: "Next door", lat: 43.61, lng: -116.31 },
        { name: "Away", lat: 35.2, lng: -80.8, region: "Highlands" },
      ]),
    );
    const [home, next, away] = sky.stops;
    const pen = recorder();
    paintSky(pen.ctx, sky, STILL);
    // a solid hop in town, then the long haul in dots
    expect(pen.args("setLineDash")).toEqual([[[]], [[1.5, 5]], [[]]]);
    expect(pen.count("createLinearGradient")).toBe(2 + 2);

    pen.reset();
    // the same with the first two stars touching: no room for a line
    const close = { ...next!, x: home!.x + 12, y: home!.y };
    paintSky(pen.ctx, { ...sky, stops: [home!, close, away!] }, STILL);
    expect(pen.args("setLineDash")).toEqual([[[1.5, 5]], [[]]]);
    expect(pen.count("createLinearGradient")).toBe(1 + 2);
  });

  it("paints an empty sky without complaint", () => {
    const data = viewFixture({ aos: 1 });
    const pen = recorder();
    paintSky(pen.ctx, skyOf({ ...data, map: { ...data.map, aos: [] } }), STILL);
    expect(pen.count("arc")).toBe(90);
  });
});

describe("RoamScene", () => {
  it("counts his AOs and says where they were", () => {
    const { container } = show(viewFixture());

    expect(screen.getByText("Where you roamed")).toBeDefined();
    expect(one(heading(), ".bb-sr").textContent).toBe("4 AOs in 2025");
    expect(one(container, ".bb-roam-count-n").textContent).toBe("4");
    expect(texts(container, ".bb-roam-count-of span")).toEqual([
      "AOs",
      "in 2025",
    ]);
    expect(one(container, ".bb-roam-lede").textContent).toBe(
      "Two regions. 18 miles between your two farthest flags.",
    );
    expect(texts(container, ".bb-roam-chip")).toEqual([
      "Riverside×76",
      "Highlands×15",
      "+ Summit, off the map",
    ]);
    // the map is drawn, so it is said once in words
    expect(
      screen.getByText(
        "You posted at The Depot (46), Ironworks (15), Summit (15), Quarry (15).",
      ),
    ).toBeDefined();
    // the words wait for the last star to light
    expect(
      one(container, ".bb-roam-foot").style.getPropertyValue("--bb-delay"),
    ).toBe("1850ms");
    expect(one(container, "canvas").getAttribute("aria-hidden")).toBe("true");
  });

  it("names the stars and regions on the map once it has a size", () => {
    const pen = recorder();
    stubStage(pen.ctx);
    const { container } = show(viewFixture());

    expect(texts(container, ".bb-roam-label")).toEqual([
      "The Depot",
      "Ironworks",
      "Quarry",
    ]);
    // less motion asked for: every name is up, and the count has landed
    expect(container.querySelectorAll(".bb-roam-label--on")).toHaveLength(3);
    expect(one(container, ".bb-roam-label--home").textContent).toBe(
      "The Depot",
    );
    expect(one(container, ".bb-roam-label--home").style.left).toMatch(/px$/);
    expect(texts(container, ".bb-roam-region")).toEqual(["Riverside"]);
    expect(one(container, ".bb-roam-count-n").textContent).toBe("4");
    // and the finished sky was painted
    expect(pen.count("clearRect")).toBe(1);
    expect(pen.count("createLinearGradient")).toBe(4);
  });

  it("lights the stars one by one, the count keeping step", () => {
    stubReducedMotion(false);
    vi.useFakeTimers();
    const pen = recorder();
    stubStage(pen.ctx);
    const { container } = show(viewFixture());
    const count = one(container, ".bb-roam-count-n");
    const lit = () => texts(container, ".bb-roam-label--on");

    act(() => void vi.advanceTimersByTime(400));
    expect(count.textContent).toBe("0");
    expect(lit()).toEqual([]);

    act(() => void vi.advanceTimersByTime(700));
    expect(count.textContent).toBe("1");
    expect(lit()).toEqual(["The Depot"]);

    act(() => void vi.advanceTimersByTime(650));
    expect(count.textContent).toBe("2");
    expect(lit()).toEqual(["The Depot", "Ironworks"]);

    act(() => void vi.advanceTimersByTime(1000));
    expect(count.textContent).toBe("4");
    expect(lit()).toEqual(["The Depot", "Ironworks", "Quarry"]);
    expect(pen.count("clearRect")).toBeGreaterThan(10);
  });

  it("tells a traveller's year: regions, miles, and no overflow of chips", () => {
    const lone = ["North", "South", "East", "West", "Coast", "Plains"];
    const data = roamed(
      [
        ...town("Home", 39.1, -94.6, 6, "Riverside"),
        ...lone.map((name, i) => ({
          name,
          lat: 30 + i * 3,
          lng: -120 + i * 8,
          region: `${name} Country`,
        })),
      ],
      ["Ruck"],
    );
    const { container } = show(data);

    expect(one(heading(), ".bb-sr").textContent).toBe("13 AOs in 2025");
    expect(one(container, ".bb-roam-lede").textContent).toMatch(
      /^Seven regions\. [\d,]+ miles between your two farthest flags\.$/,
    );
    expect(texts(container, ".bb-roam-chip")).toEqual([
      "Riverside×25",
      "North Country×1",
      "South Country×1",
      "East Country×1",
      "West Country×1",
      "+2 more",
      "+ Ruck, off the map",
    ]);
  });

  it("holds up for a man with one AO, or none on the map", () => {
    const solo = show(viewFixture({ aos: 1 }));
    expect(one(heading(), ".bb-sr").textContent).toBe("1 AO in 2025");
    expect(texts(solo.container, ".bb-roam-count-of span")).toEqual([
      "AO",
      "in 2025",
    ]);
    expect(one(solo.container, ".bb-roam-lede").textContent).toBe(
      "All in Riverside.",
    );
    expect(texts(solo.container, ".bb-roam-chip")).toEqual(["Riverside×91"]);
    solo.unmount();

    // nowhere he posted has coordinates, and no region has a name
    const data = viewFixture({ aos: 1 });
    stubStage(recorder().ctx);
    const { container } = show({
      ...data,
      totals: { ...data.totals, regions: 0 },
      map: { aos: [], route: [], regions: [], spanMiles: 0 },
    });
    expect(one(container, ".bb-roam-count-n").textContent).toBe("1");
    expect(container.querySelector(".bb-roam-lede")).toBeNull();
    expect(container.querySelector(".bb-roam-chips")).toBeNull();
    expect(texts(container, ".bb-roam-label")).toEqual([]);
  });

  it("draws nothing where there is no canvas to draw on", () => {
    stubStage(null);
    const { container } = show(viewFixture());
    // the names are still placed, and the words still stand
    expect(texts(container, ".bb-roam-label")).toHaveLength(3);
    expect(one(container, ".bb-roam-count-n").textContent).toBe("4");
  });

  it("lays the map out again when the stage changes size", () => {
    const pen = recorder();
    stubStage(pen.ctx);
    let resized: () => void = () => undefined;
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe = vi.fn();
        disconnect = disconnect;
      },
    );
    const { container, unmount } = show(viewFixture());
    const home = one(container, ".bb-roam-label--home");
    const before = home.style.left;

    // told of a size it already has: nothing to do
    resized();
    expect(pen.count("clearRect")).toBe(1);

    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(380);
    resized();
    expect(pen.count("clearRect")).toBe(2);
    // the same element, moved
    expect(one(container, ".bb-roam-label--home")).toBe(home);
    expect(home.style.left).not.toBe(before);

    unmount();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it("leaves nothing running when the story moves on", () => {
    stubReducedMotion(false);
    vi.useFakeTimers();
    stubStage(recorder().ctx);
    const { container, unmount } = render(
      <StrictMode>
        <RoamScene data={viewFixture()} advance={vi.fn()} hold={vi.fn()} />
      </StrictMode>,
    );
    act(() => void vi.advanceTimersByTime(600));
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    // set up, torn down and set up again: still one name per star
    expect(texts(container, ".bb-roam-label")).toHaveLength(3);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
