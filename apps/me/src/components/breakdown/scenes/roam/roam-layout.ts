/**
 * The geometry behind Where You Roamed: turning the coordinates of a man's
 * AOs into points on the stage, and finding room for their names.
 */

import { captureException } from "@acme/observability/browser";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface LatLng {
  lat: number;
  lng: number;
}

/** A degree of latitude, in miles. */
const MILES_PER_DEGREE = 69.05;

/**
 * An empty stretch along one axis wider than this many miles is a journey:
 * he left town. Anything shorter is the town itself.
 */
export const JOURNEY_MILES = 50;

/** What one journey is drawn as, as a share of everything that is near. */
const JOURNEY_SHARE = 0.25;

/** Straight-line distance in miles between two points. */
export function milesBetween(a: LatLng, b: LatLng): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 3958.8 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

/** The same "random" numbers every time for the same seed. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  }
  return h >>> 0;
}

/**
 * A colour as the start of an rgba()/hsla() call, so that a frame can
 * finish it with an alpha: `prefix + 0.4 + ')'`.
 */
export function colorPrefix(color: string): string {
  const fn = /^(hsl|rgb)a?\(\s*([^)]+?)\s*\)$/i.exec(color.trim());
  if (fn?.[1] && fn[2]) {
    const parts = fn[2]
      .split(",")
      .slice(0, 3)
      .map((p) => p.trim());
    if (parts.length === 3) {
      return `${fn[1].toLowerCase()}a(${parts.join(", ")}, `;
    }
  }
  const hex = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (hex?.[1]) {
    const n = parseInt(hex[1], 16);
    return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, `;
  }
  return "rgba(246, 242, 234, ";
}

/** One axis with its near gaps squeezed, before the journeys have a length. */
interface Axis {
  /** The values in order along the axis, each with its place in the input. */
  order: { v: number; i: number }[];
  /** The gap after each value but the last, as it really is. */
  gaps: number[];
  /** The same gaps as drawn: squeezed if near, 0 for a journey. */
  drawn: number[];
  /** Everything near, as drawn, end to end. */
  town: number;
}

function squeezeNear(
  values: number[],
  maxGapShare: number,
  squeeze: number,
  journey: number,
): Axis {
  const order = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const gaps = order.slice(1).map((each, k) => each.v - (order[k]?.v ?? 0));
  const near = gaps.reduce((sum, gap) => (gap < journey ? sum + gap : sum), 0);
  const cap = near * maxGapShare;
  const drawn = gaps.map((gap) =>
    gap >= journey ? 0 : gap > cap ? cap + (gap - cap) * squeeze : gap,
  );
  return { order, gaps, drawn, town: drawn.reduce((sum, gap) => sum + gap, 0) };
}

/**
 * What a journey is drawn as, the same on every axis of one picture: a
 * share of the widest town, and never shorter than the widest gap in town.
 * With nothing near at all, every hop is a journey of about one unit.
 */
function journeyLeg(axes: Axis[]): number {
  const town = Math.max(...axes.map((axis) => axis.town));
  return (
    Math.max(town * JOURNEY_SHARE, ...axes.flatMap((axis) => axis.drawn)) || 1
  );
}

function positions(
  axis: Axis,
  leg: number,
  even: number,
  journey: number,
): number[] {
  const { order, gaps, drawn } = axis;
  const out = order.map(() => 0);
  const squeezed = [0];
  gaps.forEach((gap, k) => {
    const width =
      gap >= journey
        ? leg * (1 + 0.25 * Math.log10(gap / journey))
        : (drawn[k] ?? 0);
    squeezed.push((squeezed[k] ?? 0) + width);
  });
  const total = squeezed[squeezed.length - 1] ?? 0;
  if (total <= 0) return out;
  order.forEach((each, k) => {
    const rank = (k / (order.length - 1)) * total;
    out[each.i] = (squeezed[k] ?? 0) * (1 - even) + rank * even;
  });
  return out;
}

/**
 * Positions along one axis, redrawn so that the picture is readable rather
 * than to scale:
 * - a journey (an empty stretch of `journey` or more) is drawn as a fixed
 *   share of what is near, however long it really was, so a man with flags
 *   in two towns a thousand miles apart still sees both towns and not two
 *   dots. A longer journey is drawn a little longer than a shorter one;
 * - what is left is squeezed where it is empty: any gap wider than
 *   `maxGapShare` of the near range keeps only `squeeze` of what is over,
 *   so one AO out of town sits at the edge of the picture instead of
 *   shrinking everything else into a corner;
 * - and the result is blended with an even spacing (`even`, 0 to 1), which
 *   opens up the crowded middle.
 * The order along the axis never changes: what is west stays west.
 * @returns A position for each value, starting from 0
 */
export function compressGaps(
  values: number[],
  maxGapShare = 0.07,
  squeeze = 0.18,
  even = 0.3,
  journey = Infinity,
): number[] {
  const axis = squeezeNear(values, maxGapShare, squeeze, journey);
  return positions(axis, journeyLeg([axis]), even, journey);
}

/**
 * Longitudes on one unbroken axis. The axis is cut where the widest empty
 * stretch round the globe is, so flags on both sides of the 180th meridian
 * stay neighbours instead of landing on opposite edges.
 */
export function unwrapLongitudes(lngs: number[]): number[] {
  const sorted = [...lngs].sort((a, b) => a - b);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (first === undefined || last === undefined) return lngs;
  let widest = 360 - (last - first);
  let start = first;
  for (let k = 1; k < sorted.length; k++) {
    const here = sorted[k] ?? 0;
    const gap = here - (sorted[k - 1] ?? 0);
    if (gap > widest) {
      widest = gap;
      start = here;
    }
  }
  return lngs.map((lng) => (lng < start ? lng + 360 : lng));
}

/**
 * Lay latitude and longitude out inside a box: equirectangular (longitude
 * narrowed by the cosine of the latitude, so shapes keep their proportions),
 * squeezed where it is empty, and allowed to stretch a little along one axis
 * so a town that is wider than it is tall still fills a tall stage.
 *
 * Journeys are shortened only when there is a town to make room for: two or
 * more flags near each other. Lone flags, however far apart, are to scale.
 */
export function fitPoints(
  coords: LatLng[],
  area: Box,
  maxStretch = 1.7,
): Point[] {
  if (!coords.length) return [];
  const meanLat = coords.reduce((sum, c) => sum + c.lat, 0) / coords.length;
  const kx = Math.cos((meanLat * Math.PI) / 180) * MILES_PER_DEGREE;
  const town = coords.some((a, i) =>
    coords.slice(i + 1).some((b) => milesBetween(a, b) < JOURNEY_MILES),
  );
  const journey = town ? JOURNEY_MILES : Infinity;
  const across = squeezeNear(
    unwrapLongitudes(coords.map((c) => c.lng)).map((lng) => lng * kx),
    0.07,
    0.18,
    journey,
  );
  const down = squeezeNear(
    coords.map((c) => -c.lat * MILES_PER_DEGREE),
    0.07,
    0.18,
    journey,
  );
  const leg = journeyLeg([across, down]);
  const xs = positions(across, leg, 0.3, journey);
  const ys = positions(down, leg, 0.3, journey);
  const rx = Math.max(...xs);
  const ry = Math.max(...ys);
  let sx = rx > 0 ? area.w / rx : 0;
  let sy = ry > 0 ? area.h / ry : 0;
  const s = Math.min(sx || sy, sy || sx);
  sx = Math.min(sx, s * maxStretch);
  sy = Math.min(sy, s * maxStretch);
  const left = area.x + (area.w - rx * sx) / 2;
  const top = area.y + (area.h - ry * sy) / 2;
  return coords.map((_, i) => ({
    x: left + (xs[i] ?? 0) * sx,
    y: top + (ys[i] ?? 0) * sy,
  }));
}

/**
 * Ease apart points that would sit on top of each other (two AOs that meet
 * in the same park), keeping them inside the box.
 */
export function spread(
  points: { x: number; y: number; r: number }[],
  bounds: Box,
  gap = 1.5,
): void {
  for (let pass = 0; pass < 8; pass++) {
    let moved = false;
    for (const [i, a] of points.entries()) {
      for (let j = i + 1; j < points.length; j++) {
        const b = points[j];
        if (!b) continue;
        const want = (a.r + b.r) * 0.92 + gap;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dist = Math.sqrt(dx * dx + dy * dy);
        if (dist >= want) continue;
        if (dist < 0.01) {
          // exactly together: pick a direction that is always the same
          const angle = (i * 7 + j * 13) % 6;
          dx = Math.cos(angle);
          dy = Math.sin(angle);
          dist = 1;
        }
        // the smaller one gives way more
        const push = (want - dist) / dist;
        const shareA = b.r / (a.r + b.r);
        a.x -= dx * push * shareA;
        a.y -= dy * push * shareA;
        b.x += dx * push * (1 - shareA);
        b.y += dy * push * (1 - shareA);
        moved = true;
      }
    }
    for (const p of points) {
      p.x = Math.min(Math.max(p.x, bounds.x + p.r), bounds.x + bounds.w - p.r);
      p.y = Math.min(Math.max(p.y, bounds.y + p.r), bounds.y + bounds.h - p.r);
    }
    if (!moved) break;
  }
}

function overlap(a: Box, b: Box): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

function overlapAll(box: Box, obstacles: Box[]): number {
  let sum = 0;
  for (const o of obstacles) sum += overlap(box, o);
  return sum;
}

function keepInside(box: Box, bounds: Box): Box {
  return {
    x: Math.min(Math.max(box.x, bounds.x), bounds.x + bounds.w - box.w),
    y: Math.min(Math.max(box.y, bounds.y), bounds.y + bounds.h - box.h),
    w: box.w,
    h: box.h,
  };
}

function inside(box: Box, bounds: Box): boolean {
  return (
    box.x >= bounds.x &&
    box.y >= bounds.y &&
    box.x + box.w <= bounds.x + bounds.w &&
    box.y + box.h <= bounds.y + bounds.h
  );
}

/**
 * Find room for a name beside a star: right, left, under, over, the
 * corners, then the same a little farther out. The first spot that touches
 * nothing wins.
 * @param force Take the least bad spot when none is clear
 * @returns Where it goes, or null when there is no room and it isn't forced
 */
export function placeBeside(
  star: { x: number; y: number; r: number },
  w: number,
  h: number,
  obstacles: Box[],
  bounds: Box,
  force: boolean,
): Box | null {
  const { x, y, r } = star;
  const spots: Box[] = [];
  for (const g of [4, 10, 17]) {
    const d = (r + g) * 0.72;
    spots.push(
      { x: x + r + g, y: y - h / 2, w, h },
      { x: x - r - g - w, y: y - h / 2, w, h },
      { x: x - w / 2, y: y + r + g - 1, w, h },
      { x: x - w / 2, y: y - r - g - h + 1, w, h },
      { x: x + d, y: y + d - 2, w, h },
      { x: x + d, y: y - d - h + 2, w, h },
      { x: x - d - w, y: y + d - 2, w, h },
      { x: x - d - w, y: y - d - h + 2, w, h },
    );
  }
  let best: Box | null = null;
  let bestCost = Infinity;
  for (const [i, candidate] of spots.entries()) {
    const fits = inside(candidate, bounds);
    if (!fits && !force) continue;
    const spot = fits ? candidate : keepInside(candidate, bounds);
    // a spot that had to be pushed back in may now sit on its own star
    const own = fits
      ? 0
      : overlap(spot, { x: x - r, y: y - r, w: r * 2, h: r * 2 });
    const cost = overlapAll(spot, obstacles) + own * 2;
    if (cost === 0) return spot;
    // later spots are farther from the star: only take one if clearly better
    if (cost + i * 0.5 < bestCost) {
      bestCost = cost + i * 0.5;
      best = spot;
    }
  }
  return force ? best : null;
}

/**
 * Find room for a region's name near the middle of its AOs.
 * @returns Where it goes, or null when it would sit on something
 */
export function placeNear(
  cx: number,
  cy: number,
  w: number,
  h: number,
  obstacles: Box[],
  bounds: Box,
): Box | null {
  const offsets: [number, number][] = [
    [0, 0],
    [0, -20],
    [0, 20],
    [0, -36],
    [0, 36],
    [-34, -20],
    [34, -20],
    [-34, 20],
    [34, 20],
    [-60, 0],
    [60, 0],
    [0, -54],
    [0, 54],
    [-60, -36],
    [60, -36],
    [-60, 36],
    [60, 36],
  ];
  for (const [dx, dy] of offsets) {
    const spot = keepInside(
      { x: cx - w / 2 + dx, y: cy - h / 2 + dy, w, h },
      bounds,
    );
    if (overlapAll(spot, obstacles) === 0) return spot;
  }
  return null;
}

let measurer: CanvasRenderingContext2D | null = null;

/**
 * How wide a line of capitals in the condensed display face will be,
 * tracking included. Measured when the face has loaded; before that a
 * canvas would measure the fallback face, which is far wider, so it is
 * worked out from the face's average capital instead.
 */
export function textWidth(
  text: string,
  font: string,
  sizePx: number,
  letterSpacingPx: number,
): number {
  const tracking = letterSpacingPx * text.length;
  const estimate = text.length * sizePx * 0.47;
  let loaded = false;
  try {
    loaded = "fonts" in document && document.fonts.check(font);
  } catch (err) {
    // a font string the browser can't read: measure by estimate, and say so
    captureException(err);
    loaded = false;
  }
  if (!loaded) return estimate + tracking;
  measurer ??= document.createElement("canvas").getContext("2d");
  if (!measurer) return estimate + tracking;
  measurer.font = font;
  return measurer.measureText(text).width + tracking;
}

export function median(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const upper = sorted[mid];
  if (upper === undefined) return 0;
  return sorted.length % 2 ? upper : ((sorted[mid - 1] ?? upper) + upper) / 2;
}
