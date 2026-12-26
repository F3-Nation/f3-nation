import { fitCanvas, loop, reducedMotion } from "../../motion";

export interface SparkOptions {
  /** Where they fly from, in the canvas's CSS pixels. */
  x: number;
  y: number;
  count: number;
  /** How hard they are thrown: pixels a step, give or take half. */
  velocity: number;
  colors: readonly string[];
}

interface Spark {
  x: number;
  y: number;
  velocity: number;
  /** The way it is heading, in radians. */
  heading: number;
  wobble: number;
  wobbleSpeed: number;
  tilt: number;
  jitter: number;
  round: boolean;
  color: string;
  step: number;
}

/** The physics runs at sixty steps a second, whatever the screen does. */
const STEP_MS = 1000 / 60;
/** Steps a spark lives for, fading as it goes. */
const LIFE = 110;
/** Up and to the left, in degrees from due right, and how wide the fan is. */
const ANGLE = 115;
const SPREAD = 75;
/** Pixels a step it falls, and how much of its speed it keeps. */
const GRAVITY = 2.7;
const DECAY = 0.9;
/** Half the width of a spark's tumble, in pixels. */
const SIZE = 6.2;

const RAD = Math.PI / 180;

function throwSpark(options: SparkOptions, i: number): Spark {
  return {
    x: options.x,
    y: options.y,
    velocity: options.velocity * 0.5 + Math.random() * options.velocity,
    heading: -ANGLE * RAD + (0.5 - Math.random()) * SPREAD * RAD,
    wobble: Math.random() * 10,
    wobbleSpeed: Math.min(0.11, Math.random() * 0.1 + 0.05),
    tilt: (Math.random() * 0.5 + 0.25) * Math.PI,
    jitter: Math.random() + 2,
    round: Math.random() < 0.5,
    color: options.colors[i % options.colors.length] ?? "#ff7a3d",
    step: 0,
  };
}

function move(spark: Spark): void {
  spark.x += Math.cos(spark.heading) * spark.velocity;
  spark.y += Math.sin(spark.heading) * spark.velocity + GRAVITY;
  spark.velocity *= DECAY;
  spark.wobble += spark.wobbleSpeed;
  spark.tilt += 0.1;
  spark.jitter = Math.random() + 2;
  spark.step++;
}

/** One spark: a scrap that tumbles as it wobbles, or a flattened dot. */
function draw(ctx: CanvasRenderingContext2D, spark: Spark): void {
  const wobbleX = spark.x + SIZE * Math.cos(spark.wobble);
  const wobbleY = spark.y + SIZE * Math.sin(spark.wobble);
  const tiltX = spark.jitter * Math.cos(spark.tilt);
  const tiltY = spark.jitter * Math.sin(spark.tilt);
  const x1 = spark.x + tiltX;
  const y1 = spark.y + tiltY;
  const x2 = wobbleX + tiltX;
  const y2 = wobbleY + tiltY;

  ctx.globalAlpha = Math.max(0, 1 - spark.step / LIFE);
  ctx.fillStyle = spark.color;
  ctx.beginPath();
  if (spark.round) {
    ctx.ellipse(
      spark.x,
      spark.y,
      Math.abs(x2 - x1) * 0.6,
      Math.abs(y2 - y1) * 0.6,
      (Math.PI / 10) * spark.wobble,
      0,
      2 * Math.PI,
    );
  } else {
    ctx.moveTo(Math.floor(spark.x), Math.floor(spark.y));
    ctx.lineTo(Math.floor(wobbleX), Math.floor(y1));
    ctx.lineTo(Math.floor(x2), Math.floor(y2));
    ctx.lineTo(Math.floor(x1), Math.floor(wobbleY));
  }
  ctx.closePath();
  ctx.fill();
}

/**
 * Throw a fan of sparks up from a point on the canvas; they fall away and
 * fade. Nothing is drawn with reduced motion, or without a 2D context.
 * @returns A function that stops it and clears the canvas
 */
export function burst(
  canvas: HTMLCanvasElement,
  options: SparkOptions,
): () => void {
  if (reducedMotion()) return () => undefined;
  const fitted = fitCanvas(canvas);
  if (!fitted) return () => undefined;
  const { ctx, width, height } = fitted;

  let sparks = Array.from({ length: options.count }, (_, i) =>
    throwSpark(options, i),
  );
  let owed = 0;
  const clear = () => {
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, width, height);
  };
  const stop = loop((dt) => {
    owed += dt;
    while (owed >= STEP_MS) {
      owed -= STEP_MS;
      for (const spark of sparks) move(spark);
    }
    sparks = sparks.filter((spark) => spark.step < LIFE);
    clear();
    for (const spark of sparks) draw(ctx, spark);
    if (!sparks.length) stop();
  });
  return () => {
    stop();
    clear();
  };
}
