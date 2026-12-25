import { ease } from "../../motion";
import type { RidgeRange } from "./ridge-model";

/** Where the range is drawn, in CSS pixels. */
export interface RidgeBox {
  width: number;
  /** The y of the ground: the bottom of the canvas. */
  ground: number;
  /** How far above the ground a height of 1 stands. */
  peak: number;
}

/** Room kept above the summit for the flag and its label, in px. */
const FLAG_ROOM = 94;

/** Lands a touch high, then settles: ground heaving up. */
export const heave = (t: number) =>
  1 + 1.9 * Math.pow(t - 1, 3) + 0.9 * Math.pow(t - 1, 2);

/**
 * Fit the range into a canvas of this size.
 * @param clear The bottom of the heading, which the summit stays under
 */
export function ridgeBox(
  width: number,
  height: number,
  clear: number,
): RidgeBox {
  return {
    width,
    ground: height,
    peak: Math.max(56, Math.min(height - clear - FLAG_ROOM, height * 0.7)),
  };
}

/** Where the top of his best month ends up, for the flag and the light. */
export function summitPoint(
  range: RidgeRange,
  box: RidgeBox,
): { x: number; y: number } {
  const last = Math.max(range.near.length - 1, 1);
  return {
    x: (range.summitAt / last) * box.width,
    y: box.ground - box.peak * (range.near[range.summitAt] ?? 0),
  };
}

/**
 * How high each point of a range stands `t` of the way through the rise,
 * as a y on the canvas.
 * @param lead How far into the rise this range starts moving
 * @param span How long any one point takes to come up
 */
function risen(
  profile: readonly number[],
  box: RidgeBox,
  t: number,
  lead: number,
  span: number,
  easing: (t: number) => number,
): number[] {
  const last = Math.max(profile.length - 1, 1);
  const sweep = 1 - lead - span;
  return profile.map((height, i) => {
    const local = Math.min(
      Math.max((t - lead - (i / last) * sweep) / span, 0),
      1,
    );
    return box.ground - box.peak * height * easing(local);
  });
}

/** Start a path along the top of a range. */
function trace(
  ctx: CanvasRenderingContext2D,
  ys: readonly number[],
  box: RidgeBox,
  from = 0,
): void {
  const step = box.width / Math.max(ys.length - 1, 1);
  ctx.beginPath();
  ctx.moveTo(from * step, ys[from] ?? box.ground);
  for (let i = from + 1; i < ys.length; i++) {
    ctx.lineTo(i * step, ys[i] ?? box.ground);
  }
}

/** Paint a range as a solid shape, down to the ground. */
function fill(
  ctx: CanvasRenderingContext2D,
  ys: readonly number[],
  box: RidgeBox,
  top: string,
  bottom: string,
): void {
  trace(ctx, ys, box);
  ctx.lineTo(box.width, box.ground);
  ctx.lineTo(0, box.ground);
  ctx.closePath();
  const paint = ctx.createLinearGradient(
    0,
    box.ground - box.peak,
    0,
    box.ground,
  );
  paint.addColorStop(0, top);
  paint.addColorStop(1, bottom);
  ctx.fillStyle = paint;
  ctx.fill();
}

/**
 * Draw every range with the rise `t` of the way through (0 to 1): the
 * ground heaves up from the left, the far ranges a step ahead of the near.
 */
export function paintRidge(
  ctx: CanvasRenderingContext2D,
  range: RidgeRange,
  box: RidgeBox,
  t: number,
): void {
  const { width, ground, peak } = box;
  const farther = risen(range.farther, box, t, 0, 0.42, ease.outCubic);
  const far = risen(range.far, box, t, 0.02, 0.38, ease.outCubic);
  const near = risen(range.near, box, t, 0.06, 0.34, heave);
  const front = risen(range.front, box, t, 0.1, 0.34, ease.outCubic);
  ctx.clearRect(0, 0, width, ground);
  ctx.lineJoin = "round";

  // Two ranges behind, each fainter than the one in front of it
  fill(ctx, farther, box, "rgba(34, 32, 64, 0.9)", "rgba(52, 32, 52, 0.9)");
  fill(ctx, far, box, "rgba(44, 34, 66, 0.97)", "rgba(46, 26, 40, 0.97)");
  trace(ctx, far, box);
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(246, 242, 234, 0.1)";
  ctx.stroke();

  // Dawn haze lying between the two
  const haze = ctx.createLinearGradient(0, ground - peak * 0.5, 0, ground);
  haze.addColorStop(0, "rgba(255, 122, 61, 0)");
  haze.addColorStop(1, `rgba(255, 122, 61, ${(0.22 * t).toFixed(3)})`);
  ctx.fillStyle = haze;
  ctx.fillRect(0, ground - peak * 0.5, width, peak * 0.5);

  // His months
  fill(ctx, near, box, "#1c1626", "#0d0b12");

  // First light catching the ridge, brightest at the summit
  const at = range.summitAt / Math.max(range.near.length - 1, 1);
  const rim = ctx.createLinearGradient(0, 0, width, 0);
  const dim = "rgba(255, 179, 71, 0.2)";
  rim.addColorStop(0, dim);
  rim.addColorStop(Math.max(0, at - 0.34), dim);
  rim.addColorStop(at, "rgba(255, 210, 140, 1)");
  rim.addColorStop(Math.min(1, at + 0.34), dim);
  rim.addColorStop(1, dim);
  trace(ctx, near, box);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = rim;
  ctx.stroke();

  // Mist pooled at the foot of his range, behind the last low hills
  ctx.save();
  trace(ctx, near, box);
  ctx.lineTo(width, ground);
  ctx.lineTo(0, ground);
  ctx.closePath();
  ctx.clip();
  const mistTop = ground - peak * 0.62;
  const pool = ctx.createLinearGradient(0, mistTop, 0, ground);
  pool.addColorStop(0, "rgba(255, 122, 61, 0)");
  pool.addColorStop(0.7, `rgba(226, 104, 70, ${(0.13 * t).toFixed(3)})`);
  pool.addColorStop(1, `rgba(255, 140, 80, ${(0.2 * t).toFixed(3)})`);
  ctx.fillStyle = pool;
  ctx.fillRect(0, mistTop, width, ground - mistTop);
  ctx.restore();

  // The low hills at his feet, running down into the ground
  fill(ctx, front, box, "#0c0a11", "#07090d");
  trace(ctx, front, box);
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(255, 150, 92, 0.1)";
  ctx.stroke();

  // The months that haven't happened: lost in mist, the trail dotted in
  if (range.mistFrom < 1) {
    const from = (range.mistFrom - 0.02) * width;
    const mist = ctx.createLinearGradient(from, 0, from + width * 0.14, 0);
    mist.addColorStop(0, "rgba(0, 0, 0, 0)");
    mist.addColorStop(1, "rgba(0, 0, 0, 0.88)");
    ctx.globalCompositeOperation = "destination-out";
    ctx.fillStyle = mist;
    ctx.fillRect(from, 0, width - from, ground);
    ctx.globalCompositeOperation = "source-over";
    trace(ctx, near, box, Math.round(range.mistFrom * (near.length - 1)));
    ctx.setLineDash([2, 6]);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "rgba(246, 242, 234, 0.4)";
    ctx.stroke();
    ctx.setLineDash([]);
  }
}
