import { reducedMotion } from "../../motion";
import type { RaceRow } from "./home-plan";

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

/** A first post still has to be seen at the scale of a hundred. */
const NUB = 0.035;

/**
 * The race's clock: how far through its running time (0 to 1) each week
 * ends. A week he posted in gets its time, more for a big one; weeks with
 * nothing in them go by quickly, and never take more than a third of the
 * whole, so a spring on the couch doesn't stall the race.
 */
export function buildClock(series: number[][], weeks: number): number[] {
  if (weeks < 1) return [1];
  const gained: number[] = [];
  for (let week = 0; week < weeks; week++) {
    let sum = 0;
    for (const cumulative of series) {
      sum += (cumulative[week] ?? 0) - (week ? (cumulative[week - 1] ?? 0) : 0);
    }
    gained.push(Math.max(0, sum));
  }
  const busy = gained.filter((n) => n > 0);
  const mean = busy.reduce((a, b) => a + b, 0) / Math.max(1, busy.length);
  const weights = gained.map((n) =>
    n > 0 ? 0.6 + 0.8 * Math.min(1.5, n / mean) : 0,
  );
  const busyTime = weights.reduce((a, b) => a + b, 0);
  const quiet = weeks - busy.length;
  const quietWeight = !busy.length
    ? 1
    : quiet
      ? Math.min(0.3, (0.5 * busyTime) / quiet)
      : 0;
  const total = busyTime + quiet * quietWeight;
  const clock: number[] = [];
  let elapsed = 0;
  for (const weight of weights) {
    elapsed += weight || quietWeight;
    clock.push(elapsed / total);
  }
  clock[clock.length - 1] = 1;
  return clock;
}

/**
 * The month a week counts towards: the one its last day is in, kept inside
 * the year (the first week can start in last December, the last can end in
 * next January).
 * @param weekStart The Monday the week starts on
 */
export function monthOf(weekStart: string, year: number): string {
  const [y, m, d] = weekStart.split("-").map(Number);
  if (!y || !m || !d) return "";
  const sunday = new Date(Date.UTC(y, m - 1, d + 6));
  if (sunday.getUTCFullYear() < year) return MONTHS[0];
  if (sunday.getUTCFullYear() > year) return MONTHS[11];
  return MONTHS[sunday.getUTCMonth()] ?? "";
}

/**
 * Where the race stood `progress` (0 to 1) of the way through its clock:
 * the week it was in, and each row's posts by then, part-way through a
 * week included.
 */
export function standingsAt(
  rows: readonly RaceRow[],
  clock: readonly number[],
  progress: number,
): { week: number; values: number[] } {
  const weeks = clock.length;
  let week = 0;
  while (week < weeks - 1 && (clock[week] ?? 1) < progress) week++;
  const from = week ? (clock[week - 1] ?? 0) : 0;
  const span = (clock[week] ?? 1) - from;
  const part =
    progress >= 1 || span <= 0
      ? 1
      : Math.min(Math.max((progress - from) / span, 0), 1);

  const values = rows.map((row) => {
    if (progress >= 1) return row.total;
    const before = week ? (row.cumulative[week - 1] ?? 0) : 0;
    const after = row.cumulative[week] ?? before;
    return before + (after - before) * part;
  });
  return { week, values };
}

/** How much of the track a bar fills, 0 to 1, for a full bar of `top`. */
export function barFraction(value: number, top: number): number {
  return value <= 0 ? 0 : NUB * Math.min(1, value) + ((1 - NUB) * value) / top;
}

/**
 * Put the rows back in order, the leader first, in place. A tie leaves
 * things as they were, so a row only moves up when it is truly past the one
 * above it; when it's all over (`final`), ties fall back to the order the
 * year ended in.
 */
export function reorder(
  order: number[],
  values: readonly number[],
  final: boolean,
): void {
  const at = (row: number | undefined): number =>
    row === undefined ? 0 : (values[row] ?? 0);
  for (let i = 1; i < order.length; i++) {
    const moving = order[i];
    if (moving === undefined) continue;
    let j = i - 1;
    for (; j >= 0; j--) {
      const above = order[j];
      if (above === undefined) break;
      const passed =
        at(above) < at(moving) ||
        (final && at(above) === at(moving) && above > moving);
      if (!passed) break;
      order[j + 1] = above;
    }
    order[j + 1] = moving;
  }
}

/** A one-off Web Animation, where the browser has them. */
function animate(el: HTMLElement, keyframes: Keyframe[], ms: number): void {
  if (reducedMotion() || typeof el.animate !== "function") return;
  el.animate(keyframes, {
    duration: ms,
    easing: "cubic-bezier(0.2, 0.9, 0.3, 1)",
  });
}

/** The parts of one row of the race that move. */
export interface RaceRowEls {
  row: HTMLElement;
  body: HTMLElement;
  bar: HTMLElement;
  count: HTMLElement;
}

export interface RaceOptions {
  rows: readonly RaceRow[];
  /** One element set per row, in the same order. */
  els: readonly RaceRowEls[];
  /** The Monday each week of the race starts on. */
  weekStarts: readonly string[];
  year: number;
  /** A full bar. */
  top: number;
  /** One AO: its row is there from the start. */
  solo: boolean;
  /** Where the month the race has reached is written. */
  month: HTMLElement | null;
}

/**
 * The race, ready to run. Everything that changes from frame to frame is
 * written straight to the rows: how far each bar has come, its count, its
 * place, who leads, and the month.
 * @returns Draws the race as it stood `progress` (0 to 1) of the way through
 */
export function createRace(options: RaceOptions): (progress: number) => void {
  const { rows, els, weekStarts, year, top, solo, month: monthEl } = options;
  const clock = buildClock(
    rows.map((row) => row.cumulative),
    weekStarts.length,
  );
  const weekMonth = weekStarts.map((start) => monthOf(start, year));

  // The race as it stands
  /** Row indices, the leader first. */
  const order = rows.map((_, i) => i);
  const rank = rows.map((_, i) => i);
  const shown = rows.map(() => solo);
  const counts = rows.map(() => 0);
  let leader = -1;
  let month = "";

  // From the top, whatever an earlier run left behind
  els.forEach((el, i) => {
    el.row.classList.remove("bb-home-in", "bb-home-up", "bb-home-lead");
    if (solo) el.row.classList.add("bb-home-in");
    el.row.style.setProperty("--bb-home-rank", String(i));
    el.row.style.setProperty("--bb-home-f", "0");
    el.count.textContent = "0";
  });

  return (progress) => {
    const { week, values } = standingsAt(rows, clock, progress);

    els.forEach((el, i) => {
      const value = values[i] ?? 0;
      el.row.style.setProperty(
        "--bb-home-f",
        barFraction(value, top).toFixed(4),
      );

      const count = value > 0 ? Math.max(1, Math.round(value)) : 0;
      if (count !== counts[i]) {
        counts[i] = count;
        el.count.textContent = count.toLocaleString("en-US");
      }
      if (value > 0 && !shown[i]) {
        shown[i] = true;
        el.row.classList.add("bb-home-in");
        // its first post there: in it comes
        if (progress < 1) {
          animate(
            el.body,
            [
              { transform: "scale(0.6)", opacity: 0 },
              { transform: "scale(1.08)", opacity: 1, offset: 0.6 },
              { transform: "scale(1)", opacity: 1 },
            ],
            420,
          );
        }
      }
    });

    // Who's ahead
    reorder(order, values, progress >= 1);
    order.forEach((i, place) => {
      const el = els[i];
      if (!el || rank[i] === place) return;
      const up = place < (rank[i] ?? 0);
      rank[i] = place;
      el.row.style.setProperty("--bb-home-rank", String(place));
      el.row.classList.toggle("bb-home-up", up);
      if (up && shown[i] && progress < 1) {
        // an overtake: a flash as it goes by
        animate(
          el.bar,
          [{ filter: "brightness(1.8)" }, { filter: "brightness(1)" }],
          520,
        );
      }
    });
    const first = order[0];
    const ahead = first !== undefined && shown[first] ? first : -1;
    if (ahead !== leader) {
      els[leader]?.row.classList.remove("bb-home-lead");
      els[ahead]?.row.classList.add("bb-home-lead");
      leader = ahead;
    }

    const now = weekMonth[week] ?? "";
    if (now && now !== month) {
      if (monthEl) {
        monthEl.textContent = now;
        if (month) {
          animate(
            monthEl,
            [
              { transform: "translateY(16%)", opacity: 0.35 },
              { transform: "none", opacity: 1 },
            ],
            240,
          );
        }
      }
      month = now;
    }
  };
}
