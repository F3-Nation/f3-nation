import { ease, fitCanvas, loop, reducedMotion } from "../../motion";

/** One little man in the ranks. */
interface Figure {
  /** Where he stands. */
  x: number;
  y: number;
  /** Where he jogs in from. */
  sx: number;
  sy: number;
  /** When he sets off, in ms after the scene appears. */
  at: number;
  color: string;
  /** How far he stands from the man out front. */
  dist: number;
  /** 0 to 1: the light from out front falls off with distance. */
  shade: number;
}

/** The canvas, and where the man out front stands on it. */
export interface Ground {
  width: number;
  height: number;
  /** His box, measured from the top of the canvas; null before layout. */
  front: { top: number; height: number } | null;
}

/** Who is forming up. */
export interface Muster {
  /** He took the Q: the ranks are the men at his Qs. */
  led: boolean;
  /** Men to stand in the ranks. Not used when he didn't lead. */
  total: number;
  /** Their colours in order: one each, or an even sample of a big crowd. */
  colors: readonly string[];
  /** The same shuffle every time for the same man. */
  seed: number;
}

export interface Formation {
  figures: Figure[];
  /** The square each figure is drawn in, in pixels. */
  cell: number;
  /** Men each figure stands for. */
  per: number;
  /** The man out front, whom they all face. */
  focus: { x: number; y: number };
  /** The farthest any figure stands from him. */
  reach: number;
  /** When the last man is in his place. */
  settleAt: number;
}

/** When the first man sets off, how long each takes to reach his spot. */
export const STREAM_START = 550;
const TRAVEL = 800;
/** The pause after the last man lands before the first count goes out. */
export const SETTLE_PAUSE = 600;
/** How often the count goes out through the ranks, and how long a hop is. */
const WAVE_EVERY = 3800;
export const HOP = 420;
/** Row pitch and figure height, in cells. */
const PITCH = 1.3;
const FIGURE_HEIGHT = 1.12;
/** Below this a figure stops reading as a man, so each stands for more. */
export const MIN_CELL = 7;
const PER_STEPS = [1, 2, 5, 10, 20, 50, 100];
/** How many ranks wait on a man who hasn't taken the Q this year. */
const WAITING_RANKS = 7;
const INK = "rgb(246, 242, 234)";
const WAVE_COLOR = "#ffb347";

/** The same numbers every time for the same seed, so a resize doesn't reshuffle. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/**
 * Work out where every man stands: ranks that widen as they go back, bowed
 * around the man out front, as big as will fit. When there are too many men
 * to draw each one legibly, each figure stands for several.
 */
export function formUp(ground: Ground, muster: Muster): Formation {
  const { width, height, front } = ground;
  const frontBottom = front ? front.top + front.height : height * 0.25;
  const focus = {
    x: width / 2,
    y: front ? front.top + front.height * 0.55 : height * 0.12,
  };

  const total = muster.total;
  const usable = width - 28;
  const top = frontBottom + Math.min(18, height * 0.05);
  const room = height - top - 6;

  // the ranks fan out from the front: the first is under half the width,
  // the last one there's room for is all of it
  const rowsAt = (cell: number): number =>
    Math.max(0, Math.floor((room - cell * FIGURE_HEIGHT) / (cell * PITCH)) + 1);
  const colsIn = (row: number, cell: number): number => {
    const maxCols = Math.max(1, Math.floor(usable / cell));
    const first = Math.min(maxCols, Math.max(3, Math.round(maxCols * 0.42)));
    const rows = rowsAt(cell);
    const back = rows > 1 ? Math.min(1, row / (rows - 1)) : 0;
    return Math.round(first + (maxCols - first) * back);
  };
  const capacity = (cell: number, rows = rowsAt(cell)): number => {
    let holds = 0;
    for (let row = 0; row < rows; row++) holds += colsIn(row, cell);
    return holds;
  };

  let per = 1;
  let count = total;
  let cell = MIN_CELL;
  if (!muster.led) {
    // nobody to count: a few full ranks, waiting
    cell = Math.max(22, Math.min(32, usable / 12));
    count = capacity(cell, Math.min(rowsAt(cell), WAITING_RANKS));
  } else {
    let found = false;
    for (const step of PER_STEPS) {
      per = step;
      count = Math.ceil(total / per);
      cell = count <= 12 ? 34 : count <= 40 ? 28 : 24;
      cell = Math.min(cell, usable / 7);
      while (cell >= MIN_CELL && capacity(cell) < count) cell *= 0.97;
      if (cell >= MIN_CELL) {
        found = true;
        break;
      }
    }
    if (!found) {
      // no room to speak of: draw what fits, and say what each stands for
      cell = MIN_CELL;
      count = Math.max(1, Math.min(count, capacity(cell)));
      per = Math.ceil(total / count);
    }
  }

  const random = seeded(muster.seed);
  const maxCols = Math.floor(usable / cell);
  const bow = Math.min(16, cell * 1.1);
  const stream = Math.min(2100, Math.max(450, count * 45));
  const figures: Figure[] = [];
  let reach = 1;
  for (let row = 0; figures.length < count && row < 400; row++) {
    let inRow = Math.min(colsIn(row, cell), count - figures.length);
    // two men don't make a rank: they fall in with the one ahead
    const left = count - figures.length - inRow;
    if (left > 0 && left <= 2 && inRow + left <= maxCols) inRow += left;
    const rowY = top + cell * 0.62 + row * cell * PITCH;
    for (let j = 0; j < inRow; j++) {
      const index = figures.length;
      const dx = (j - (inRow - 1) / 2) * cell;
      const x = focus.x + dx;
      const y = rowY - bow * Math.pow(dx / (usable / 2), 2);
      const dist = Math.hypot(x - focus.x, y - focus.y);
      reach = Math.max(reach, dist);
      const fromSide = random() < 0.22;
      figures.push({
        x,
        y,
        sx: fromSide
          ? random() < 0.5
            ? -cell * 2
            : width + cell * 2
          : x + (random() - 0.5) * width * 0.5,
        sy: fromSide
          ? y + random() * height * 0.35
          : height + cell * 2 + random() * 50,
        at:
          STREAM_START +
          stream * Math.pow(index / Math.max(1, count - 1), 0.85) +
          random() * 140,
        color:
          (muster.led && total > 0
            ? muster.colors[
                Math.min(
                  muster.colors.length - 1,
                  Math.floor((index * per * muster.colors.length) / total),
                )
              ]
            : undefined) ?? INK,
        dist,
        shade: 1,
      });
    }
  }
  for (const figure of figures) {
    figure.shade = muster.led
      ? 1 - 0.5 * (figure.dist / reach)
      : 0.62 - 0.3 * (figure.dist / reach);
  }

  return {
    figures,
    cell,
    per,
    focus,
    reach,
    settleAt:
      figures.reduce((latest, figure) => Math.max(latest, figure.at), 0) +
      TRAVEL,
  };
}

/** How fast the count travels back through the ranks, in pixels a ms. */
export function waveSpeed(reach: number): number {
  return Math.max(0.22, reach / 900);
}

/** How far into the current count the ranks are at `t`, or -1 before the first. */
function wavePhase(formation: Formation, t: number, waves: boolean): number {
  const since = t - formation.settleAt - SETTLE_PAUSE;
  return waves && since >= 0 ? since % WAVE_EVERY : -1;
}

/**
 * Draw the ranks as they stand at `t` ms: men still jogging in, men in their
 * places, and, once they are all there, the count going out from the front
 * with each rank hopping as it passes.
 * @returns How many figures are in their places, and how far (in pixels) the
 *     man out front is off the ground calling the count
 */
export function drawRanks(
  ctx: CanvasRenderingContext2D,
  size: { width: number; height: number },
  formation: Formation,
  t: number,
  waves: boolean,
): { landed: number; lift: number } {
  const { cell, focus, reach } = formation;
  ctx.clearRect(0, 0, size.width, size.height);

  // the count going out from the front, and the ranks answering it
  const phase = wavePhase(formation, t, waves);
  const calling = phase >= 0;
  const speed = waveSpeed(reach);
  const lead = HOP * 0.45;
  if (calling) {
    const radius = (phase - lead) * speed;
    if (radius > 0 && radius < reach + 30) {
      ctx.globalAlpha = 0.34 * (1 - radius / (reach + 30));
      ctx.strokeStyle = WAVE_COLOR;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(focus.x, focus.y, radius, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  const call = calling ? phase / HOP : 2;
  const lift = call > 0 && call < 1 ? Math.sin(call * Math.PI) * 7 : 0;

  const head = cell * 0.2;
  const half = cell * 0.27;
  let landed = 0;
  let color = "";
  for (const figure of formation.figures) {
    const p = (t - figure.at) / TRAVEL;
    if (p <= 0) continue;
    let x = figure.x;
    let y = figure.y;
    let alpha = figure.shade;
    if (p < 1) {
      const e = ease.outCubic(p);
      x = figure.sx + (figure.x - figure.sx) * e;
      y =
        figure.sy +
        (figure.y - figure.sy) * e -
        Math.abs(Math.sin(p * Math.PI * 4)) * cell * 0.2 * (1 - p);
      alpha *= Math.min(1, p * 2.5);
    } else {
      landed++;
      if (calling) {
        const local = (phase - lead - figure.dist / speed) / HOP;
        if (local > 0 && local < 1) {
          y -= Math.sin(local * Math.PI) * cell * 0.32;
          alpha = Math.min(1, alpha + 0.3 * Math.sin(local * Math.PI));
        }
      }
    }
    if (figure.color !== color) ctx.fillStyle = color = figure.color;
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.arc(x, y - cell * 0.42, head, 0, Math.PI * 2);
    ctx.moveTo(x - half, y + cell * 0.5);
    ctx.lineTo(x - half, y + cell * 0.1);
    ctx.arc(x, y + cell * 0.1, half, Math.PI, 0);
    ctx.lineTo(x + half, y + cell * 0.5);
    ctx.closePath();
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  return { landed, lift };
}

export interface RanksParts {
  canvas: HTMLCanvasElement;
  /** The man out front and his flag: the ranks form up below it. */
  front: HTMLElement | null;
  /** The man himself, who hops as he calls the count. */
  leader: HTMLElement | null;
}

export interface RanksHooks {
  /** How many men have fallen in so far, each time that changes. */
  onTally?: (men: number) => void;
  /** What one figure stands for, each time the ranks are laid out. */
  onScale?: (per: number) => void;
}

/**
 * Form the ranks up on a canvas and keep them moving: the men jog in, and
 * for a man who led, the count goes out through them every few seconds.
 * With reduced motion they are simply standing there.
 * @returns A function that stops it
 */
export function startRanks(
  parts: RanksParts,
  muster: Muster,
  hooks: RanksHooks = {},
): () => void {
  const { canvas, front, leader } = parts;
  let ctx: CanvasRenderingContext2D | null = null;
  let formation: Formation | null = null;
  let size = { width: 0, height: 0 };
  let frontBox = { top: 0, height: 0 };
  let now = 0;
  let atRest = false;
  let shownTally = -1;
  let stopLoop: (() => void) | null = null;

  const measureFront = () =>
    front ? { top: front.offsetTop, height: front.offsetHeight } : null;

  const arrange = (): boolean => {
    if (!canvas.clientWidth || !canvas.clientHeight) return false;
    const fitted = fitCanvas(canvas);
    if (!fitted) return false;
    ctx = fitted.ctx;
    size = { width: fitted.width, height: fitted.height };
    const box = measureFront();
    frontBox = box ?? { top: 0, height: 0 };
    formation = formUp({ ...size, front: box }, muster);
    hooks.onScale?.(formation.per);
    return true;
  };

  const draw = (t: number) => {
    if (!ctx || !formation) return;
    const { landed, lift } = drawRanks(ctx, size, formation, t, muster.led);
    if (leader) {
      leader.style.transform = lift
        ? `translateY(${(-lift).toFixed(2)}px)`
        : "";
    }
    // the tally keeps pace with the men arriving
    if (muster.led) {
      const tally =
        landed >= formation.figures.length
          ? muster.total
          : Math.min(muster.total, landed * formation.per);
      if (tally !== shownTally) {
        shownTally = tally;
        hooks.onTally?.(tally);
      }
    }
  };

  const frame = (elapsed: number) => {
    now = elapsed;
    if (!formation) return;
    const settled = formation.settleAt + SETTLE_PAUSE;
    if (elapsed < settled) {
      draw(elapsed);
      return;
    }
    if (!muster.led) {
      // nobody is calling the count: they stand and wait
      draw(elapsed);
      stopLoop?.();
      stopLoop = null;
      return;
    }
    const phase = (elapsed - settled) % WAVE_EVERY;
    const busy =
      phase < formation.reach / waveSpeed(formation.reach) + HOP * 1.6;
    if (!busy && atRest) return;
    draw(elapsed);
    atRest = !busy;
  };

  let moving = false;
  if (arrange()) {
    if (reducedMotion()) {
      draw(Number.MAX_SAFE_INTEGER);
    } else {
      moving = true;
      stopLoop = loop((_dt, elapsed) => frame(elapsed));
    }
  }

  // the stage changes size with the window, and the ranks with it
  let observer: ResizeObserver | null = null;
  if (typeof ResizeObserver === "function") {
    observer = new ResizeObserver(() => {
      const box = measureFront() ?? { top: 0, height: 0 };
      if (
        formation &&
        canvas.clientWidth === size.width &&
        canvas.clientHeight === size.height &&
        box.top === frontBox.top &&
        box.height === frontBox.height
      ) {
        return;
      }
      if (!arrange() || !formation) return;
      atRest = false;
      if (!moving && !reducedMotion()) {
        // it had no size when the scene appeared: start from the top
        moving = true;
        stopLoop = loop((_dt, elapsed) => frame(elapsed));
      } else if (!stopLoop || now >= formation.settleAt) {
        draw(Math.max(now, formation.settleAt));
      }
    });
    observer.observe(canvas);
    if (front) observer.observe(front);
  }

  return () => {
    stopLoop?.();
    stopLoop = null;
    observer?.disconnect();
  };
}
