/**
 * Small animation helpers shared by the Breakdown's scenes, so that every
 * scene moves with the same hand and none of them leaks a running loop.
 *
 * Inside a `tween` or `loop` callback, write straight to the DOM or the
 * canvas through a ref. Setting React state every frame would re-render the
 * scene sixty times a second.
 */

/** The viewer asked their device for less motion: show end states. */
export function reducedMotion(): boolean {
  return (
    typeof matchMedia === "function" &&
    matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export const ease = {
  linear: (t: number) => t,
  outCubic: (t: number) => 1 - Math.pow(1 - t, 3),
  outQuart: (t: number) => 1 - Math.pow(1 - t, 4),
  outExpo: (t: number) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t)),
  inOutCubic: (t: number) =>
    t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2,
  /** Overshoots a little, then settles. */
  outBack: (t: number) => {
    const c = 1.70158;
    return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2);
  },
};

export interface TweenOptions {
  /** Milliseconds before it starts. */
  delay?: number;
  ease?: (t: number) => number;
  /** Called once it has finished (also straight away with reduced motion). */
  done?: () => void;
}

/**
 * Run `frame` every animation frame for `ms`, with eased progress from 0 to
 * 1. With reduced motion it is called once, with 1.
 * @returns A function that cancels it
 */
export function tween(
  ms: number,
  frame: (progress: number) => void,
  options: TweenOptions = {},
): () => void {
  const easing = options.ease ?? ease.outCubic;
  if (reducedMotion() || ms <= 0) {
    frame(1);
    options.done?.();
    return () => undefined;
  }
  let raf = 0;
  let cancelled = false;
  let start = 0;
  const delay = options.delay ?? 0;
  const tick = (now: number) => {
    if (cancelled) return;
    if (!start) start = now;
    const raw = Math.min(Math.max((now - start - delay) / ms, 0), 1);
    if (now - start >= delay) frame(easing(raw));
    if (raw < 1) {
      raf = requestAnimationFrame(tick);
    } else {
      options.done?.();
    }
  };
  raf = requestAnimationFrame(tick);
  return () => {
    cancelled = true;
    cancelAnimationFrame(raf);
  };
}

/**
 * Run `frame` every animation frame until cancelled, for a canvas or
 * anything else that never settles.
 * @param frame Gets the milliseconds since the last frame (capped, so a
 *     backgrounded tab doesn't come back with one giant step) and since
 *     the loop began
 * @returns A function that stops it
 */
export function loop(frame: (dt: number, elapsed: number) => void): () => void {
  let raf = 0;
  let stopped = false;
  let start = 0;
  let last = 0;
  const tick = (now: number) => {
    if (stopped) return;
    if (!start) start = last = now;
    frame(Math.min(now - last, 50), now - start);
    last = now;
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return () => {
    stopped = true;
    cancelAnimationFrame(raf);
  };
}

/**
 * Count a number up into an element's text.
 * @returns A function that cancels it
 */
export function countUp(
  el: HTMLElement | null | undefined,
  to: number,
  ms = 1400,
  options: TweenOptions & {
    from?: number;
    format?: (n: number) => string;
  } = {},
): () => void {
  if (!el) return () => undefined;
  const from = options.from ?? 0;
  const format = options.format ?? ((n: number) => n.toLocaleString("en-US"));
  return tween(
    ms,
    (progress) => {
      el.textContent = format(Math.round(from + (to - from) * progress));
    },
    { ease: ease.outExpo, ...options },
  );
}

/**
 * Size a canvas's backing store to its CSS box at the screen's pixel
 * density, and scale its context so drawing is in CSS pixels.
 * @returns null when the browser gives no 2D context
 */
export function fitCanvas(canvas: HTMLCanvasElement): {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
} | null {
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  // The laid-out size, not the bounding box: a scene that is still easing
  // in under a transform would measure a few percent off
  const width = canvas.clientWidth || canvas.getBoundingClientRect().width;
  const height = canvas.clientHeight || canvas.getBoundingClientRect().height;
  canvas.width = Math.max(1, Math.round(width * dpr));
  canvas.height = Math.max(1, Math.round(height * dpr));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, width, height };
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;
const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

/**
 * A `YYYY-MM-DD` date in words, without going through a Date in the
 * device's time zone (which can land on the day before).
 * - "short": "Jan 17"
 * - "long": "January 17"
 * - "weekday": "Saturday, January 17"
 */
export function formatDate(
  date: string,
  style: "short" | "long" | "weekday" = "short",
): string {
  const [y, m, d] = date.split("-").map(Number);
  if (!y || !m || !d) return "";
  const month = MONTHS[m - 1] ?? "";
  if (style === "short") return `${month.slice(0, 3)} ${d}`;
  if (style === "long") return `${month} ${d}`;
  const weekday = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? "";
  return `${weekday}, ${month} ${d}`;
}

/** plural(1, "post") is "1 post"; plural(3, "post") is "3 posts". */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
}

/** 1st, 2nd, 3rd, 4th. */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}
