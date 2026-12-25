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
  /** Pixels it falls each tick. */
  gravity: number;
  /** What is left of its speed after each tick. */
  decay: number;
  /** How big it is drawn, 1 for full size. */
  scalar: number;
  color: string;
  round: boolean;
  tick: number;
  /** Ticks it lasts, fading as it goes. */
  ticks: number;
}

/** One handful, thrown upwards from a point. */
export interface Throw {
  /** Where it is thrown from, in pixels. */
  x: number;
  y: number;
  count: number;
  /** Degrees it fans out over: 360 goes every way. */
  spread: number;
  startVelocity: number;
  gravity: number;
  ticks: number;
  scalar: number;
}

export interface Cannon {
  /**
   * Throw confetti from a spot on the canvas, in pixels.
   * @param big A proper celebration; otherwise a few sparks
   */
  burst: (x: number, y: number, big: boolean) => void;
  /** Stop it and clear the canvas. */
  reset: () => void;
}

/** Fire, gold and paper. */
const COLORS = [
  "#ff7a3d",
  "#ffb347",
  "#f2c14e",
  "#d9481c",
  "#f6f2ea",
  "#ffd98a",
];
const DECAY = 0.9;
/** The physics runs at sixty ticks a second, whatever the screen does. */
const TICK_MS = 1000 / 60;

/** Throw a handful of paper. */
export function throwFetti(burst: Throw, random: () => number): Fetti[] {
  const spread = (burst.spread * Math.PI) / 180;
  return Array.from({ length: burst.count }, (_, i) => ({
    x: burst.x,
    y: burst.y,
    wobble: random() * 10,
    wobbleSpeed: Math.min(0.11, random() * 0.1 + 0.05),
    velocity: burst.startVelocity * 0.5 + random() * burst.startVelocity,
    // straight up, give or take half the spread
    heading: -Math.PI / 2 + (0.5 * spread - random() * spread),
    tilt: (random() * 0.5 + 0.25) * Math.PI,
    gravity: burst.gravity * 3,
    decay: DECAY,
    scalar: burst.scalar,
    color: COLORS[i % COLORS.length] ?? "#ff7a3d",
    round: random() < 0.5,
    tick: 0,
    ticks: burst.ticks,
  }));
}

/**
 * Move a piece on by one tick.
 * @returns false once it has had its time
 */
export function stepFetti(fetti: Fetti): boolean {
  fetti.x += Math.cos(fetti.heading) * fetti.velocity;
  fetti.y += Math.sin(fetti.heading) * fetti.velocity + fetti.gravity;
  fetti.velocity *= fetti.decay;
  fetti.wobble += fetti.wobbleSpeed;
  fetti.tilt += 0.1;
  fetti.tick++;
  return fetti.tick < fetti.ticks;
}

/** Draw a piece as it tumbles: a sliver of a square, or of a disc. */
export function drawFetti(
  ctx: CanvasRenderingContext2D,
  fetti: Fetti,
  random: () => number,
): void {
  const flutter = random() + 2;
  const wobbleX = fetti.x + 10 * fetti.scalar * Math.cos(fetti.wobble);
  const wobbleY = fetti.y + 10 * fetti.scalar * Math.sin(fetti.wobble);
  const tiltX = flutter * Math.cos(fetti.tilt);
  const tiltY = flutter * Math.sin(fetti.tilt);

  ctx.globalAlpha = Math.max(0, 1 - fetti.tick / fetti.ticks);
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
 * The handfuls that make up a burst.
 * @param size How much to scale it by: the stage is a good deal smaller
 *     than a window
 */
export function burstThrows(
  x: number,
  y: number,
  big: boolean,
  size: number,
): Throw[] {
  if (!big) {
    return [
      {
        x,
        y,
        count: 34,
        spread: 360,
        startVelocity: 15 * size,
        gravity: 0.55,
        ticks: 110,
        scalar: 0.65 * size,
      },
    ];
  }
  return [
    {
      x,
      y,
      count: 80,
      spread: 80,
      startVelocity: 30 * size,
      gravity: 1.05,
      ticks: 170,
      scalar: 0.9 * size,
    },
    {
      x,
      y,
      count: 36,
      spread: 150,
      startVelocity: 18 * size,
      gravity: 0.8,
      ticks: 150,
      scalar: 0.7 * size,
    },
  ];
}

/**
 * Confetti on a canvas laid over the stage. It draws only while there is
 * paper in the air, and stops itself when the last piece has faded.
 */
export function confettiCannon(
  canvas: HTMLCanvasElement,
  random: () => number = Math.random,
): Cannon {
  let fit: ReturnType<typeof fitCanvas> = null;
  let pieces: Fetti[] = [];
  let owed = 0;
  let stop: (() => void) | null = null;

  // The stage can change size under it: draw to the size it is now
  const refit = () => {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (fit?.width === width && fit.height === height) return;
    fit = width && height ? fitCanvas(canvas) : null;
  };

  const halt = () => {
    stop?.();
    stop = null;
  };

  return {
    burst: (x, y, big) => {
      refit();
      if (!fit) return;
      const size = Math.min(Math.max(fit.width / 420, 0.75), 1.25);
      for (const each of burstThrows(x, y, big, size)) {
        pieces.push(...throwFetti(each, random));
      }
      stop ??= loop((dt) => {
        refit();
        if (!fit) return;
        owed += dt;
        while (owed >= TICK_MS) {
          owed -= TICK_MS;
          pieces = pieces.filter(stepFetti);
        }
        fit.ctx.clearRect(0, 0, fit.width, fit.height);
        for (const piece of pieces) drawFetti(fit.ctx, piece, random);
        fit.ctx.globalAlpha = 1;
        if (!pieces.length) halt();
      });
    },
    reset: () => {
      halt();
      pieces = [];
      owed = 0;
      fit?.ctx.clearRect(0, 0, fit.width, fit.height);
    },
  };
}
