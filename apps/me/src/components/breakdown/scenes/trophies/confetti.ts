import { fitCanvas, loop } from "../../motion";

/** One piece of paper in the air. */
export interface Fetti {
  x: number;
  y: number;
  /** Where it is in its side-to-side flutter, and how fast that turns. */
  wobble: number;
  wobbleSpeed: number;
  velocity: number;
  /** The way it was thrown, in radians. */
  heading: number;
  tilt: number;
  color: string;
  round: boolean;
  tick: number;
}

export interface Burst {
  /** Where it is thrown from, in pixels. */
  x: number;
  y: number;
  /** Degrees: 90 is straight up, 0 is to the right. */
  angle: number;
  count: number;
}

/** The medals' metals, and the fire. */
const COLORS = ["#f2c14e", "#fff2bf", "#c9d1d9", "#c98850", "#ff7a3d"];
/** Degrees the throw fans out over. */
const SPREAD = 58;
const START_VELOCITY = 46;
/** Pixels a piece falls each tick. */
const GRAVITY = 3.15;
/** What is left of its speed after each tick. */
const DECAY = 0.9;
/** Ticks a piece lasts, fading as it goes. */
const TICKS = 220;
const SIZE = 0.9;
/** The physics runs at sixty ticks a second, whatever the screen does. */
const TICK_MS = 1000 / 60;

/** Throw a handful of paper. */
export function throwBurst(burst: Burst, random: () => number): Fetti[] {
  const angle = (burst.angle * Math.PI) / 180;
  const spread = (SPREAD * Math.PI) / 180;
  return Array.from({ length: burst.count }, (_, i) => ({
    x: burst.x,
    y: burst.y,
    wobble: random() * 10,
    wobbleSpeed: Math.min(0.11, random() * 0.1 + 0.05),
    velocity: START_VELOCITY * 0.5 + random() * START_VELOCITY,
    heading: -angle + (0.5 * spread - random() * spread),
    tilt: (random() * 0.5 + 0.25) * Math.PI,
    color: COLORS[i % COLORS.length] ?? "#f2c14e",
    round: random() < 0.5,
    tick: 0,
  }));
}

/**
 * Move a piece on by one tick.
 * @returns false once it has had its time
 */
export function stepFetti(fetti: Fetti): boolean {
  fetti.x += Math.cos(fetti.heading) * fetti.velocity;
  fetti.y += Math.sin(fetti.heading) * fetti.velocity + GRAVITY;
  fetti.velocity *= DECAY;
  fetti.wobble += fetti.wobbleSpeed;
  fetti.tilt += 0.1;
  fetti.tick++;
  return fetti.tick < TICKS;
}

/** Draw a piece as it tumbles: a sliver of a square, or of a disc. */
export function drawFetti(
  ctx: CanvasRenderingContext2D,
  fetti: Fetti,
  random: () => number,
): void {
  const flutter = random() + 2;
  const wobbleX = fetti.x + 10 * SIZE * Math.cos(fetti.wobble);
  const wobbleY = fetti.y + 10 * SIZE * Math.sin(fetti.wobble);
  const tiltX = flutter * Math.cos(fetti.tilt);
  const tiltY = flutter * Math.sin(fetti.tilt);

  ctx.globalAlpha = Math.max(0, 1 - fetti.tick / TICKS);
  ctx.fillStyle = fetti.color;
  ctx.beginPath();
  if (fetti.round) {
    ctx.ellipse(
      fetti.x,
      fetti.y,
      Math.abs(wobbleX - fetti.x) * 0.6,
      Math.abs(wobbleY - fetti.y) * 0.6,
      (Math.PI / 10) * fetti.wobble,
      0,
      2 * Math.PI,
    );
  } else {
    ctx.moveTo(Math.floor(fetti.x), Math.floor(fetti.y));
    ctx.lineTo(Math.floor(wobbleX), Math.floor(fetti.y + tiltY));
    ctx.lineTo(Math.floor(wobbleX + tiltX), Math.floor(wobbleY + tiltY));
    ctx.lineTo(Math.floor(fetti.x + tiltX), Math.floor(wobbleY));
  }
  ctx.closePath();
  ctx.fill();
}

/**
 * Confetti over the whole stage: a throw from each bottom corner, then one
 * up the middle. It stops itself when the last piece has faded.
 * @returns A function that stops it early and clears the canvas
 */
export function celebrate(
  canvas: HTMLCanvasElement,
  random: () => number = Math.random,
): () => void {
  let fit = fitCanvas(canvas);
  if (!fit) return () => undefined;

  let pieces: Fetti[] = [];
  let owed = 0;
  let stop: (() => void) | null = null;

  const toss = (across: number, angle: number, count: number) => {
    if (!fit) return;
    pieces.push(
      ...throwBurst(
        { x: fit.width * across, y: fit.height * 0.96, angle, count },
        random,
      ),
    );
  };

  const run = () => {
    stop ??= loop((dt) => {
      // The stage can change size under it: draw to the size it is now
      if (canvas.clientWidth !== fit?.width) fit = fitCanvas(canvas);
      if (!fit) return;
      owed += dt;
      while (owed >= TICK_MS) {
        owed -= TICK_MS;
        pieces = pieces.filter(stepFetti);
      }
      fit.ctx.clearRect(0, 0, fit.width, fit.height);
      for (const piece of pieces) drawFetti(fit.ctx, piece, random);
      fit.ctx.globalAlpha = 1;
      if (!pieces.length) {
        stop?.();
        stop = null;
      }
    });
  };

  toss(0.02, 68, 70);
  toss(0.98, 112, 70);
  run();
  const third = setTimeout(() => {
    toss(0.5, 90, 60);
    run();
  }, 650);

  return () => {
    clearTimeout(third);
    stop?.();
    stop = null;
    pieces = [];
    fit?.ctx.clearRect(0, 0, fit.width, fit.height);
  };
}
