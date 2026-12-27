import type { BreakdownView } from "@/lib/breakdown/view";
import type { Box, LatLng } from "./roam-layout";
import {
  colorPrefix,
  fitPoints,
  hashString,
  JOURNEY_MILES,
  median,
  milesBetween,
  placeBeside,
  placeNear,
  seededRandom,
  spread,
} from "./roam-layout";

/**
 * Where You Roamed, worked out: which star is which AO, the order they
 * light in, what the words say, and (once the stage has a size) where
 * every star and every name goes.
 */

const TAU = Math.PI * 2;
/** The dim sky has faded in. */
export const SKY_MS = 900;
/** His first AO lights, and the tracing takes this long at most. */
export const ROUTE_AT = 800;
const ROUTE_MS = 2800;
const SEGMENT_MAX_MS = 650;
/** "Time" for a picture that doesn't move: everything has landed. */
export const STILL = 1e9;

/** No more region chips than this under the map, the rest as a count. */
const MAX_CHIPS = 6;
/** With fewer located AOs than this, the map is drawn smaller. */
const FEW = 6;
/** Room the home star wants round it, in px on a phone-sized stage. */
const HOME_CLEAR = 44;
/** A name on the map longer than this is cut short. */
const NAME_MAX = 24;

const COUNT_WORDS = [
  "No",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Eleven",
  "Twelve",
];

/** One of his AOs, before it has a place on the stage. */
interface RoamStar {
  key: string;
  name: string;
  color: string;
  /** Its colour, ready for an alpha: see colorPrefix. */
  c: string;
  coords: LatLng;
  region: string | null;
  posts: number;
  home: boolean;
  /** He came a long way to get here: the line to it is a journey. */
  journey: boolean;
  /** When it lights, in ms into the scene. */
  litAt: number;
  /** What the count reads once it has lit. */
  count: number;
  phase: number;
}

/** A speck of the far sky: nobody's AO. Positions are 0 to 1 of the stage. */
interface Dust {
  x: number;
  y: number;
  r: number;
  a: number;
  speed: number;
  phase: number;
}

export interface RoamPlan {
  year: number;
  /** His located AOs, most posts first. */
  stars: RoamStar[];
  /** Indexes into `stars`, in the order he first got to each. */
  order: number[];
  /** How long the line takes from one AO to the next. */
  segmentMs: number;
  /** The last AO lights. */
  routeEnd: number;
  /** When the words under the map come up. */
  factsDelay: number;
  /** Every AO he posted at, on the map or not. */
  aosCount: number;
  regionLine: string;
  /** Miles between his two farthest flags, or 0 when it isn't worth saying. */
  spanMiles: number;
  chips: { label: string; posts: number }[];
  /** Regions past the last chip. */
  moreRegions: number;
  /** The chip for AOs of his that have no place on a map. */
  offMap: string;
  /** For a screen reader: the map, in words. */
  inWords: string;
  dust: Dust[];
}

/** "+ Summit, off the map" */
function offMapChip(names: string[]): string {
  const [first, second] = names;
  if (first === undefined) return "";
  if (second === undefined) return `+ ${first}, off the map`;
  if (names.length === 2 && first.length + second.length <= 26) {
    return `+ ${first} & ${second}, off the map`;
  }
  return `+ ${first} and ${names.length - 1} more, off the map`;
}

export function buildRoam(data: BreakdownView): RoamPlan {
  const { map } = data;
  const random = seededRandom(hashString(data.pax.displayName + data.year));
  const homeKey = map.aos.some((ao) => ao.key === data.home.key)
    ? data.home.key
    : map.aos[0]?.key;

  // The order he got to them. Anything he posted at that the route doesn't
  // mention goes on the end, so nothing of his stays dark.
  const indexOf = new Map(map.aos.map((ao, i) => [ao.key, i]));
  const order: number[] = [];
  const reached = new Map<number, number>();
  const offMap: string[] = [];
  map.route.forEach((stop, at) => {
    const i = indexOf.get(stop.key);
    if (i === undefined) {
      offMap.push(stop.name);
    } else if (!reached.has(i)) {
      reached.set(i, at + 1);
      order.push(i);
    }
  });
  map.aos.forEach((_, i) => {
    if (!order.includes(i)) order.push(i);
  });

  const aosCount = Math.max(data.totals.aos, map.aos.length);
  const hops = Math.max(order.length - 1, 0);
  const segmentMs = hops ? Math.min(SEGMENT_MAX_MS, ROUTE_MS / hops) : 0;
  const routeEnd = ROUTE_AT + hops * segmentMs;

  // The count goes up as each lights, never back, and ends on all of them
  const litAt = new Map<number, number>();
  const counts = new Map<number, number>();
  const journeys = new Set<number>();
  let count = 0;
  order.forEach((i, step) => {
    count = Math.min(Math.max(count, reached.get(i) ?? 0), aosCount);
    if (step === order.length - 1) count = aosCount;
    litAt.set(i, ROUTE_AT + step * segmentMs);
    counts.set(i, count);
    const from = map.aos[order[step - 1] ?? -1];
    const to = map.aos[i];
    if (from && to && milesBetween(from.coords, to.coords) >= JOURNEY_MILES) {
      journeys.add(i);
    }
  });

  const stars: RoamStar[] = map.aos.map((ao, i) => ({
    key: ao.key,
    name: ao.name,
    color: ao.color,
    c: colorPrefix(ao.color),
    coords: ao.coords,
    region: ao.regionLabel,
    posts: ao.posts,
    home: ao.key === homeKey,
    journey: journeys.has(i),
    litAt: litAt.get(i) ?? ROUTE_AT,
    count: counts.get(i) ?? aosCount,
    phase: random() * TAU,
  }));

  const dustRandom = seededRandom(hashString(data.pax.displayName) + 7);
  const dust: Dust[] = Array.from({ length: 90 }, () => ({
    x: dustRandom(),
    y: dustRandom() * 0.9,
    r: 0.35 + dustRandom() * 0.75,
    a: 0.1 + dustRandom() * 0.28,
    speed: 0.0006 + dustRandom() * 0.0016,
    phase: dustRandom() * TAU,
  }));

  const regions = Math.max(data.totals.regions, map.regions.length);
  const only = map.regions[0];
  // "All" only when every AO of his has a region on record
  const regionLine =
    regions >= 2
      ? `${COUNT_WORDS[regions] ?? regions} regions.`
      : only && data.aos.every((ao) => ao.regionLabel !== null)
        ? `All in ${only.label}.`
        : "";
  // Past the limit the last chip's place goes to the count of the rest
  const shown =
    map.regions.length > MAX_CHIPS ? MAX_CHIPS - 1 : map.regions.length;

  return {
    year: data.year,
    stars,
    order,
    segmentMs,
    routeEnd,
    factsDelay: Math.round(routeEnd - 250),
    aosCount,
    regionLine,
    spanMiles: stars.length >= 2 && map.spanMiles > 5 ? map.spanMiles : 0,
    chips: map.regions.slice(0, shown),
    moreRegions: map.regions.length - shown,
    offMap: offMapChip(offMap),
    inWords: `You posted at ${data.aos
      .map((ao) => `${ao.name} (${ao.posts})`)
      .join(", ")}.`,
    dust,
  };
}

/** The star with a place on the map. Positions are in the map's own box. */
export interface PlacedStar extends RoamStar {
  x: number;
  y: number;
  r: number;
  /** When it joins the dim sky, in ms into the scene. */
  skyAt: number;
}

export interface MapLabel {
  key: string;
  name: string;
  /**
   * The edge of the name that faces its star, and which edge that is: the
   * name is hung from there, so it sits tight against the star however
   * wide the text turns out to be.
   */
  x: number;
  y: number;
  shift: "0" | "-50%" | "-100%";
  home: boolean;
  color: string | null;
}

export interface RegionMark {
  label: string;
  x: number;
  y: number;
}

/** The stage and, inside it, the box the map is drawn in. */
export interface RoamStage {
  w: number;
  h: number;
  /** The map's corner on the stage, and its size. */
  ox: number;
  oy: number;
  mw: number;
  mh: number;
}

export interface Sky extends RoamStage {
  stars: PlacedStar[];
  /** The same stars in the order they light. */
  stops: PlacedStar[];
  segmentMs: number;
  routeEnd: number;
  dust: Dust[];
  labels: MapLabel[];
  regions: RegionMark[];
}

/**
 * How wide a line of capitals in the display face is.
 * @param weight The font weight, as in CSS
 */
export type Measure = (
  text: string,
  weight: number,
  sizePx: number,
  letterSpacingPx: number,
) => number;

const clip = (name: string): string =>
  name.length > NAME_MAX ? `${name.slice(0, NAME_MAX - 1).trimEnd()}…` : name;

/** Where every star and every name goes on a stage of this size. */
export function layoutRoam(
  plan: RoamPlan,
  stage: RoamStage,
  measure: Measure,
): Sky {
  const { mw, mh } = stage;
  const k = Math.min(Math.max(stage.w / 390, 0.85), 1.15);

  const most = Math.max(1, ...plan.stars.map((s) => s.posts));
  const coords = plan.stars.map((s) => s.coords);
  // A handful of flags would be flung into the corners: draw them closer in
  const inset = Math.max(0, FEW - coords.length) * 0.04;
  const padX = 34 * k + mw * inset;
  const padY = 24 + mh * inset;
  let area: Box = { x: padX, y: padY, w: mw - padX * 2, h: mh - padY * 2 };
  let points = fitPoints(coords, area);
  // Home throws rings and rays: keep them off the headline and the edges
  const home = points[plan.stars.findIndex((s) => s.home)];
  if (home) {
    const clear = HOME_CLEAR * k;
    const left = Math.max(0, clear - home.x);
    const right = Math.max(0, clear - (mw - home.x));
    const top = Math.max(0, clear - home.y);
    const bottom = Math.max(0, clear - (mh - home.y));
    if (left || right || top || bottom) {
      area = {
        x: area.x + left,
        y: area.y + top,
        w: Math.max(area.w - left - right, 1),
        h: Math.max(area.h - top - bottom, 1),
      };
      points = fitPoints(coords, area);
    }
  }
  const stars: PlacedStar[] = plan.stars.map((s, i) => ({
    ...s,
    x: points[i]?.x ?? mw / 2,
    y: points[i]?.y ?? mh / 2,
    r: (3 + 7 * Math.pow(s.posts / most, 0.6)) * k,
    skyAt: 0,
  }));
  spread(stars, { x: 10, y: 8, w: mw - 20, h: mh - 16 });
  for (const s of stars) s.skyAt = 80 + (s.x / mw) * 500;

  // Names. The ones that matter most get first pick of the room.
  const bounds: Box = { x: 6, y: 0, w: mw - 12, h: mh };
  const obstacles: Box[] = stars.map((s) => {
    const r = s.r + 1.5;
    return { x: s.x - r, y: s.y - r, w: r * 2, h: r * 2 };
  });
  const wanted = stars
    .slice()
    .sort((a, b) => Number(b.home) - Number(a.home) || b.posts - a.posts);
  const labels: MapLabel[] = [];
  wanted.forEach((s, rank) => {
    const size = s.home ? 14 : 11;
    const name = clip(s.name);
    const tw =
      Math.ceil(
        measure(name.toUpperCase(), s.home ? 700 : 600, size, size * 0.05) *
          1.04,
      ) + 2;
    const spot = placeBeside(s, tw, size + 1, obstacles, bounds, rank < 3);
    if (!spot) return;
    obstacles.push({
      x: spot.x - 2,
      y: spot.y - 1,
      w: spot.w + 4,
      h: spot.h + 2,
    });
    const middle = spot.x + spot.w / 2;
    const side = middle < s.x - 3 ? -1 : middle > s.x + 3 ? 1 : 0;
    labels.push({
      key: s.key,
      name,
      x: Math.round(
        side < 0 ? spot.x + spot.w - 1 : side > 0 ? spot.x + 1 : middle,
      ),
      y: Math.round(spot.y * 2) / 2,
      shift: side < 0 ? "-100%" : side > 0 ? "0" : "-50%",
      home: s.home,
      color: s.home ? s.color : null,
    });
  });

  // The regions' names, faint, wherever their AOs gather and there is room.
  // The region with the most of his AOs asks first: it has the least room.
  const members = new Map<string, PlacedStar[]>();
  for (const s of stars) {
    if (s.region === null) continue;
    members.set(s.region, [...(members.get(s.region) ?? []), s]);
  }
  const regionBounds: Box = { x: 10, y: 2, w: mw - 20, h: mh - 4 };
  const regions: RegionMark[] = [];
  const byMost = [...members.entries()].sort(
    (a, b) => b[1].length - a[1].length,
  );
  for (const [label, its] of byMost) {
    const tw = Math.ceil(
      measure(label.toUpperCase(), 700, 12, 12 * 0.26) * 1.04,
    );
    if (tw > regionBounds.w) continue;
    const spot = placeNear(
      median(its.map((s) => s.x)),
      median(its.map((s) => s.y)),
      tw,
      13,
      obstacles,
      regionBounds,
    );
    if (!spot) continue;
    obstacles.push({
      x: spot.x - 4,
      y: spot.y - 3,
      w: spot.w + 8,
      h: spot.h + 6,
    });
    regions.push({ label, x: Math.round(spot.x), y: Math.round(spot.y) });
  }

  return {
    ...stage,
    stars,
    stops: plan.order.flatMap((i) => {
      const star = stars[i];
      return star ? [star] : [];
    }),
    segmentMs: plan.segmentMs,
    routeEnd: plan.routeEnd,
    dust: plan.dust,
    labels,
    regions,
  };
}

/**
 * What the count reads at a moment of the scene.
 * @param all Every AO he posted at: what it reads with no star to wait for
 */
export function countShown(sky: Sky, t: number, all: number): number {
  if (!sky.stops.length) return all;
  let count = 0;
  for (const s of sky.stops) {
    if (t >= s.litAt) count = s.count;
  }
  return count;
}
