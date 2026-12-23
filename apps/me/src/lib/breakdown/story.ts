import type { getMyBreakdown } from "@/lib/api/client";

/** A man's year in review, as `me.breakdown` returns it. */
export type Breakdown = Awaited<ReturnType<typeof getMyBreakdown>>;

/** The first year the API will answer for. */
export const BREAKDOWN_FIRST_YEAR = 2011;

export type SceneId =
  | "count"
  | "months"
  | "weekdays"
  | "streak"
  | "places"
  | "home"
  | "crew"
  | "led"
  | "finale";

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

/** Sunday first, as the API counts them. */
const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

export const MONTH_INITIALS = MONTHS.map((month) => month.charAt(0));
export const WEEKDAY_INITIALS = WEEKDAYS.map((day) => day.charAt(0));

/**
 * The year to show when none is asked for: this year once December is here,
 * and last year until then, since a year in review looks back.
 */
export function defaultBreakdownYear(now: Date): number {
  const year = now.getUTCFullYear();
  return now.getUTCMonth() === 11 ? year : year - 1;
}

/**
 * The year a `/<year>` address names, or null when the segment is not a
 * four-digit year from the first year through this one.
 */
export function breakdownYearFromPath(
  segment: string,
  now: Date,
): number | null {
  if (!/^\d{4}$/.test(segment)) return null;
  const year = Number(segment);
  if (year < BREAKDOWN_FIRST_YEAR || year > now.getUTCFullYear()) return null;
  return year;
}

/**
 * The scenes his year has something to say in, in order. A scene is left out
 * when it would have nothing to show: no streak to speak of, one AO, nobody
 * on record beside him, no Qs.
 */
export function breakdownScenes(breakdown: Breakdown): SceneId[] {
  const { totals, streak, places, home, crew, leading } = breakdown;
  if (totals.posts === 0) return [];
  const scenes: SceneId[] = ["count", "months", "weekdays"];
  if (streak.longestWeeks >= 2) scenes.push("streak");
  if (places.length >= 2) scenes.push("places");
  if (home) scenes.push("home");
  if (crew.length > 0) scenes.push("crew");
  if (leading.count > 0) scenes.push("led");
  scenes.push("finale");
  return scenes;
}

/** The index of the largest count, the earliest when several tie. */
function peak(counts: readonly number[]): number {
  let best = 0;
  counts.forEach((count, i) => {
    if (count > (counts[best] ?? 0)) best = i;
  });
  return best;
}

/** His busiest month: its name and how many posts. */
export function bestMonth(breakdown: Breakdown): {
  name: string;
  posts: number;
} {
  const i = peak(breakdown.months);
  return { name: MONTHS[i] ?? "", posts: breakdown.months[i] ?? 0 };
}

/** The weekday he posts most: its name and how many posts. */
export function favoriteWeekday(breakdown: Breakdown): {
  name: string;
  posts: number;
} {
  const i = peak(breakdown.weekdays);
  return { name: WEEKDAYS[i] ?? "", posts: breakdown.weekdays[i] ?? 0 };
}

/** `count` with the right form of the word: "1 post", "3 posts". */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
}

/** A `YYYY-MM-DD` date as "March 4, 2021". Read as UTC so it never slips a day. */
export function longDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** What share `part` is of `whole`, as a whole percent from 0 to 100. */
export function percent(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.min(100, Math.round((part / whole) * 100));
}

/** How this year compares with last, in words, or null when there is no last. */
export function versusLastYear(breakdown: Breakdown): string | null {
  const before = breakdown.previousYear.posts;
  if (before === 0) return null;
  const change = breakdown.totals.posts - before;
  const lastYear = breakdown.year - 1;
  if (change === 0) return `Dead even with ${lastYear}.`;
  return change > 0
    ? `${change.toLocaleString("en-US")} more than ${lastYear}.`
    : `${Math.abs(change).toLocaleString("en-US")} fewer than ${lastYear}.`;
}

/** The name to call a man by when his F3 name is missing. */
export function paxName(f3Name: string | null): string {
  return f3Name?.trim() ? f3Name.trim() : "A PAX";
}
