import type { getMyBreakdown } from "@/lib/api/client";

/** A man's year in review, as `me.breakdown` returns it. */
export type Breakdown = Awaited<ReturnType<typeof getMyBreakdown>>;

/** The first year the API will answer for. */
export const BREAKDOWN_FIRST_YEAR = 2011;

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
 * The same day one year earlier, so a year still going can be held against
 * the last one like for like. February 29 becomes February 28.
 */
export function sameDayLastYear(date: string): string {
  const monthDay = date.slice(5) === "02-29" ? "02-28" : date.slice(5);
  return `${Number(date.slice(0, 4)) - 1}-${monthDay}`;
}
