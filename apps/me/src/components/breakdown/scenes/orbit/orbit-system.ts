import type { ViewCrewMate } from "@/lib/breakdown/view";
import { ease, plural } from "../../motion";

/** One orbit's place in the system, in fractions of its diameter. */
interface RingSpec {
  /** Radius of the orbit. */
  r: number;
  /** Diameter of a face on it. */
  size: number;
  /** The most faces it holds. */
  cap: number;
  /** Its men carry their name and count. */
  label: boolean;
}

interface Layout {
  /** Diameter of the sun: his own face. */
  sun: number;
  /** The closest orbit of all, kept for the man who isn't named yet. */
  mystery?: { r: number; size: number };
  rings: RingSpec[];
}

/** One, two and three orbits of men, the smallest system first. */
type Layouts = readonly [Layout, Layout, Layout];

/*
 * Hand-set systems for one, two and three orbits of men, with and without
 * the secret one inside them. Every band of faces clears the next, the
 * outermost stays inside the stage, and a labelled orbit keeps room for
 * its chips.
 */
const OPEN: Layouts = [
  { sun: 0.3, rings: [{ r: 0.34, size: 0.16, cap: 5, label: true }] },
  {
    sun: 0.2,
    rings: [
      { r: 0.23, size: 0.113, cap: 4, label: true },
      { r: 0.375, size: 0.105, cap: 7, label: true },
    ],
  },
  {
    sun: 0.19,
    rings: [
      { r: 0.2265, size: 0.113, cap: 4, label: true },
      { r: 0.36, size: 0.08, cap: 5, label: false },
      { r: 0.456, size: 0.068, cap: 7, label: false },
    ],
  },
];

const SECRET: Layouts = [
  {
    sun: 0.23,
    mystery: { r: 0.2, size: 0.12 },
    rings: [{ r: 0.37, size: 0.15, cap: 5, label: true }],
  },
  {
    sun: 0.165,
    mystery: { r: 0.137, size: 0.083 },
    rings: [
      { r: 0.24, size: 0.1, cap: 4, label: true },
      { r: 0.372, size: 0.095, cap: 7, label: true },
    ],
  },
  {
    sun: 0.15,
    mystery: { r: 0.135, size: 0.08 },
    rings: [
      { r: 0.2415, size: 0.103, cap: 4, label: true },
      { r: 0.366, size: 0.074, cap: 5, label: false },
      { r: 0.455, size: 0.066, cap: 7, label: false },
    ],
  },
];

/** Seconds for one turn of each orbit of men, the closest first. */
const TURN = [84, 120, 164];
/** Where the first face of each orbit starts, in degrees. */
const START = [-58, 24, -14];
/** Seconds for one turn of the secret orbit. */
const MYSTERY_TURN = 26;

/** Milliseconds before the first man flies in, and between each after him. */
const FIRST_IN = 450;
const NEXT_IN = 130;
/** Milliseconds a man takes to fly in. */
const ARRIVE = 1500;

/** A man (or the mystery) on an orbit. */
interface OrbitBody {
  key: string;
  /** Null for the man who isn't named yet. */
  mate: ViewCrewMate | null;
  /** Where on the orbit he starts, in degrees. */
  angle: number;
  mystery: boolean;
  /** Milliseconds before he flies in. */
  delay: number;
  /** His name and count ride under his face. */
  label: boolean;
  aria: string;
}

interface OrbitRing {
  key: string;
  r: number;
  size: number;
  /** Seconds per turn, as CSS. */
  dur: string;
  /** Turns anticlockwise. */
  back: boolean;
  /** The secret orbit, inside all the others. */
  mystery: boolean;
  z: number;
  bodies: OrbitBody[];
}

export interface OrbitSystem {
  /** Diameter of the sun, as a fraction of the system's. */
  sun: number;
  /** The orbits with men on them, the closest first, then the secret one. */
  rings: OrbitRing[];
  /** How many men have a place here: every face, and the one held back. */
  shown: number;
  /** There is one man to keep back for the next scene. */
  secret: boolean;
  /** Milliseconds until the last face has landed, for what waits on that. */
  landed: number;
}

/** A man who isn't shown as a face: a spark in the belt. */
interface Mote {
  /** Distance from the sun, in diameters of the system. */
  r: number;
  angle: number;
  /** Radians a second. */
  speed: number;
  size: number;
  alpha: number;
  twinkle: number;
  phase: number;
  color: string;
  /** Milliseconds before it drifts in. */
  delay: number;
}

interface Star {
  x: number;
  y: number;
  size: number;
  alpha: number;
  twinkle: number;
  phase: number;
}

export interface OrbitDust {
  motes: Mote[];
  stars: Star[];
}

/** Where the dust is drawn: the stage in CSS pixels, and the system on it. */
export interface DustView {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  /** Diameter of the system. */
  d: number;
  cx: number;
  cy: number;
  /** Above and below these lines the words are: sparks step back. */
  dimAbove: number;
  dimBelow: number;
}

const WARM = "246, 242, 234";
const EMBER = "255, 179, 71";

/** The most sparks drawn, however many men he met. */
const MOST_MOTES = 420;

/** The same "random" picture for the same man, every time he comes back. */
export function seeded(text: string): () => number {
  let a = 2166136261;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 16777619);
  }
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Share `n` faces over orbits in proportion to what each can hold. */
export function distribute(n: number, caps: readonly number[]): number[] {
  const total = caps.reduce((sum, cap) => sum + cap, 0);
  const exact = caps.map((cap) => (n * cap) / total);
  const counts = exact.map(Math.floor);
  let left = n - counts.reduce((sum, count) => sum + count, 0);
  const order = exact
    .map((value, i) => ({
      i,
      cap: caps[i] ?? 0,
      frac: value - Math.floor(value),
    }))
    .sort((a, b) => b.frac - a.frac || b.i - a.i);
  for (const { i, cap } of order) {
    if (left <= 0) break;
    const count = counts[i] ?? 0;
    if (count < cap) {
      counts[i] = count + 1;
      left--;
    }
  }
  return counts;
}

const holds = (layout: Layout): number =>
  layout.rings.reduce((sum, ring) => sum + ring.cap, 0);

/**
 * Lay the men he posted with most out as a solar system around him: the
 * men he saw most on the closest orbit, in the smallest system that holds
 * them all. Men past what the biggest holds are left to the sparks.
 *
 * A man held back is left out of the faces, and the closest orbit of all
 * holds a man with no face yet: the next scene says who.
 * @param top The men he posted with most, most first
 * @param heldBack The one man to keep for the next scene, or null
 */
export function orbitSystem(
  top: readonly ViewCrewMate[],
  heldBack: ViewCrewMate | null = null,
): OrbitSystem {
  const others = top.filter((mate) => mate.key !== heldBack?.key);
  const layouts = heldBack ? SECRET : OPEN;
  const layout =
    [layouts[0], layouts[1]].find((each) => others.length <= holds(each)) ??
    layouts[2];
  const caps = layout.rings.map((ring) => ring.cap);
  const shown = others.slice(0, holds(layout));
  const counts = distribute(shown.length, caps);

  const rings: OrbitRing[] = [];
  let next = 0;
  layout.rings.forEach((spec, ringIndex) => {
    const n = counts[ringIndex] ?? 0;
    const bodies: OrbitBody[] = [];
    for (let i = 0; i < n; i++) {
      const mate = shown[next];
      if (!mate) break;
      bodies.push({
        key: mate.key,
        mate,
        mystery: false,
        angle: Math.round((START[ringIndex] ?? 0) + (i * 360) / n),
        delay: FIRST_IN + next * NEXT_IN,
        label: spec.label,
        aria: `${mate.displayName}, ${plural(mate.together, "beatdown")} together`,
      });
      next++;
    }
    if (!bodies.length) return;
    rings.push({
      key: `ring-${ringIndex}`,
      r: spec.r,
      size: spec.size,
      dur: `${TURN[ringIndex] ?? 120}s`,
      // with a secret orbit inside turning clockwise, the first orbit of
      // men turns against it; without one, it leads off clockwise itself
      back: ringIndex % 2 === (heldBack ? 0 : 1),
      mystery: false,
      z: 4 - ringIndex,
      bodies,
    });
  });
  const landed = FIRST_IN + Math.max(0, next - 1) * NEXT_IN + ARRIVE;

  if (heldBack && layout.mystery) {
    // he appears in the open, down and to the right of the sun, clear of
    // the names: so start his orbit wherever puts him there on cue
    const appears = landed - 500;
    rings.push({
      key: "mystery",
      r: layout.mystery.r,
      size: layout.mystery.size,
      dur: `${MYSTERY_TURN}s`,
      back: false,
      mystery: true,
      // under the named men: when he slips past one, the name stays whole
      z: 1,
      bodies: [
        {
          key: "?",
          mate: null,
          mystery: true,
          angle: Math.round(60 - (appears / (MYSTERY_TURN * 1000)) * 360),
          delay: appears,
          label: false,
          aria: "A man you posted with more than anyone. Not named yet.",
        },
      ],
    });
  }

  return {
    sun: layout.sun,
    rings,
    shown: next + (heldBack ? 1 : 0),
    secret: heldBack !== null,
    landed,
  };
}

/**
 * Make a spark for every man he met who isn't shown as a face, and a few
 * far stars behind them.
 * @param seed The same seed gives the same sky
 * @param others How many men he met beyond the faces
 * @param sun Diameter of the sun, as a fraction of the system's
 */
export function orbitDust(
  seed: string,
  others: number,
  sun: number,
): OrbitDust {
  const random = seeded(seed);
  const count = Math.min(Math.max(Math.floor(others), 0), MOST_MOTES);

  const inner = sun / 2 + 0.05;
  const motes: Mote[] = [];
  for (let i = 0; i < count; i++) {
    // most of them in the belt beyond the faces, some drifting among them
    const among = random() < 0.4;
    const r = among
      ? inner + (0.5 - inner) * Math.sqrt(random())
      : 0.5 + 0.3 * Math.pow(random(), 1.5);
    const big = random() < 0.12;
    motes.push({
      r,
      angle: random() * Math.PI * 2,
      speed: 0.022 * Math.pow(0.5 / r, 1.5) * (0.8 + random() * 0.4),
      size: big ? 1.7 + random() * 0.6 : 0.8 + random() * 0.7,
      alpha: (among ? 0.3 : 0.45) + random() * 0.45,
      twinkle: 0.4 + random() * 1.4,
      phase: random() * Math.PI * 2,
      color: random() < 0.3 ? EMBER : WARM,
      delay: 300 + random() * 2400,
    });
  }

  const stars: Star[] = [];
  for (let i = 0; i < (count ? 46 : 70); i++) {
    stars.push({
      x: random(),
      y: random(),
      size: 0.5 + random() * 0.5,
      // with no sparks to look at, the far stars come up a little
      alpha: (0.1 + random() * 0.2) * (count ? 1 : 1.7),
      twinkle: 0.3 + random() * 0.9,
      phase: random() * Math.PI * 2,
    });
  }

  return { motes, stars };
}

/**
 * Draw the stars and the sparks drifting round the sun.
 * @param elapsed Milliseconds since the scene began
 * @param settled Skip the fly-in and the twinkle: the still picture
 */
export function drawDust(
  view: DustView,
  dust: OrbitDust,
  elapsed: number,
  settled: boolean,
): void {
  const { ctx, w, h, d, cx, cy, dimAbove, dimBelow } = view;
  const seconds = elapsed / 1000;
  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = `rgb(${WARM})`;
  for (const star of dust.stars) {
    ctx.globalAlpha =
      star.alpha *
      (settled
        ? 1
        : 0.65 + 0.35 * Math.sin(seconds * star.twinkle + star.phase));
    ctx.fillRect(star.x * w, star.y * h, star.size, star.size);
  }

  for (const mote of dust.motes) {
    const p = settled
      ? 1
      : ease.outCubic(Math.min(Math.max((elapsed - mote.delay) / 1900, 0), 1));
    if (p <= 0) continue;
    // it spirals in from beyond the stage
    const r = (mote.r + (1 - p) * 0.6) * d;
    const angle = mote.angle + mote.speed * seconds - (1 - p) * 1.5;
    const x = cx + Math.cos(angle) * r;
    const y = cy + Math.sin(angle) * r;
    if (x < -3 || x > w + 3 || y < -3 || y > h + 3) continue;
    let alpha =
      mote.alpha *
      p *
      (settled
        ? 1
        : 0.72 + 0.28 * Math.sin(seconds * mote.twinkle + mote.phase));
    // behind the words and the frame's own controls, they step back
    if (y > dimBelow - 6) {
      alpha *= 0.4;
    } else if (y < dimAbove - 4) {
      alpha *= 0.3;
    }
    ctx.globalAlpha = alpha;
    ctx.fillStyle = `rgb(${mote.color})`;
    ctx.beginPath();
    ctx.arc(x, y, mote.size, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}
