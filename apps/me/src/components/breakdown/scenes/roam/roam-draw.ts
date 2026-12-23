import type { PlacedStar, Sky } from "./roam-model";
import { ease } from "../../motion";
import { clamp01 } from "./roam-layout";
import { SKY_MS, STILL } from "./roam-model";

/**
 * Painting Where You Roamed: the far sky, his AOs as stars, and the line
 * from each to the next. Everything is a function of the scene's clock, so
 * any frame can be drawn on its own.
 */

const TAU = Math.PI * 2;

/** A star nobody has lit yet: one of his he hasn't got to. */
function drawDim(
  ctx: CanvasRenderingContext2D,
  s: PlacedStar,
  t: number,
  still: boolean,
): void {
  const seen = clamp01((t - s.skyAt) / 450);
  if (seen <= 0) return;
  const twinkle = still ? 0.85 : 0.75 + 0.25 * Math.sin(t / 700 + s.phase);
  // a breath of its own colour, so it is an AO and not just dust
  ctx.fillStyle = `${s.c}${0.08 * seen})`;
  ctx.beginPath();
  ctx.arc(s.x, s.y, 4.5, 0, TAU);
  ctx.fill();
  ctx.fillStyle = `rgba(206, 216, 236, ${0.6 * seen * twinkle})`;
  ctx.beginPath();
  ctx.arc(s.x, s.y, 1.6, 0, TAU);
  ctx.fill();
}

function ray(
  ctx: CanvasRenderingContext2D,
  s: PlacedStar,
  reach: number,
  angle: number,
  alpha: number,
): void {
  const dx = Math.cos(angle) * reach;
  const dy = Math.sin(angle) * reach;
  const beam = ctx.createLinearGradient(s.x - dx, s.y - dy, s.x + dx, s.y + dy);
  beam.addColorStop(0, `${s.c}0)`);
  beam.addColorStop(0.5, `rgba(255, 255, 255, ${alpha})`);
  beam.addColorStop(1, `${s.c}0)`);
  ctx.strokeStyle = beam;
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.moveTo(s.x - dx, s.y - dy);
  ctx.lineTo(s.x + dx, s.y + dy);
  ctx.stroke();
}

function drawGlow(
  ctx: CanvasRenderingContext2D,
  sky: Sky,
  s: PlacedStar,
  t: number,
  still: boolean,
): void {
  const k = still ? 1 : clamp01((t - s.litAt) / 700);
  const breathe = still ? 1 : 1 + 0.07 * Math.sin(t / 1100 + s.phase);
  const big = s.home ? 4.6 : 3.8;
  const radius = s.r * big * breathe * (0.35 + 0.65 * ease.outCubic(k));
  const glow = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, radius);
  glow.addColorStop(0, `${s.c}${0.62 * k})`);
  glow.addColorStop(0.32, `${s.c}${0.2 * k})`);
  glow.addColorStop(1, `${s.c}0)`);
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(s.x, s.y, radius, 0, TAU);
  ctx.fill();

  // The moment it catches: a ring thrown outwards
  if (k < 1) {
    const reach = s.home ? 38 : 20;
    ctx.strokeStyle = `${s.c}${(1 - k) * 0.9})`;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r + reach * ease.outCubic(k), 0, TAU);
    ctx.stroke();
  }

  if (!s.home) return;
  // Home: rays like a star through a lens, and a slow pulse
  const since = t - sky.routeEnd;
  const on = still ? 1 : ease.outCubic(clamp01(since / 900));
  if (on <= 0) return;
  const flicker = still ? 1 : 0.88 + 0.12 * Math.sin(t / 900);
  const reach = s.r * 4.4 * on * flicker;
  ray(ctx, s, reach, 0, 0.85 * on);
  ray(ctx, s, reach * 0.82, Math.PI / 2, 0.85 * on);
  ctx.lineWidth = 1.4;
  if (still) {
    ctx.strokeStyle = `${s.c}0.4)`;
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r + 9, 0, TAU);
    ctx.stroke();
    return;
  }
  const period = 2800;
  for (let ring = 0; ring < 2; ring++) {
    const at = since / period - ring / 2;
    if (at < 0) continue;
    const p = at % 1;
    ctx.strokeStyle = `${s.c}${Math.pow(1 - p, 2) * 0.6})`;
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r + 3 + 30 * ease.outCubic(p), 0, TAU);
    ctx.stroke();
  }
}

function drawCore(
  ctx: CanvasRenderingContext2D,
  s: PlacedStar,
  t: number,
  still: boolean,
): void {
  const k = still ? 1 : clamp01((t - s.litAt) / 600);
  const r = Math.max(0.1, s.r * ease.outBack(k));
  const core = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, r);
  core.addColorStop(0, "#ffffff");
  core.addColorStop(0.3, "#ffffff");
  core.addColorStop(0.75, `${s.c}1)`);
  core.addColorStop(1, `${s.c}0.85)`);
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(s.x, s.y, r, 0, TAU);
  ctx.fill();
}

/** His way from each AO to the next, drawn as he got to them. */
function drawRoute(
  ctx: CanvasRenderingContext2D,
  sky: Sky,
  t: number,
  still: boolean,
): void {
  const { stops } = sky;
  const bright = Math.min(Math.max(0.98 - stops.length * 0.018, 0.5), 0.85);
  ctx.lineCap = "round";
  for (const [i, a] of stops.entries()) {
    const b = stops[i + 1];
    if (!b) break;
    const p = still ? 1 : clamp01((t - a.litAt) / sky.segmentMs);
    if (p <= 0) break;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    const clearA = a.r + 3;
    const clearB = b.r + 3;
    if (dist < clearA + clearB + 2) continue;
    const ux = dx / dist;
    const uy = dy / dist;
    const x1 = a.x + ux * clearA;
    const y1 = a.y + uy * clearA;
    const x2 = b.x - ux * clearB;
    const y2 = b.y - uy * clearB;
    const hx = x1 + (x2 - x1) * p;
    const hy = y1 + (y2 - y1) * p;
    // bright while it is being drawn, then it settles back
    const settle = still ? 0.62 : 1 - 0.38 * clamp01((t - b.litAt) / 1200);
    const alpha = bright * settle;
    const line = ctx.createLinearGradient(x1, y1, x2, y2);
    line.addColorStop(0, `${a.c}${alpha})`);
    line.addColorStop(1, `${b.c}${alpha})`);
    ctx.strokeStyle = line;
    if (b.journey) {
      // a long way, and not to scale: dotted, where a hop in town is solid
      ctx.setLineDash([1.5, 5]);
    } else {
      ctx.globalAlpha = 0.22;
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(hx, hy);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(hx, hy);
    ctx.stroke();
    ctx.setLineDash([]);
    if (p < 1) {
      // the spark at the head of the line
      const spark = ctx.createRadialGradient(hx, hy, 0, hx, hy, 9);
      spark.addColorStop(0, "rgba(255, 255, 255, 0.95)");
      spark.addColorStop(0.25, `${b.c}0.6)`);
      spark.addColorStop(1, `${b.c}0)`);
      ctx.fillStyle = spark;
      ctx.beginPath();
      ctx.arc(hx, hy, 9, 0, TAU);
      ctx.fill();
    }
  }
}

/**
 * Paint the whole sky as it stands `t` ms into the scene.
 * @param t Pass STILL for the picture with everything landed
 */
export function paintSky(
  ctx: CanvasRenderingContext2D,
  sky: Sky,
  t: number,
): void {
  const still = t >= STILL;
  ctx.clearRect(0, 0, sky.w, sky.h);

  // The far sky: dust that isn't anybody's AO
  const skyIn = clamp01(t / SKY_MS);
  ctx.fillStyle = "#dfe8ff";
  for (const d of sky.dust) {
    const twinkle = still ? 0.85 : 0.7 + 0.3 * Math.sin(t * d.speed + d.phase);
    ctx.globalAlpha = d.a * skyIn * twinkle;
    ctx.beginPath();
    ctx.arc(d.x * sky.w, d.y * sky.h, d.r, 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  ctx.save();
  ctx.translate(sky.ox, sky.oy);
  drawRoute(ctx, sky, t, still);
  for (const s of sky.stars) {
    if (t < s.litAt) drawDim(ctx, s, t, still);
  }
  ctx.globalCompositeOperation = "lighter";
  for (const s of sky.stars) {
    if (t >= s.litAt) drawGlow(ctx, sky, s, t, still);
  }
  ctx.globalCompositeOperation = "source-over";
  for (const s of sky.stars) {
    if (t >= s.litAt) drawCore(ctx, s, t, still);
  }
  ctx.restore();
}
