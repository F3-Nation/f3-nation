import type { ViewDay } from "@/lib/breakdown/view";
import { ease } from "../../motion";

const INK = "246, 242, 234";
const EMBER = "255, 122, 61";
/**
 * The least the canvas is drawn at, in pixels per CSS pixel: a ray is about
 * one CSS pixel wide, and 365 of them blur into a band at anything less.
 */
const MIN_DENSITY = 3;

/** The sunrise's canvas, sized and ready to draw on. */
export interface SunCanvas {
  ctx: CanvasRenderingContext2D;
  /** Its size in CSS pixels. */
  width: number;
  height: number;
  /** Backing-store pixels per CSS pixel. */
  density: number;
}

/**
 * Size the canvas's backing store to its box on the card.
 * @returns null before it has a size, or when the browser gives no context
 */
export function sizeSunrise(canvas: HTMLCanvasElement): SunCanvas | null {
  const width = canvas.offsetWidth;
  const height = canvas.offsetHeight;
  if (!width || !height) return null;
  const density = Math.max(window.devicePixelRatio || 1, MIN_DENSITY);
  canvas.width = Math.round(width * density);
  canvas.height = Math.round(height * density);
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  return { ctx, width, height, density };
}

/**
 * His year as a half ring of one ray for every day: lit in the AO's colour
 * on the mornings he posted, so no two men's cards look alike.
 * @param unit 1% of the card's width, in pixels: everything is a multiple
 * @param posts His posts in the year, which decides how bold a ray is
 * @param progress How much of the sunrise has filled in, 0 to 1
 */
export function drawSunrise(
  sun: SunCanvas,
  unit: number,
  days: readonly ViewDay[],
  posts: number,
  progress: number,
): void {
  const { ctx, width: w, height: h, density: k } = sun;
  const c = unit;
  const n = days.length;
  if (!c || !n) return;
  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const cx = w / 2;
  const cy = h - 0.5 * c;
  const outer = Math.min(w / 2, cy) - 0.2 * c;
  const inner = outer * 0.725;
  const rayEnd = outer - 3 * c;
  const p = progress;

  // The sun itself: a glow behind his number, brighter as the rays come
  const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, inner);
  const heat = 0.2 + 0.2 * p;
  glow.addColorStop(0, `rgba(${EMBER}, ${heat})`);
  glow.addColorStop(0.55, `rgba(${EMBER}, ${heat * 0.32})`);
  glow.addColorStop(1, `rgba(${EMBER}, 0)`);
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(cx, cy, inner, Math.PI, 0);
  ctx.closePath();
  ctx.fill();

  // The horizon
  ctx.strokeStyle = `rgba(${INK}, 0.3)`;
  ctx.lineWidth = Math.max(1 / k, 0.22 * c);
  ctx.beginPath();
  ctx.moveTo(cx - outer, cy);
  ctx.lineTo(cx + outer, cy);
  ctx.stroke();

  // January rises on the left and December sets on the right
  const slot = (Math.PI * (inner + rayEnd)) / 2 / n;
  // A man with a handful of posts gets them as proper sunbeams
  const sparse = Math.min(Math.max((70 - posts) / 60, 0), 1);
  const rayWidth = slot * (0.74 + 1.7 * sparse);
  const rayCap: CanvasLineCap = sparse > 0 ? "round" : "butt";
  const lead = 16;
  const head = p * (n + lead);

  const ray = (i: number, from: number, to: number) => {
    const angle = Math.PI * (1 - (i + 0.5) / n);
    const dx = Math.cos(angle);
    const dy = -Math.sin(angle);
    ctx.beginPath();
    ctx.moveTo(cx + dx * from, cy + dy * from);
    ctx.lineTo(cx + dx * to, cy + dy * to);
    ctx.stroke();
    return { dx, dy };
  };
  const tick = (i: number) => {
    ctx.lineCap = "butt";
    ctx.lineWidth = slot * 0.6;
    ray(i, inner, inner + 1.5 * c);
  };

  // Every day of the year gets a tick, and each month a longer one inside
  days.forEach((day, i) => {
    if (day.color) return;
    ctx.strokeStyle = `rgba(${INK}, ${day.future ? 0.09 : 0.22})`;
    tick(i);
  });
  ctx.strokeStyle = `rgba(${INK}, 0.34)`;
  ctx.lineCap = "butt";
  ctx.lineWidth = Math.max(1 / k, 0.2 * c);
  days.forEach((day, i) => {
    const before = days[i - 1];
    if (before && day.month !== before.month) {
      ray(i - 0.5, inner - 2.4 * c, inner - 0.9 * c);
    }
  });

  // The mornings he posted, in the AO's colour; a Q carries a spark
  days.forEach((day, i) => {
    if (!day.color) return;
    const grown = ease.outCubic(Math.min(Math.max((head - i) / lead, 0), 1));
    if (grown <= 0) {
      // not reached yet: a day like any other
      ctx.strokeStyle = `rgba(${INK}, 0.22)`;
      tick(i);
      return;
    }
    ctx.lineCap = rayCap;
    ctx.lineWidth = rayWidth;
    if (sparse > 0) {
      ctx.shadowColor = day.color;
      // a blur is in backing-store pixels, whatever the transform
      ctx.shadowBlur = 2.6 * c * k * sparse;
    }
    ctx.strokeStyle = day.color;
    const { dx, dy } = ray(i, inner, inner + (rayEnd - inner) * grown);
    ctx.shadowBlur = 0;
    if (day.q && grown >= 1) {
      ctx.fillStyle = `rgb(${INK})`;
      ctx.beginPath();
      ctx.arc(
        cx + dx * (rayEnd + 1.7 * c),
        cy + dy * (rayEnd + 1.7 * c),
        Math.max(0.42 * c, rayWidth * 0.55),
        0,
        Math.PI * 2,
      );
      ctx.fill();
    }
  });
}
