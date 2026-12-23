/**
 * Turns twelve monthly numbers into the outline of a range of hills.
 *
 * A profile is a row of heights, evenly spaced from the left edge of
 * January to the right edge of December, {@link SAMPLES_PER_MONTH} to a
 * month. The range follows the months the way a ridge follows its tops: a
 * smooth line through each month's height, pinched into a knob over each
 * month, then chipped at so that it reads as rock and not as a chart.
 */

export const SAMPLES_PER_MONTH = 16;

/** A height from a row of them; nothing where the row has run out. */
const at = (values: readonly number[], i: number): number => values[i] ?? 0;

/** A random number generator that gives the same run for the same text. */
export function seeded(text: string, salt = 0): () => number {
  let h = (2166136261 ^ salt) >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface RidgeOptions {
  /** Slide the whole range sideways, in months. */
  shift: number;
  /** How deep the notches between one month's top and the next go, 0 to 1. */
  notch: number;
  /** How much the line is chipped at, 0 to 1. */
  crag: number;
  /** How fine the chipping is: bumps per month. */
  grain: number;
  /** The height of the rolling ground where there is nothing, 0 to 1. */
  ground: number;
  /**
   * The month that must stand clear as the highest point: it is left
   * unchipped and comes to a point. Leave out for a range with no summit.
   */
  summit?: number;
}

/**
 * A smooth curve through evenly spaced heights that never rises above the
 * higher of two neighbours or dips below the lower (so a flat stretch stays
 * flat, and a top stays the top).
 * @param ys Heights at x = 0, 1, 2...
 */
function through(ys: readonly number[]): (x: number) => number {
  const n = ys.length;
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) slope.push(at(ys, i + 1) - at(ys, i));
  const tangent: number[] = [at(slope, 0)];
  for (let i = 1; i < n - 1; i++) {
    const before = at(slope, i - 1);
    const after = at(slope, i);
    tangent.push(before * after <= 0 ? 0 : (before + after) / 2);
  }
  tangent.push(at(slope, n - 2));
  for (let i = 0; i < n - 1; i++) {
    const rise = at(slope, i);
    if (rise === 0) {
      tangent[i] = 0;
      tangent[i + 1] = 0;
      continue;
    }
    const a = at(tangent, i) / rise;
    const b = at(tangent, i + 1) / rise;
    const size = a * a + b * b;
    if (size > 9) {
      const limit = 3 / Math.sqrt(size);
      tangent[i] = limit * a * rise;
      tangent[i + 1] = limit * b * rise;
    }
  }
  return (x: number) => {
    const i = Math.min(Math.max(Math.floor(x), 0), n - 2);
    const t = Math.min(Math.max(x - i, 0), 1);
    const t2 = t * t;
    const t3 = t2 * t;
    return (
      (2 * t3 - 3 * t2 + 1) * at(ys, i) +
      (t3 - 2 * t2 + t) * at(tangent, i) +
      (-2 * t3 + 3 * t2) * at(ys, i + 1) +
      (t3 - t2) * at(tangent, i + 1)
    );
  };
}

/**
 * @param values One height per month, each 0 to 1
 * @param random From {@link seeded}
 * @returns Heights from 0 to 1; with a summit, its top is the highest of
 *     them, and is 1 only when the values reach that high
 */
export function ridgeProfile(
  values: readonly number[],
  random: () => number,
  options: RidgeOptions,
): number[] {
  const months = values.length;
  const lattice: number[] = [];
  for (let i = 0; i < 256; i++) lattice.push(random());
  // straight lines between random heights: facets, not waves
  const noise = (x: number) => {
    const i = Math.floor(x);
    const f = x - i;
    const a = at(lattice, i & 255);
    const b = at(lattice, (i + 1) & 255);
    return a + (b - a) * f;
  };
  const offsets = [random() * 50, random() * 50, random() * 50];

  // The range runs on past both edges of the picture, falling away
  const line = through([
    at(values, 0) * 0.45,
    ...values,
    at(values, months - 1) * 0.45,
  ]);
  // one notch for each gap between two months' tops, no two alike
  const notches: number[] = [];
  for (let i = 0; i <= months; i++) {
    notches.push(options.notch * (0.25 + random() * 1.1));
  }

  const out: number[] = [];
  const count = months * SAMPLES_PER_MONTH;
  for (let s = 0; s <= count; s++) {
    // in months, measured from the middle of the month before January
    const u = s / SAMPLES_PER_MONTH - options.shift + 0.5;
    const gap = Math.min(Math.max(Math.floor(u), 0), months);
    const into = Math.min(Math.max(u - gap, 0), 1);
    let height = Math.max(line(u), 0);
    height *= 1 - at(notches, gap) * Math.pow(Math.sin(Math.PI * into), 2);

    const rough =
      0.6 * noise(u * options.grain + at(offsets, 0)) +
      0.4 * noise(u * options.grain * 2.7 + at(offsets, 1));
    let chip = options.crag * rough;
    if (options.summit !== undefined) {
      // leave the summit alone, and draw it up to a point
      const away = Math.abs(u - (options.summit + 1));
      chip *= Math.min(1, away / 0.35);
      height *= 1 + 0.045 * Math.pow(Math.max(0, 1 - away / 0.45), 1.6);
    }
    height *= 1 - chip;

    const ground =
      options.ground * (0.55 + 0.9 * noise(u * 1.7 + at(offsets, 2)));
    out.push(ground + (1 - ground) * height);
  }
  if (options.summit !== undefined) {
    const top = Math.max(...out);
    if (top > 0) return out.map((height) => (height / top) * Math.min(top, 1));
  }
  return out;
}

/** Each month averaged with those around it, for a range further off. */
export function smoothed(values: readonly number[], reach = 1): number[] {
  return values.map((_, i) => {
    let sum = 0;
    let weight = 0;
    for (let k = -reach; k <= reach; k++) {
      const w = reach + 1 - Math.abs(k);
      sum += w * at(values, Math.min(Math.max(i + k, 0), values.length - 1));
      weight += w;
    }
    return sum / weight;
  });
}
