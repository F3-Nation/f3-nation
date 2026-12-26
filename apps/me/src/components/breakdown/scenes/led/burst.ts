import { fitCanvas, loop } from "../../motion";

/** One scrap of paper in the air. */
export interface Scrap {
  x: number;
  y: number;
  /** Which way it is heading, in radians, and how fast, in pixels a tick. */
  angle: number;
  velocity: number;
  /** It tumbles as it falls. */
  spin: number;
  turn: number;
  /** It drifts side to side. */
  wobble: number;
  wobbleSpeed: number;
  size: number;
  color: string;
}

const COLORS = ["#f2c14e", "#ffb347", "#ff7a3d", "#f6f2ea"];
const PARTICLES = 70;
/** A tick is a sixtieth of a second; the burst lasts this many. */
const TICKS = 150;
const TICK_MS = 1000 / 60;
const SPREAD = (75 * Math.PI) / 180;
const START_VELOCITY = 30;
/** Each tick it keeps this much of its speed, and falls this far. */
const DECAY = 0.9;
const GRAVITY = 0.95 * 3;
const SCALE = 0.75;

/** A handful of scraps thrown up and out from one spot. */
export function throwScraps(
  origin: { x: number; y: number },
  random: () => number = Math.random,
): Scrap[] {
  return Array.from({ length: PARTICLES }, (_, i) => ({
    x: origin.x,
    y: origin.y,
    angle: -Math.PI / 2 + (random() - 0.5) * SPREAD,
    velocity: START_VELOCITY * 0.5 + random() * START_VELOCITY,
    spin: random() * Math.PI * 2,
    turn: 0.1 + random() * 0.3,
    wobble: random() * 10,
    wobbleSpeed: 0.05 + random() * 0.06,
    size: (6 + random() * 5) * SCALE,
    color: COLORS[i % COLORS.length] ?? "#f2c14e",
  }));
}

/** Move every scrap on by some ticks: it slows, tumbles and starts to fall. */
export function stepScraps(scraps: Scrap[], ticks: number): void {
  for (const scrap of scraps) {
    scrap.x += Math.cos(scrap.angle) * scrap.velocity * ticks;
    scrap.y += (Math.sin(scrap.angle) * scrap.velocity + GRAVITY) * ticks;
    scrap.velocity *= Math.pow(DECAY, ticks);
    scrap.spin += scrap.turn * ticks;
    scrap.wobble += scrap.wobbleSpeed * ticks;
  }
}

/** Draw the scraps, fading as the burst ages from 0 to 1. */
export function drawScraps(
  ctx: CanvasRenderingContext2D,
  size: { width: number; height: number },
  scraps: readonly Scrap[],
  age: number,
): void {
  ctx.clearRect(0, 0, size.width, size.height);
  ctx.globalAlpha = Math.max(0, 1 - age);
  for (const scrap of scraps) {
    ctx.save();
    ctx.translate(scrap.x + Math.cos(scrap.wobble) * scrap.size, scrap.y);
    ctx.rotate(scrap.spin);
    // edge-on as it tumbles
    ctx.scale(1, Math.cos(scrap.spin * 1.7));
    ctx.fillStyle = scrap.color;
    ctx.fillRect(
      -scrap.size / 2,
      -scrap.size / 2,
      scrap.size,
      scrap.size * 0.6,
    );
    ctx.restore();
  }
  ctx.globalAlpha = 1;
}

/**
 * A handful of gold from where the brag is.
 * @param canvas Covers the scene, over everything
 * @param anchor What is being celebrated: the burst comes from it
 * @returns A function that stops it and clears up
 */
export function goldBurst(
  canvas: HTMLCanvasElement,
  anchor: HTMLElement,
): () => void {
  if (!canvas.clientWidth || !canvas.clientHeight) return () => undefined;
  const fitted = fitCanvas(canvas);
  if (!fitted) return () => undefined;
  const { ctx, width, height } = fitted;
  const stage = canvas.getBoundingClientRect();
  const from = anchor.getBoundingClientRect();
  const scraps = throwScraps({
    x: from.left + from.width / 2 - stage.left,
    y: from.top + from.height * 0.3 - stage.top,
  });

  let ticks = 0;
  const stop = loop((dt) => {
    const step = dt / TICK_MS;
    ticks += step;
    if (ticks >= TICKS) {
      stop();
      ctx.clearRect(0, 0, width, height);
      return;
    }
    stepScraps(scraps, step);
    drawScraps(ctx, { width, height }, scraps, ticks / TICKS);
  });
  return () => {
    stop();
    ctx.clearRect(0, 0, width, height);
  };
}
