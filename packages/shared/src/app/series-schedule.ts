import type { DayOfWeek, EventCadence } from "./enums";
import { getReadableDayOfWeek } from "./functions";

/** The fields of a series that decide which dates it falls on. */
export interface SeriesSchedule {
  startDate: string;
  endDate: string | null;
  dayOfWeek: DayOfWeek | null;
  recurrencePattern: EventCadence | null;
  recurrenceInterval: number | null;
  indexWithinInterval: number | null;
}

/** Today's date as YYYY-MM-DD in UTC, matching the cascade's cutoff. */
function currentUtcDate(): string {
  return new Date().toISOString().split("T")[0] ?? "";
}

/**
 * A calendar date at local midnight. The cascade has always counted weekdays
 * this way; both the API and the map must use it or a series' beat shifts
 * between them.
 */
function parseDate(dateStr: string): Date {
  const [year, month, day] = dateStr.split("-").map(Number);
  return new Date(year ?? 0, (month ?? 1) - 1, day ?? 1);
}

function formatDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getDayOfWeek(date: Date): DayOfWeek {
  const days: DayOfWeek[] = [
    "sunday",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
  ];
  return days[date.getDay()] ?? "sunday";
}

function addDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

/**
 * The dates (YYYY-MM-DD) a series falls on, from `fromDate` (default today,
 * UTC) or the series' start, whichever is later, through its end date or
 * `yearsAhead` years after that start. A series without a day of week has
 * none. Algorithm ported from the Python reference implementation.
 */
export function seriesScheduleDates(
  series: SeriesSchedule,
  yearsAhead = 4,
  fromDate?: string,
): string[] {
  if (!series.dayOfWeek) return [];

  const seriesStartDate = parseDate(series.startDate);
  const today = parseDate(fromDate ?? currentUtcDate());

  // Start from the later of series start date or today
  const startDate = seriesStartDate > today ? seriesStartDate : new Date(today);

  // End date is series end date or X years from start
  const endDate = series.endDate
    ? parseDate(series.endDate)
    : new Date(
        startDate.getFullYear() + yearsAhead,
        startDate.getMonth(),
        startDate.getDate(),
      );

  const maxInterval = series.recurrenceInterval ?? 1;
  const indexWithinInterval = series.indexWithinInterval ?? 1;
  const recurrencePattern = series.recurrencePattern ?? "weekly";

  const dates: string[] = [];

  // Walk from the series start, not from startDate, so the recurrenceInterval
  // phase stays anchored to the series when generation begins at a later
  // cutoff. Dates before startDate only advance the counters.
  let currentDate = new Date(seriesStartDate);
  let currentInterval = 1;
  let currentIndex = 0;

  // For monthly series, figure out which occurrence of the day of week we're at
  if (recurrencePattern === "monthly") {
    currentDate = new Date(
      currentDate.getFullYear(),
      currentDate.getMonth(),
      1,
    );

    while (currentDate < seriesStartDate) {
      if (getDayOfWeek(currentDate) === series.dayOfWeek) {
        currentIndex++;
      }
      currentDate = addDays(currentDate, 1);
    }
  }

  // Event creation algorithm
  while (currentDate <= endDate) {
    if (getDayOfWeek(currentDate) === series.dayOfWeek) {
      currentIndex++;

      const shouldCreate =
        recurrencePattern === "weekly" ||
        (indexWithinInterval === 0
          ? addDays(currentDate, 7).getMonth() !== currentDate.getMonth()
          : currentIndex === indexWithinInterval);

      if (shouldCreate && currentInterval === 1 && currentDate >= startDate) {
        dates.push(formatDate(currentDate));
      }

      if (shouldCreate) {
        currentInterval =
          currentInterval < maxInterval ? currentInterval + 1 : 1;
      }
    }

    currentDate = addDays(currentDate, 1);

    // Reset index at the start of each month (for monthly recurrence)
    if (currentDate.getDate() === 1) {
      currentIndex = 0;
    }
  }

  return dates;
}

/** Sunday-start week index, so days of one meeting week share a beat. */
function weekIndex(iso: string): number {
  const date = parseDate(iso);
  const sunday = addDays(date, -date.getDay());
  // 1970-01-04 is a Sunday.
  const epoch = parseDate("1970-01-04");
  return Math.round((sunday.getTime() - epoch.getTime()) / (7 * 86_400_000));
}

/**
 * Which beat of an every-nth-week or every-nth-month series this start is on.
 * Series on the same beat can share one calendar rule; a beat apart cannot.
 * Null when the series repeats every interval, or has no date to anchor to.
 */
export function seriesRhythm(series: SeriesSchedule): number | null {
  const interval = series.recurrenceInterval ?? 1;
  if (interval <= 1 || !series.dayOfWeek || !series.startDate) return null;
  const [first] = seriesScheduleDates(series, 2, series.startDate);
  if (!first) return null;
  const pattern = series.recurrencePattern ?? "weekly";
  if (pattern === "monthly") {
    const [year, month] = first.split("-").map(Number);
    if (year == null || month == null) return null;
    const months = year * 12 + (month - 1);
    return ((months % interval) + interval) % interval;
  }
  return ((weekIndex(first) % interval) + interval) % interval;
}

const WEEK_OF_MONTH = ["last", "1st", "2nd", "3rd", "4th", "5th"];

/**
 * How often a series runs, for display, or null when it runs every week.
 * Unset fields take the same defaults as in `seriesScheduleDates`, so the
 * label matches the dates that are generated. A week of the month outside 0-5,
 * which has no dates, is left out of the label.
 */
export function formatSeriesCadence(
  series: Pick<
    SeriesSchedule,
    | "dayOfWeek"
    | "recurrencePattern"
    | "recurrenceInterval"
    | "indexWithinInterval"
  >,
): string | null {
  const interval = series.recurrenceInterval ?? 1;
  const skips = interval > 1;
  if ((series.recurrencePattern ?? "weekly") === "weekly") {
    // A weekly series can still carry an indexWithinInterval; it means nothing.
    return skips ? `Every ${interval} weeks` : null;
  }

  const index = series.indexWithinInterval ?? 1;
  const week = WEEK_OF_MONTH[index];
  const day = getReadableDayOfWeek(series.dayOfWeek);
  const months = skips ? `Every ${interval} months` : "Monthly";
  if (!week || !day) return months;
  // Most months have no fifth weekday, and the interval counts only those
  // that do, so "Monthly" or a plain "Every 2 months" would be wrong.
  if (index === 5) {
    return skips
      ? `${week} ${day} · every ${interval} months that have one`
      : `${week} ${day}`;
  }
  return `${months} · ${week} ${day}`;
}
