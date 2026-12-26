import { fitCanvas } from "../../motion";

/**
 * The pile of embers behind The Count: one glowing dot per post, dropped in
 * the order he posted them and stacked the way cannonballs are, each one
 * resting on the two beneath it.
 *
 * Everything is worked out from the clock the scene hands to `frame`, so a
 * resize (or a tab coming back) picks up exactly where it should be.
 */

type Rgb = [number, number, number];

/** Rows of a hexagonal stack sit this much of a dot above each other. */
const HEX = Math.sqrt(3) / 2;
/** How long a dot wobbles after it lands, before it is part of the pile. */
const SETTLE = 340;
/** How long the pile lights up for when the last one lands. */
const IGNITE = 1100;

const EMBER: Rgb = [255, 122, 61];
const EMBER_HOT: Rgb = [255, 190, 110];

export interface Slot {
  /** Half dot-widths from the middle of the pile. */
  hx: number;
  /** Rows up from the ground. */
  row: number;
}

interface Ember {
  slot: Slot;
  color: string;
  /** When it lands, and how long it falls for, in ms. */
  land: number;
  fall: number;
  /** 0 to 1, its own for good: phase, sway, where it falls from. */
  seed: number;
  drift: number;
  /** Where it rests. */
  x: number;
  y: number;
}

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  size: number;
  phase: number;
  /** A burst spark is thrown and falls back; the others float up. */
  thrown: boolean;
}

export interface EmberPileOptions {
  canvas: HTMLCanvasElement;
  /** The box the pile sits in: it rests on the bottom edge of it. */
  pit: HTMLElement;
  /** One colour per dot, in the order they drop. */
  colors: string[];
  /** Called as dots land, with how many have. */
  onCount: (landed: number) => void;
  /** Called once, when the last one lands. */
  onLanded: () => void;
}

/** The same "random" numbers every time, so a replay is the same pile. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rgba = (c: Rgb, a: number) => `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`;

const mix = (c: Rgb, to: Rgb, t: number): Rgb => [
  Math.round(c[0] + (to[0] - c[0]) * t),
  Math.round(c[1] + (to[1] - c[1]) * t),
  Math.round(c[2] + (to[2] - c[2]) * t),
];

/**
 * When each of `n` dots lands, in ms from the start. The first few plink in
 * one at a time, the middle pours, and the last few slow down again so the
 * final one lands on its own. The whole drop takes about the same time
 * whatever the count.
 */
export function landingTimes(n: number): number[] {
  if (n <= 0) return [];
  if (n === 1) return [1500];
  if (n <= 3) {
    const few: number[] = [];
    for (let i = 0; i < n; i++) few.push(950 + i * 560);
    return few;
  }
  const first = 780;
  const end = Math.min(3600, 2100 + n * 45);
  const span = end - first;
  const extra: number[] = [0];
  let extras = 0;
  for (let i = 1; i < n; i++) {
    const gap =
      150 * Math.exp(-(i - 1) / 2.2) + 200 * Math.exp(-(n - 1 - i) / 1.6);
    extra.push(gap);
    extras += gap;
  }
  const scale = extras > span * 0.6 ? (span * 0.6) / extras : 1;
  const base = (span - extras * scale) / (n - 1);
  const times = [first];
  let at = first;
  for (const gap of extra.slice(1)) {
    at = at + base + gap * scale;
    times.push(at);
  }
  times[n - 1] = end;
  return times;
}

const slotId = (slot: Slot) => slot.row * 4096 + slot.hx + 2048;

/** The piles too small to work out: one, two side by side, two and one. */
const TINY: number[][] = [[1], [2], [2, 1]];

/**
 * How many dots go in each row, from the ground up: a flat-topped pyramid,
 * racked the way cannonballs are. Of the ones that hold exactly `n`, it is
 * the one that sits squarest (its top row full, or at least centred) and is
 * nearest the shape asked for.
 */
function pyramid(n: number, aspect: number): number[] {
  if (n <= 3) return TINY[n - 1] ?? [];
  // the two small counts that make a whole triangle should be one
  if (n === 6) return [3, 2, 1];
  if (n === 10) return [4, 3, 2, 1];
  let best: number[] = [n];
  let bestScore = Infinity;
  for (let base = 2; base <= n; base++) {
    const counts: number[] = [];
    let left = n;
    for (let row = base; row > 0 && left > 0; row--) {
      const take = Math.min(row, left);
      counts.push(take);
      left -= take;
    }
    if (left > 0) continue;
    const rows = counts.length;
    const top = counts[rows - 1] ?? 1;
    const under = counts[rows - 2] ?? 0;
    const lopsided = rows > 1 && (under - top) % 2 === 0;
    const gap = rows > 1 ? (under - 1 - top) / under : 0;
    const shape = base / (1 + (rows - 1) * HEX);
    const score =
      (lopsided ? 0.5 / top : 0) +
      gap * 0.5 +
      1.3 * Math.abs(Math.log(shape / aspect));
    if (score < bestScore) {
      bestScore = score;
      best = counts;
    }
  }
  return best;
}

/**
 * The order to drop the dots of a pile in: it heaps up from the middle out
 * like anything poured, never one dot before the two it rests on, and the
 * top row goes on last.
 * @param ground The bottom row
 * @param within Every slot of the pile, by its id
 * @param half Half the bottom row, in dots
 * @param rows How many rows it has
 */
function pour(
  ground: Slot[],
  within: Set<number>,
  half: number,
  rows: number,
): Slot[] {
  const n = within.size;
  const height = (slot: Slot) =>
    (1.2 * slot.row) / rows + Math.pow(slot.hx / 2 / half, 2);
  const placed = new Set<number>();
  const open = ground.map((slot) => ({ ...slot, key: height(slot) }));
  const out: Slot[] = [];
  /** Which side has had more, so that ties go to the other. */
  let lean = 0;
  while (out.length < n) {
    let slot = open[0];
    if (!slot) break;
    let best = 0;
    open.forEach((a, i) => {
      const b = open[best];
      if (!b || i === 0) return;
      const d = a.key - b.key;
      if (d < -1e-9) {
        best = i;
      } else if (d <= 1e-9) {
        const ax = Math.abs(a.hx);
        const bx = Math.abs(b.hx);
        if (ax < bx || (ax === bx && a.hx * lean < b.hx * lean)) best = i;
      }
    });
    slot = open.splice(best, 1)[0] ?? slot;
    placed.add(slotId(slot));
    lean += Math.sign(slot.hx);
    out.push({ hx: slot.hx, row: slot.row });
    // it may be the second of the two that a slot above was waiting for
    for (const side of [-1, 1]) {
      if (!placed.has(slotId({ hx: slot.hx + 2 * side, row: slot.row }))) {
        continue;
      }
      const above = { hx: slot.hx + side, row: slot.row + 1 };
      if (!within.has(slotId(above))) continue;
      open.push({ ...above, key: height(above) });
    }
  }
  return out;
}

/**
 * Where each of `n` dots rests, in the order they land: a tidy pile, every
 * row centred on the one under it, that grows from the middle out.
 * @param aspect How wide the finished heap should be for its height
 */
export function stack(n: number, aspect: number): Slot[] {
  if (n <= 0) return [];
  const counts = pyramid(n, aspect);
  const base = counts[0] ?? 1;

  // each row sits in the dips of the one below, as near its middle as the
  // dips allow: when it can't be dead centre, take turns being off each way
  const slots: Slot[] = [];
  let start = -(base - 1);
  let turn = false;
  let under = base;
  counts.forEach((count, row) => {
    if (row > 0) {
      const spare = under - 1 - count;
      let skip = Math.floor(spare / 2);
      if (spare % 2) {
        if (turn) skip++;
        turn = !turn;
      }
      start += 1 + 2 * skip;
    }
    for (let i = 0; i < count; i++) slots.push({ hx: start + 2 * i, row });
    under = count;
  });
  return pour(
    slots.filter((slot) => slot.row === 0),
    new Set(slots.map(slotId)),
    Math.max(1, base / 2),
    counts.length,
  );
}

export class EmberPile {
  /** When the last dot lands, in ms. */
  readonly end: number;

  private readonly canvas: HTMLCanvasElement;
  private readonly pit: HTMLElement;
  private readonly onCount: (landed: number) => void;
  private readonly onLanded: () => void;
  private readonly embers: Ember[];
  private readonly rgb = new Map<string, Rgb>();
  private readonly random = seeded(2026);

  private ctx: CanvasRenderingContext2D | null = null;
  /** Canvas pixels per CSS pixel. */
  private ratio = 1;
  private width = 0;
  private height = 0;
  private measured = "";

  /** The pile's box: left edge, width, the ground, and its middle. */
  private left = 0;
  private boxWidth = 0;
  private ground = 0;
  private middle = 0;
  /** A dot's size, and the radius it is drawn at. */
  private size = 0;
  private radius = 0;

  private bodies = new Map<string, HTMLCanvasElement>();
  private halos = new Map<string, HTMLCanvasElement>();
  /** How much glow a colour can take before it washes out to white. */
  private takes = new Map<string, number>();
  private hot: HTMLCanvasElement | null = null;
  /** The dots that have stopped moving, drawn once. */
  private layer: HTMLCanvasElement | null = null;
  private layerBox = { x: 0, y: 0, w: 0, h: 0 };

  private landed = 0;
  private baked = 0;
  private sparks: Spark[] = [];
  private sinceSpark = 0;
  private skipped = false;
  private owed = 0;

  constructor(options: EmberPileOptions) {
    this.canvas = options.canvas;
    this.pit = options.pit;
    this.onCount = options.onCount;
    this.onLanded = options.onLanded;

    const n = options.colors.length;
    const times = landingTimes(n);
    this.end = times[n - 1] ?? 0;
    const random = seeded(n * 7919 + 17);
    this.embers = options.colors.map((color, i) => {
      const last = i === n - 1;
      const seed = random();
      return {
        slot: { hx: 0, row: 0 },
        color,
        land: times[i] ?? this.end,
        // the few, and the last of the many, take their time
        fall: n === 1 ? 1150 : n <= 3 ? 820 : last ? 860 : 520 + seed * 160,
        seed,
        drift: random() * 2 - 1,
        x: 0,
        y: 0,
      };
    });
  }

  get count(): number {
    return this.embers.length;
  }

  /**
   * Measure the canvas and the pit, and work out where everything rests.
   * Cheap to call again; does nothing when no size has changed.
   * @returns Whether anything changed
   */
  layout(): boolean {
    const { canvas, pit } = this;
    const width = canvas.offsetWidth;
    const height = canvas.offsetHeight;
    if (!width || !height) return false;
    const box = {
      x: pit.offsetLeft - canvas.offsetLeft,
      y: pit.offsetTop - canvas.offsetTop,
      w: pit.offsetWidth,
      h: pit.offsetHeight,
    };
    const measured = [width, height, box.x, box.y, box.w, box.h].join();
    if (measured === this.measured) return false;

    const fitted = fitCanvas(canvas);
    if (!fitted) return false;
    this.measured = measured;
    const { ctx } = fitted;
    this.ctx = ctx;
    // The backing store is a whole number of pixels: scale by what it came
    // to, so that drawing is in layout pixels exactly
    this.ratio = canvas.width / width;
    ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
    this.width = width;
    this.height = height;

    const n = this.embers.length;
    const room = Math.max(40, box.h - 10);
    const aspect = Math.min(2.4, Math.max(1.75, box.w / (room * 0.95)));
    const slots = stack(n, aspect);
    let minX = 0;
    let maxX = 0;
    let top = 0;
    for (const slot of slots) {
      minX = Math.min(minX, slot.hx);
      maxX = Math.max(maxX, slot.hx);
      top = Math.max(top, slot.row);
    }
    const across = (maxX - minX) / 2 + 1;
    const up = 1 + top * HEX;
    // one is precious, a few are big, and a crowd still has to fit
    const biggest =
      n === 1
        ? Math.min(box.w * 0.3, room * 0.5)
        : n <= 3
          ? Math.min(box.w * 0.21, room * 0.3)
          : box.w * 0.115;
    const size = Math.max(2, Math.min(biggest, box.w / across, room / up));
    this.size = size;
    this.radius = (size / 2) * (n <= 3 ? 0.94 : 0.9);
    this.left = box.x;
    this.boxWidth = box.w;
    this.ground = box.y + box.h - 2;
    this.middle = box.x + box.w / 2;
    const centre = this.middle - ((minX + maxX) / 4) * size;
    this.embers.forEach((ember, i) => {
      const slot = slots[i] ?? { hx: 0, row: 0 };
      ember.slot = slot;
      ember.x = centre + (slot.hx / 2) * size;
      ember.y = this.ground - size / 2 - slot.row * HEX * size;
    });

    this.sprites();

    // the settled dots get drawn again, into a layer the new size
    const pad = Math.ceil(size);
    const pileHeight = up * size;
    this.layerBox = {
      x: Math.floor(box.x - pad),
      y: Math.floor(this.ground - pileHeight - pad),
      w: Math.ceil(box.w + pad * 2),
      h: Math.ceil(pileHeight + pad * 2),
    };
    const layer = this.layer ?? document.createElement("canvas");
    layer.width = Math.max(1, Math.round(this.layerBox.w * this.ratio));
    layer.height = Math.max(1, Math.round(this.layerBox.h * this.ratio));
    this.layer = layer;
    this.baked = 0;
    return true;
  }

  /** One frame of the drop, `time` ms after the scene began. */
  frame(dt: number, time: number): void {
    // The count keeps time even with nothing to draw on
    const drawing = this.ctx !== null;
    // once it is only breathing, every other frame is plenty
    if (drawing && time > this.end + IGNITE + 600) {
      this.skipped = !this.skipped;
      if (this.skipped) {
        this.owed = dt;
        return;
      }
      dt += this.owed;
      this.owed = 0;
    }

    const n = this.embers.length;
    let landed = this.landed;
    for (
      let next = this.embers[landed];
      next && next.land <= time;
      next = this.embers[landed]
    ) {
      if (drawing) this.impact(next, landed === n - 1);
      landed++;
    }
    if (landed !== this.landed) {
      this.landed = landed;
      this.onCount(landed);
      if (landed === n) this.onLanded();
    }
    if (!drawing) return;

    // something always rising off a pile that's burning
    if (landed > 0) {
      this.sinceSpark += dt;
      const every = n <= 3 ? 520 : 380;
      if (this.sinceSpark > every && this.sparks.length < 16) {
        this.sinceSpark = 0;
        const a = this.embers[Math.floor(this.random() * landed)];
        const b = this.embers[Math.floor(this.random() * landed)];
        if (a && b) this.floatSpark(a.y < b.y ? a : b);
      }
    }
    this.moveSparks(dt);
    this.paint(time);
  }

  /** The finished pile, standing still, for a man who asked for less motion. */
  still(): void {
    if (!this.ctx) return;
    this.landed = this.embers.length;
    this.sparks = [];
    this.paint(this.end + IGNITE + 4000);
  }

  // -------------------------------------------------------------------

  private colour(color: string): Rgb {
    let rgb = this.rgb.get(color);
    if (!rgb) {
      // let the browser read whatever kind of CSS colour it is
      const probe = document.createElement("canvas");
      probe.width = probe.height = 1;
      const ctx = probe.getContext("2d");
      rgb = EMBER;
      if (ctx) {
        ctx.fillStyle = rgba(EMBER, 1);
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        const pixel = ctx.getImageData(0, 0, 1, 1).data;
        rgb = [
          pixel[0] ?? EMBER[0],
          pixel[1] ?? EMBER[1],
          pixel[2] ?? EMBER[2],
        ];
      }
      this.rgb.set(color, rgb);
    }
    return rgb;
  }

  private sprite(
    side: number,
    draw: (ctx: CanvasRenderingContext2D, side: number) => void,
  ): HTMLCanvasElement {
    const canvas = document.createElement("canvas");
    const pixels = Math.max(2, Math.ceil(side * this.ratio));
    canvas.width = canvas.height = pixels;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.scale(pixels / side, pixels / side);
      draw(ctx, side);
    }
    return canvas;
  }

  /** A dot and its glow for each colour, drawn once at this size. */
  private sprites(): void {
    const { size, radius } = this;
    this.bodies = new Map();
    this.halos = new Map();
    // a big dot needs less of a white-hot middle than a small one
    const core = size > 40 ? 0.36 : size > 24 ? 0.5 : 0.62;
    for (const ember of this.embers) {
      if (this.bodies.has(ember.color)) continue;
      const rgb = this.colour(ember.color);
      const light = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
      this.takes.set(ember.color, Math.min(1, Math.max(0.3, 1.25 - light)));
      this.bodies.set(
        ember.color,
        this.sprite(size, (ctx, side) => {
          const c = side / 2;
          // lit from inside, a little above the middle, cooling to the edge
          const fill = ctx.createRadialGradient(
            c,
            c - radius * 0.12,
            radius * 0.04,
            c,
            c,
            radius,
          );
          fill.addColorStop(0, rgba(mix(rgb, [255, 250, 235], core), 1));
          fill.addColorStop(0.38, rgba(mix(rgb, [255, 250, 235], core / 4), 1));
          fill.addColorStop(0.72, rgba(rgb, 1));
          fill.addColorStop(1, rgba(mix(rgb, [10, 6, 8], 0.6), 1));
          ctx.fillStyle = fill;
          ctx.beginPath();
          ctx.arc(c, c, radius, 0, Math.PI * 2);
          ctx.fill();
        }),
      );
      this.halos.set(
        ember.color,
        this.sprite(size * 3.2, (ctx, side) => {
          const c = side / 2;
          const glow = ctx.createRadialGradient(c, c, 0, c, c, c);
          glow.addColorStop(0, rgba(rgb, 0.6));
          glow.addColorStop(0.3, rgba(rgb, 0.3));
          glow.addColorStop(0.62, rgba(rgb, 0.08));
          glow.addColorStop(1, rgba(rgb, 0));
          ctx.fillStyle = glow;
          ctx.fillRect(0, 0, side, side);
        }),
      );
    }
    this.hot = this.sprite(size * 2.4, (ctx, side) => {
      const c = side / 2;
      const glow = ctx.createRadialGradient(c, c, 0, c, c, c);
      glow.addColorStop(0, "rgba(255, 246, 226, 0.95)");
      glow.addColorStop(0.28, "rgba(255, 214, 150, 0.5)");
      glow.addColorStop(0.6, "rgba(255, 150, 80, 0.12)");
      glow.addColorStop(1, "rgba(255, 122, 61, 0)");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, side, side);
    });
  }

  /** What a landing throws up. */
  private impact(ember: Ember, last: boolean): void {
    const n = this.embers.length;
    let sparks = 0;
    if (last) {
      sparks = n === 1 ? 12 : n <= 3 ? 16 : 26;
    } else if (n <= 3) {
      sparks = 6;
    } else if (this.random() < Math.min(1, 14 / n)) {
      sparks = 1;
    }
    for (let i = 0; i < sparks; i++) {
      const angle = -Math.PI / 2 + (this.random() - 0.5) * 2.2;
      const speed = (last ? 90 : 50) + this.random() * (last ? 190 : 80);
      this.sparks.push({
        x: ember.x + (this.random() - 0.5) * this.size * 0.5,
        y: ember.y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        age: 0,
        life: 700 + this.random() * (last ? 1100 : 500),
        size: 0.9 + this.random() * 1.4,
        phase: this.random() * 6.3,
        thrown: true,
      });
    }
  }

  private floatSpark(from: Ember): void {
    this.sparks.push({
      x: from.x + (this.random() - 0.5) * this.size,
      y: from.y - this.radius,
      vx: (this.random() - 0.5) * 10,
      vy: -(16 + this.random() * 26),
      age: 0,
      life: 2000 + this.random() * 1800,
      size: 0.7 + this.random() * 1.1,
      phase: this.random() * 6.3,
      thrown: false,
    });
  }

  private moveSparks(dt: number): void {
    const s = dt / 1000;
    for (const spark of this.sparks) {
      spark.age += dt;
      if (spark.thrown) {
        spark.vy += 150 * s;
        spark.vx *= 1 - 1.2 * s;
      } else {
        spark.vx = Math.sin(spark.age / 520 + spark.phase) * 9;
      }
      spark.x += spark.vx * s;
      spark.y += spark.vy * s;
    }
    this.sparks = this.sparks.filter((spark) => spark.age < spark.life);
  }

  private paint(time: number): void {
    const ctx = this.ctx;
    const layer = this.layer;
    const hot = this.hot;
    if (!ctx || !layer || !hot) return;
    const { embers, size, radius, ground, middle, landed } = this;
    const n = embers.length;
    const since = n && landed === n ? time - this.end : -1;
    /** 1 as the last one lands, fading to 0. */
    const ignite =
      since >= 0 && since < IGNITE ? Math.pow(1 - since / IGNITE, 2) : 0;
    const full = n ? landed / n : 0;

    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, this.width, this.height);

    // the light the pile throws on the ground it sits on
    const breath = 1 + 0.12 * Math.sin(time / 1300);
    const light = (0.04 + 0.15 * full) * breath + 0.2 * ignite;
    const reach = this.boxWidth * 0.9;
    ctx.save();
    ctx.translate(middle, ground);
    ctx.scale(1, 0.6);
    const pool = ctx.createRadialGradient(0, 0, 0, 0, 0, reach);
    pool.addColorStop(0, rgba(EMBER, light));
    pool.addColorStop(0.45, rgba(EMBER, light * 0.36));
    pool.addColorStop(1, rgba(EMBER, 0));
    ctx.fillStyle = pool;
    ctx.fillRect(-reach, -reach, reach * 2, reach * 2);
    ctx.restore();

    const line = ctx.createLinearGradient(
      this.left,
      0,
      this.left + this.boxWidth,
      0,
    );
    const lineAlpha = 0.12 + 0.34 * full + 0.3 * ignite;
    line.addColorStop(0, rgba(EMBER_HOT, 0));
    line.addColorStop(0.5, rgba(EMBER_HOT, lineAlpha));
    line.addColorStop(1, rgba(EMBER_HOT, 0));
    ctx.fillStyle = line;
    ctx.fillRect(this.left, ground + 1, this.boxWidth, 1);

    // the ones that have stopped moving go into the layer, for good
    const box = this.layerBox;
    const still = layer.getContext("2d");
    if (still) {
      for (
        let ember = embers[this.baked];
        ember && this.baked < landed && time - ember.land >= SETTLE;
        ember = embers[this.baked]
      ) {
        this.baked++;
        const body = this.bodies.get(ember.color);
        if (!body) continue;
        still.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
        still.drawImage(
          body,
          ember.x - box.x - size / 2,
          ember.y - box.y - size / 2,
          size,
          size,
        );
      }
    }
    ctx.drawImage(layer, box.x, box.y, box.w, box.h);

    // just landed: squashed onto what's under it, wobbling back to round
    for (const ember of embers.slice(this.baked, landed)) {
      const body = this.bodies.get(ember.color);
      if (!body) continue;
      const v = Math.min(1, (time - ember.land) / SETTLE);
      const wobble = Math.pow(1 - v, 2) * Math.cos(v * 7.5);
      ctx.save();
      ctx.translate(ember.x, ember.y + radius);
      ctx.scale(1 + 0.17 * wobble, 1 - 0.2 * wobble);
      ctx.drawImage(body, -size / 2, -radius - size / 2, size, size);
      ctx.restore();
    }

    // still falling
    const from = -size;
    for (const ember of embers.slice(landed)) {
      const u = (time - (ember.land - ember.fall)) / ember.fall;
      if (u <= 0) continue;
      const body = this.bodies.get(ember.color);
      const halo = this.halos.get(ember.color);
      if (!body || !halo) continue;
      const drop = ember.y - from;
      // it drifts in from one side, and is falling straight by the end
      const side =
        n <= 3 ? 0 : ember.drift * Math.min(46, this.boxWidth * 0.12);
      const x = ember.x + side * Math.pow(1 - u, 2);
      const y = from + drop * u * u;
      const tail = Math.min(drop * 0.28, 2 * u * drop * (56 / ember.fall));
      if (tail > 2) {
        const rgb = this.colour(ember.color);
        const streak = ctx.createLinearGradient(0, y, 0, y - tail);
        streak.addColorStop(0, rgba(rgb, 0.45));
        streak.addColorStop(1, rgba(rgb, 0));
        ctx.strokeStyle = streak;
        ctx.lineWidth = radius * 1.35;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x, y - tail);
        ctx.stroke();
      }
      const glow = size * 3.2;
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = 0.55;
      ctx.drawImage(halo, x - glow / 2, y - glow / 2, glow, glow);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      ctx.drawImage(body, x - size / 2, y - size / 2, size, size);
    }

    // the glow: a slow wave of it across the pile, each dot in its own time
    const few = n <= 3;
    const haloBase = n === 1 ? 0.42 : few ? 0.32 : n <= 40 ? 0.2 : 0.11;
    const haloSwing = few ? 0.3 : 0.42;
    const hotSwing = few ? 0.04 : 0.09;
    const last = embers[n - 1] ?? null;
    const front = since >= 0 ? since * 0.85 : 0;
    const glowSize = size * 3.2;
    const hotSize = size * 2.4;
    ctx.globalCompositeOperation = "lighter";
    for (const ember of embers.slice(0, landed)) {
      const wave =
        0.5 + 0.5 * Math.sin(ember.x * 0.02 - ember.y * 0.016 - time * 0.0011);
      const own =
        0.5 +
        0.5 * Math.sin(time * 0.0008 * (0.6 + ember.seed) + ember.seed * 40);
      const age = time - ember.land;
      const fresh = age < 460 ? Math.pow(1 - age / 460, 2) : 0;
      // the last one sends a flash out through the rest
      let flash = 0;
      if (ignite > 0 && last) {
        const d = Math.hypot(ember.x - last.x, ember.y - last.y);
        const off = (d - front) / (26 + size);
        flash = Math.exp(-off * off) * Math.min(1, ignite * 1.5);
      }
      const shimmer = wave * wave * (0.35 + 0.65 * own);
      const takes = this.takes.get(ember.color) ?? 1;
      const warm =
        (haloBase + haloSwing * shimmer) * takes + 0.5 * fresh + 0.6 * flash;
      if (warm > 0.025) {
        const halo = this.halos.get(ember.color);
        if (halo) {
          ctx.globalAlpha = Math.min(1, warm);
          ctx.drawImage(
            halo,
            ember.x - glowSize / 2,
            ember.y - glowSize / 2,
            glowSize,
            glowSize,
          );
        }
      }
      const white =
        hotSwing * shimmer * wave * takes + 0.8 * fresh + 0.5 * flash;
      if (white > 0.025) {
        ctx.globalAlpha = Math.min(1, white);
        ctx.drawImage(
          hot,
          ember.x - hotSize / 2,
          ember.y - hotSize / 2,
          hotSize,
          hotSize,
        );
      }
    }

    // the ring that goes out from where the last one landed
    if (ignite > 0 && last && front > 1) {
      ctx.strokeStyle = rgba(EMBER_HOT, 1);
      ctx.beginPath();
      ctx.arc(last.x, last.y, front, 0, Math.PI * 2);
      ctx.globalAlpha = ignite * 0.14;
      ctx.lineWidth = 10 + 14 * (1 - ignite);
      ctx.stroke();
      ctx.globalAlpha = ignite * 0.5;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    for (const spark of this.sparks) {
      const life = spark.age / spark.life;
      const alpha = spark.thrown
        ? Math.pow(1 - life, 1.5)
        : Math.sin(Math.PI * life);
      if (alpha <= 0.02) continue;
      const glow = spark.size * 9;
      ctx.globalAlpha = alpha * 0.7;
      ctx.drawImage(hot, spark.x - glow / 2, spark.y - glow / 2, glow, glow);
      ctx.fillStyle = rgba(EMBER_HOT, 1);
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.arc(spark.x, spark.y, spark.size, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
  }
}
