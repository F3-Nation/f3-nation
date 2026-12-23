import { fitCanvas, loop } from "../../motion";

const COLORS = ["#ff7a3d", "#ffb347", "#f2c14e", "#d9481c", "#f6f2ea"] as const;
/** The paper moves in steps of a sixtieth of a second, whatever the screen. */
const STEP_MS = 1000 / 60;
/** How long a piece lasts, in steps. It fades the whole way. */
const LIFE = 210;
const GRAVITY = 1.05;
const SCALAR = 0.95;
/** How much of its speed a piece keeps each step. */
const DECAY = 0.9;

/** One piece of paper in the air. */
export interface Fetti {
  x: number;
  y: number;
  wobble: number;
  wobbleSpeed: number;
  velocity: number;
  /** Which way it was thrown, in radians: negative is up. */
  angle: number;
  tilt: number;
  color: string;
  round: boolean;
  /** Steps it has lived, of {@link LIFE}. */
  age: number;
  /** A little jitter in its outline, new every step. */
  jitter: number;
  wobbleX: number;
  wobbleY: number;
}

export interface Throw {
  /** Where it is thrown from, in CSS pixels. */
  x: number;
  y: number;
  count: number;
  /** Degrees, counter-clockwise from the right: 90 is straight up. */
  angle: number;
  /** Degrees the throw fans out over. */
  spread: number;
  velocity: number;
}

/** A handful of paper leaving one point. */
export function throwFetti(
  from: Throw,
  random: () => number = Math.random,
): Fetti[] {
  const angle = (from.angle * Math.PI) / 180;
  const spread = (from.spread * Math.PI) / 180;
  return Array.from({ length: from.count }, (_, i) => ({
    x: from.x,
    y: from.y,
    wobble: random() * 10,
    wobbleSpeed: Math.min(0.11, random() * 0.1 + 0.05),
    velocity: from.velocity * 0.5 + random() * from.velocity,
    angle: -angle + (0.5 * spread - random() * spread),
    tilt: (random() * 0.5 + 0.25) * Math.PI,
    color: COLORS[i % COLORS.length] ?? COLORS[0],
    round: random() < 0.5,
    age: 0,
    jitter: random() + 2,
    wobbleX: from.x,
    wobbleY: from.y,
  }));
}

/**
 * Move a piece on by one step: thrown fast, slowing, and falling.
 * @returns false once it has faded out
 */
export function stepFetti(
  piece: Fetti,
  random: () => number = Math.random,
): boolean {
  piece.x += Math.cos(piece.angle) * piece.velocity;
  piece.y += Math.sin(piece.angle) * piece.velocity + GRAVITY * 3;
  piece.velocity *= DECAY;
  piece.wobble += piece.wobbleSpeed;
  piece.wobbleX = piece.x + 10 * SCALAR * Math.cos(piece.wobble);
  piece.wobbleY = piece.y + 10 * SCALAR * Math.sin(piece.wobble);
  piece.tilt += 0.1;
  piece.jitter = random() + 2;
  piece.age++;
  return piece.age < LIFE;
}

/** Draw a piece as it tumbles: a sliver turning over, fainter with age. */
export function drawFetti(ctx: CanvasRenderingContext2D, piece: Fetti): void {
  const tiltX = piece.jitter * Math.cos(piece.tilt);
  const tiltY = piece.jitter * Math.sin(piece.tilt);
  const x1 = piece.x + tiltX;
  const y1 = piece.y + tiltY;
  const x2 = piece.wobbleX + tiltX;
  const y2 = piece.wobbleY + tiltY;
  ctx.globalAlpha = Math.max(1 - piece.age / LIFE, 0);
  ctx.fillStyle = piece.color;
  ctx.beginPath();
  if (piece.round) {
    ctx.ellipse(
      piece.x,
      piece.y,
      Math.abs(x2 - x1) * 0.6,
      Math.abs(y2 - y1) * 0.6,
      (Math.PI / 10) * piece.wobble,
      0,
      Math.PI * 2,
    );
  } else {
    ctx.moveTo(Math.floor(piece.x), Math.floor(piece.y));
    ctx.lineTo(Math.floor(piece.wobbleX), Math.floor(y1));
    ctx.lineTo(Math.floor(x2), Math.floor(y2));
    ctx.lineTo(Math.floor(x1), Math.floor(piece.wobbleY));
  }
  ctx.closePath();
  ctx.fill();
}

/**
 * One burst of confetti from a point on the canvas: two throws up and out
 * to either side, and a slower one straight up between them.
 * @param origin Where it comes from, in CSS pixels from the canvas's corner
 * @returns A function that stops it and clears the canvas
 */
export function confettiBurst(
  canvas: HTMLCanvasElement,
  origin: { x: number; y: number },
  random: () => number = Math.random,
): () => void {
  const fit = fitCanvas(canvas);
  if (!fit) return () => undefined;
  const { ctx, width, height } = fit;
  // a short stage gets a gentler throw, so it stays on the stage
  const velocity = Math.min(46, height / 17);
  const side = { ...origin, count: 46, spread: 62, velocity };
  let pieces = [
    ...throwFetti({ ...side, angle: 62 }, random),
    ...throwFetti({ ...side, angle: 118 }, random),
    ...throwFetti(
      {
        ...origin,
        count: 26,
        angle: 90,
        spread: 100,
        velocity: velocity * 0.62,
      },
      random,
    ),
  ];

  let owed = 0;
  let stop: () => void = () => undefined;
  stop = loop((dt) => {
    owed += dt;
    while (owed >= STEP_MS) {
      owed -= STEP_MS;
      pieces = pieces.filter((piece) => stepFetti(piece, random));
    }
    ctx.clearRect(0, 0, width, height);
    for (const piece of pieces) drawFetti(ctx, piece);
    ctx.globalAlpha = 1;
    if (!pieces.length) stop();
  });
  return () => {
    stop();
    ctx.clearRect(0, 0, width, height);
  };
}
