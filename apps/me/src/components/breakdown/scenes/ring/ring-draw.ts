import { ease } from "../../motion";
import type { RingModel } from "./ring-model";
import {
  clamp01,
  edgeAngle,
  EMBER,
  HAND_FADE,
  handDay,
  LABEL_SIZE,
  midAngle,
  R,
  SWEEP_AT,
  SWEEP_END,
  TAU,
  TOP,
} from "./ring-model";

// The frame's colours, for the canvas (which can't read the CSS tokens)
const EMBER_HOT = "#ffb347";
const INK = "246, 242, 234";

/** The three canvases the ring is drawn on, fitted to its box. */
export interface RingSurface {
  dial: CanvasRenderingContext2D;
  /** The spokes' glow, blurred by CSS; null if the browser gave none. */
  bloom: CanvasRenderingContext2D | null;
  /** The streak's arc and its name. */
  over: CanvasRenderingContext2D | null;
  /** The canvases' side, in the px they are drawn in. */
  side: number;
  /** The display face, as a CSS font-family. */
  font: string;
}

/** A day's slot between two radii, `width` slots wide. */
function wedge(
  ctx: CanvasRenderingContext2D,
  side: number,
  n: number,
  day: number,
  from: number,
  to: number,
  width: number,
): void {
  const k = side / 1000;
  const c = side / 2;
  const a = midAngle(day, n);
  const half = ((TAU / n) * width) / 2;
  const cos0 = Math.cos(a - half);
  const sin0 = Math.sin(a - half);
  const cos1 = Math.cos(a + half);
  const sin1 = Math.sin(a + half);
  ctx.moveTo(c + cos0 * from * k, c + sin0 * from * k);
  ctx.lineTo(c + cos0 * to * k, c + sin0 * to * k);
  ctx.lineTo(c + cos1 * to * k, c + sin1 * to * k);
  ctx.lineTo(c + cos1 * from * k, c + sin1 * from * k);
  ctx.closePath();
}

/**
 * The dial at a moment on the scene's clock: the track, a tick for every
 * day, the months, the days he posted, and the hand.
 * @param t Milliseconds since the scene appeared
 * @param litAt When each day was lit on that clock; -1 while it is dark
 */
export function paintDial(
  surface: RingSurface,
  ring: RingModel,
  t: number,
  litAt: Float32Array,
): void {
  const { dial: ctx, bloom, side } = surface;
  if (!side) return;
  const k = side / 1000;
  const c = side / 2;
  const n = ring.n;
  ctx.clearRect(0, 0, side, side);
  bloom?.clearRect(0, 0, side, side);

  // The empty dial wipes on clockwise before the hand sets off
  const intro = clamp01((t - 40) / 520);
  const revealed = ease.outCubic(intro) * n * 1.02;

  // the track the spokes stand in: an axle, a rim, and the room between,
  // so even an empty year reads as a ring waiting to be filled
  const wiped = TOP + TAU * ease.outCubic(intro);
  ctx.globalAlpha = intro;
  ctx.fillStyle = `rgba(${INK}, 0.028)`;
  ctx.beginPath();
  ctx.arc(c, c, R.post * k, TOP, wiped);
  ctx.arc(c, c, R.inner * k, wiped, TOP, true);
  ctx.closePath();
  ctx.fill();
  ctx.lineWidth = Math.max(1, 1.6 * k);
  ctx.strokeStyle = `rgba(${INK}, 0.1)`;
  ctx.beginPath();
  ctx.arc(c, c, R.axle * k, TOP, wiped);
  ctx.stroke();
  ctx.strokeStyle = `rgba(${INK}, 0.07)`;
  ctx.beginPath();
  ctx.arc(c, c, R.post * k, TOP, wiped);
  ctx.stroke();
  ctx.globalAlpha = 1;

  // days gone by with no post (and posts the hand hasn't reached yet)
  ctx.beginPath();
  for (let d = 0; d < n && d <= revealed; d++) {
    if (ring.future[d] || (litAt[d] ?? -1) !== -1) continue;
    wedge(ctx, side, n, d, R.inner, R.tick, 0.5);
  }
  ctx.fillStyle = `rgba(${INK}, 0.24)`;
  ctx.fill();

  // days still to come: just a dot each
  ctx.beginPath();
  for (let d = 0; d < n && d <= revealed; d++) {
    if (!ring.future[d]) continue;
    const a = midAngle(d, n);
    const x = c + Math.cos(a) * (R.inner + 4) * k;
    const y = c + Math.sin(a) * (R.inner + 4) * k;
    ctx.moveTo(x + 1.7 * k, y);
    ctx.arc(x, y, Math.max(0.6, 1.7 * k), 0, TAU);
  }
  ctx.fillStyle = `rgba(${INK}, 0.2)`;
  ctx.fill();

  // months: a notch where each begins, and its name inside
  ctx.font = `700 ${Math.max(9, 31 * k)}px ${surface.font}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineWidth = Math.max(1, 1.6 * k);
  for (const month of ring.months) {
    const seen = clamp01((revealed - month.start) / 12);
    if (seen <= 0) break;

    const notch = edgeAngle(month.start, n);
    ctx.strokeStyle = `rgba(${INK}, ${0.28 * seen})`;
    ctx.beginPath();
    ctx.moveTo(
      c + Math.cos(notch) * R.monthTick * k,
      c + Math.sin(notch) * R.monthTick * k,
    );
    ctx.lineTo(
      c + Math.cos(notch) * R.axle * k,
      c + Math.sin(notch) * R.axle * k,
    );
    ctx.stroke();

    const a = edgeAngle((month.start + month.end) / 2, n);
    ctx.fillStyle = `rgba(${INK}, ${month.ink * seen})`;
    ctx.fillText(
      month.label,
      c + Math.cos(a) * R.month * k,
      c + Math.sin(a) * R.month * k,
    );
  }

  // the days he posted, lit
  const width = ring.spokeWidth;
  for (const spoke of ring.spokes) {
    const at = litAt[spoke.day] ?? -1;
    if (at === -1) continue;
    const age = t - at;
    const grown = ease.outBack(clamp01(age / 460));
    const reach = spoke.q ? R.q : R.post;
    const tip = R.inner + (reach - R.inner) * grown;
    const flash = 1 - clamp01(age / 700);

    // its glow, on the blurred layer underneath
    if (bloom) {
      bloom.fillStyle = spoke.color;
      bloom.beginPath();
      wedge(
        bloom,
        side,
        n,
        spoke.day,
        R.inner - 4,
        tip + 8,
        width * (ring.sparse ? 1.25 : 1.7),
      );
      bloom.fill();
    }

    ctx.fillStyle = spoke.color;
    if (ring.sparse) {
      ctx.shadowColor = spoke.color;
      ctx.shadowBlur = 7 + 16 * flash;
    }
    ctx.beginPath();
    wedge(ctx, side, n, spoke.day, R.inner, tip, width);
    ctx.fill();
    ctx.shadowBlur = 0;

    // the Q: a bright cap on a taller spoke
    if (spoke.q) {
      const a = midAngle(spoke.day, n);
      ctx.fillStyle = `rgba(${INK}, 0.95)`;
      ctx.beginPath();
      ctx.arc(
        c + Math.cos(a) * (tip + 7) * k,
        c + Math.sin(a) * (tip + 7) * k,
        Math.max(1, (ring.sparse ? 5 : 3.4) * k),
        0,
        TAU,
      );
      ctx.fill();
    }

    // white-hot as the hand passes, then its own colour
    if (flash > 0) {
      ctx.globalAlpha = flash * 0.9;
      ctx.fillStyle = "#fff";
      ctx.beginPath();
      wedge(ctx, side, n, spoke.day, R.inner, tip, width * 1.35);
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    // on a quiet ring, each one lands with a ripple
    if (ring.sparse && age < 900) {
      const a = midAngle(spoke.day, n);
      const out = ease.outCubic(age / 900);
      ctx.globalAlpha = 1 - age / 900;
      ctx.strokeStyle = spoke.color;
      ctx.lineWidth = Math.max(1, 3 * k);
      ctx.beginPath();
      ctx.arc(
        c + Math.cos(a) * reach * k,
        c + Math.sin(a) * reach * k,
        (12 + 90 * out) * k,
        0,
        TAU,
      );
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  paintHand(ctx, ring, t, k, c);
}

/** The sweep hand, its afterglow, and where it comes to rest. */
function paintHand(
  ctx: CanvasRenderingContext2D,
  ring: RingModel,
  t: number,
  k: number,
  c: number,
): void {
  if (t < SWEEP_AT) return;
  const a = edgeAngle(handDay(t, ring.sweepTo), ring.n);
  // In a year still running it comes to rest at today, drawn back to a
  // notch inside the dial; in a year gone by it has come full circle.
  const parks = ring.sweepTo < ring.n;
  const rest =
    t < SWEEP_END ? 0 : ease.outCubic(clamp01((t - SWEEP_END) / HAND_FADE));
  const strength =
    t < SWEEP_END
      ? clamp01((t - SWEEP_AT) / 180)
      : parks
        ? 1 - 0.1 * rest
        : 1 - rest;
  if (strength <= 0) return;
  const handFrom = R.handFrom - 7 * rest;
  const handTo = parks ? R.handTo + (R.axle - R.handTo) * rest : R.handTo;

  // afterglow, trailing behind
  const trail = t < SWEEP_END ? 1 : 1 - clamp01((t - SWEEP_END) / HAND_FADE);
  const span = Math.min(a - TOP, 0.66);
  if (trail > 0 && span > 0.01) {
    const slices = 22;
    ctx.fillStyle = EMBER;
    for (let i = 0; i < slices; i++) {
      const from = a - (span * (i + 1)) / slices;
      const to = a - (span * i) / slices;
      ctx.globalAlpha = 0.24 * trail * Math.pow(1 - i / slices, 2);
      ctx.beginPath();
      ctx.arc(c, c, (R.q + 6) * k, from, to + 0.002);
      ctx.arc(c, c, R.axle * k, to + 0.002, from, true);
      ctx.closePath();
      ctx.fill();
    }
  }

  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const line = (width: number, alpha: number, color: string) => {
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(c + cos * handFrom * k, c + sin * handFrom * k);
    ctx.lineTo(c + cos * handTo * k, c + sin * handTo * k);
    ctx.stroke();
  };
  line(Math.max(5, 12 * k), 0.22 * strength * trail, EMBER);
  line(Math.max(1.5, 4 * k), strength, EMBER_HOT);
  ctx.lineCap = "butt";
  ctx.globalAlpha = 1;
}

/**
 * His longest streak: an arc outside the ring, named along its back.
 * @param drawn How much of the arc is on, 0 to 1
 * @param labelAlpha How far its name has faded in, 0 to 1
 */
export function paintStreak(
  surface: RingSurface,
  ring: RingModel,
  drawn: number,
  labelAlpha: number,
): void {
  const { over: ctx, side } = surface;
  if (!ctx || !side) return;
  ctx.clearRect(0, 0, side, side);
  const streak = ring.streak;
  if (!streak || drawn <= 0) return;
  const k = side / 1000;
  const c = side / 2;
  const from = streak.from;
  const whole = streak.to - from;
  const to = from + whole * drawn;
  const r = R.streak * k;

  const arc = (width: number, alpha: number, color: string) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.globalAlpha = alpha;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(c, c, r, from, to);
    ctx.stroke();
  };
  arc(Math.max(7, 24 * k), 0.16, EMBER);
  arc(Math.max(4, 13 * k), 0.22, EMBER);
  arc(Math.max(2, 6.5 * k), 1, EMBER_HOT);

  // the head of it, white-hot while it draws and an ember once it's on
  ctx.globalAlpha = 1;
  ctx.lineCap = "butt";
  ctx.fillStyle = drawn < 1 ? "#fff" : EMBER_HOT;
  ctx.beginPath();
  ctx.arc(
    c + Math.cos(to) * r,
    c + Math.sin(to) * r,
    Math.max(2, 6.5 * k),
    0,
    TAU,
  );
  ctx.fill();

  if (labelAlpha <= 0) return;

  // Its name, set round the outside and kept the right way up
  const size = Math.max(10, LABEL_SIZE * k);
  const spacing = size * 0.13;
  ctx.font = `700 ${size}px ${surface.font}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = EMBER_HOT;
  ctx.globalAlpha = labelAlpha;
  const chars = streak.text.split("");
  const widths = chars.map((ch) => ctx.measureText(ch).width);
  const length =
    widths.reduce((sum, w) => sum + w, 0) + spacing * (chars.length - 1);
  const middle = from + whole / 2;
  const below = Math.sin(middle) > 0;
  // clockwise over the top; anticlockwise underneath, so it isn't upside down
  const turn = below ? -1 : 1;
  const radius = (below ? R.labelOuter : R.labelInner) * k;
  let at = middle - (turn * length) / 2 / radius;
  chars.forEach((ch, i) => {
    const w = widths[i] ?? 0;
    const a = at + (turn * w) / 2 / radius;
    ctx.save();
    ctx.translate(c + Math.cos(a) * radius, c + Math.sin(a) * radius);
    ctx.rotate(a + (turn * Math.PI) / 2);
    ctx.fillText(ch, 0, 0);
    ctx.restore();
    at += (turn * (w + spacing)) / radius;
  });
  ctx.globalAlpha = 1;
}
