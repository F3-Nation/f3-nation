import type { DayOfWeek, EventCadence } from "@acme/shared/app/enums";
import {
  seriesRhythm,
  seriesScheduleDates,
} from "@acme/shared/app/series-schedule";

import { formatStartTime, STRIP_DAYS } from "~/utils/ao-schedule-summary";

const dayIndex = (day: DayOfWeek) => STRIP_DAYS.findIndex((d) => d.day === day);

const validTime = (hhmm: string | null | undefined): hhmm is string =>
  !!hhmm && /^\d{4}$/.test(hhmm);

const minutes = (hhmm: string) =>
  Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(2, 4));

/** "0515"–"0600" → "5:15–6:00 AM"; across noon both keep their AM/PM. */
export const formatTimeRange = (
  startTime: string | null | undefined,
  endTime: string | null | undefined,
) => {
  if (!validTime(startTime)) return null;
  if (!validTime(endTime)) return formatStartTime(startTime);
  const samePeriod = minutes(startTime) < 720 === minutes(endTime) < 720;
  return `${formatStartTime(startTime, !samePeriod)}–${formatStartTime(endTime)}`;
};

/** Whole minutes between two `HHmm` times, or null. */
export const durationMinutes = (
  startTime: string | null | undefined,
  endTime: string | null | undefined,
) => {
  if (!validTime(startTime) || !validTime(endTime)) return null;
  const diff = minutes(endTime) - minutes(startTime);
  return diff > 0 ? diff : null;
};

export interface GroupableEvent {
  id: number;
  name: string;
  dayOfWeek: DayOfWeek | null;
  startTime: string | null;
  endTime: string | null;
  eventTypes: { id: number; name: string }[];
  aoName: string | null;
  /** The series' first date (every series has one) and last, if any. */
  startDate?: string | null;
  endDate?: string | null;
  /**
   * How the series repeats. Missing or null means every week, which is what
   * a series stored without a cadence is.
   */
  recurrencePattern?: EventCadence | null;
  /** Weeks or months between occurrences. Missing or null means 1. */
  recurrenceInterval?: number | null;
  /**
   * Which weekday of the month, for a monthly series: 1 is the first, 0 is
   * the last. Ignored for a weekly series.
   */
  indexWithinInterval?: number | null;
}

export interface WorkoutGroup<E extends GroupableEvent = GroupableEvent> {
  /** Id of the group's first event; selecting the group selects it. */
  id: number;
  name: string;
  aoName: string | null;
  days: DayOfWeek[];
  startTime: string | null;
  endTime: string | null;
  eventTypes: { id: number; name: string }[];
  /** A start date still to come, else null. */
  startDate: string | null;
  endDate: string | null;
  events: E[];
}

/**
 * Folds a location's workouts into what a visitor thinks of as one workout:
 * the same name, AO, time, types and cadence on several days ("Tuesday /
 * Thursday · 5:15–6:00 AM"). Series that end on different dates, start on
 * different dates after `today`, or repeat on a different cadence stay apart,
 * so one calendar rule never carries another day's bounds or a monthly
 * series' dates. Every-nth-week and every-nth-month series also stay apart
 * when they fall on different beats: one rule cannot carry both. Every-nth
 * fifth-weekday series stay apart by id, because a month with no fifth
 * weekday is not a beat and calendar-month parity would fold the two
 * opposite series. A start on
 * or before `today` is ignored: every series has
 * one (its creation date), and past ones don't change what happens next.
 * Without `today` start dates are ignored. One-off instances (negative ids)
 * always stand alone.
 */
export function groupLocationWorkouts<E extends GroupableEvent>(
  events: readonly E[],
  today?: string,
): WorkoutGroup<E>[] {
  const groups = new Map<string, WorkoutGroup<E>>();
  for (const event of events) {
    const startDate =
      today && event.startDate && event.startDate > today
        ? event.startDate
        : null;
    const pattern = event.recurrencePattern ?? "weekly";
    const interval = event.recurrenceInterval ?? 1;
    // Past start dates still decide which week or month an every-nth series
    // lands on. Without that beat, two biweekly Tuesdays a week apart would
    // share one rule and one of them would be wrong every week.
    const rhythm =
      interval > 1
        ? (seriesRhythm({
            startDate: event.startDate ?? "",
            endDate: event.endDate ?? null,
            dayOfWeek: event.dayOfWeek,
            recurrencePattern: event.recurrencePattern ?? null,
            recurrenceInterval: event.recurrenceInterval ?? null,
            indexWithinInterval: event.indexWithinInterval ?? null,
          }) ?? `unanchored:${event.id}`)
        : null;
    // Fifth weekdays skip months that do not have one, so two every-other
    // fifth Saturdays can share a calendar-month beat and still meet on
    // opposite dates. Each keeps its own anchor.
    const ownFifthBeat =
      pattern === "monthly" && event.indexWithinInterval === 5 && interval > 1
        ? event.id
        : null;
    const key =
      event.id < 0
        ? `instance:${event.id}`
        : JSON.stringify([
            event.name,
            event.aoName,
            event.startTime,
            event.endTime,
            event.eventTypes.map((t) => t.id).sort((a, b) => a - b),
            startDate,
            event.endDate ?? null,
            pattern,
            interval,
            pattern === "monthly" ? (event.indexWithinInterval ?? 1) : null,
            rhythm,
            ownFifthBeat,
          ]);
    const existing = groups.get(key);
    if (existing) {
      existing.events.push(event);
      if (event.dayOfWeek && !existing.days.includes(event.dayOfWeek)) {
        existing.days.push(event.dayOfWeek);
      }
      continue;
    }
    groups.set(key, {
      id: event.id,
      name: event.name,
      aoName: event.aoName,
      days: event.dayOfWeek ? [event.dayOfWeek] : [],
      startTime: event.startTime,
      endTime: event.endTime,
      eventTypes: event.eventTypes,
      startDate,
      endDate: event.endDate ?? null,
      events: [event],
    });
  }
  for (const group of groups.values()) {
    group.days.sort((a, b) => dayIndex(a) - dayIndex(b));
  }
  return [...groups.values()];
}

/** "Tuesday / Thursday", or "TUE / THU" with `short`. */
export const formatDays = (days: readonly DayOfWeek[], short = false) =>
  days
    .map((day) => {
      const d = STRIP_DAYS[dayIndex(day)];
      return short ? d?.short.toUpperCase() : d?.long;
    })
    .filter(Boolean)
    .join(" / ");

/** The red schedule banner in the detail: "TUE / THU · 5:15–6:00 AM". */
export const formatScheduleBanner = (group: {
  days: readonly DayOfWeek[];
  startTime: string | null;
  endTime: string | null;
}) =>
  [
    formatDays(group.days, true),
    formatTimeRange(group.startTime, group.endTime),
  ]
    .filter(Boolean)
    .join(" · ");

const ICS_DAY: Record<DayOfWeek, string> = {
  sunday: "SU",
  monday: "MO",
  tuesday: "TU",
  wednesday: "WE",
  thursday: "TH",
  friday: "FR",
  saturday: "SA",
};

const pad = (n: number) => String(n).padStart(2, "0");

/** "2026-11-17" → the UTC calendar date. */
const parseDate = (iso: string) => new Date(`${iso}T00:00:00Z`);

const isoDate = (date: Date) =>
  `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;

/**
 * Escapes text for an iCalendar TEXT value (RFC 5545 §3.3.11). Line breaks
 * become `\n`; other control characters are dropped so a note cannot smuggle
 * a new property (a bare CR would).
 */
const icsText = (value: string) =>
  value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");

/**
 * Folds a content line at 75 octets (RFC 5545 §3.1). Continuation lines start
 * with a space, which counts toward their 75, and a multibyte character is
 * never split.
 */
const foldIcsLine = (line: string) => {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const parts: string[] = [];
  let offset = 0;
  let budget = 75;
  const decoder = new TextDecoder();
  while (offset < bytes.length) {
    let end = Math.min(offset + budget, bytes.length);
    while (end > offset && end < bytes.length) {
      const byte = bytes[end];
      if (byte === undefined || (byte & 0xc0) !== 0x80) break;
      end -= 1;
    }
    if (end === offset) end = Math.min(offset + budget, bytes.length);
    parts.push(decoder.decode(bytes.subarray(offset, end)));
    offset = end;
    budget = 74;
  }
  return parts.join("\r\n ");
};

/** One date of a weekly workout that doesn't run as scheduled. */
interface IcsException {
  /** `YYYY-MM-DD`. */
  date: string;
  /** The workout doesn't meet that day. */
  closed: boolean;
  /** That day's own times; null keeps the schedule's. */
  startTime: string | null;
  endTime: string | null;
  /** Where it meets that day when not at the usual place, else null. */
  location: string | null;
  /** That day's own note. */
  note: string | null;
}

export interface IcsWorkout {
  id: number;
  name: string;
  days: readonly DayOfWeek[];
  startTime: string;
  endTime: string | null;
  /** Series start, or the one-off's date. */
  startDate: string | null;
  endDate: string | null;
  /** One-off instances don't repeat. */
  oneOff: boolean;
  location: string | null;
  description: string;
  url: string;
  /** Every known change to a date of the repeating workout. */
  exceptions?: readonly IcsException[];
  /** Missing or null means every week. */
  recurrencePattern?: EventCadence | null;
  /** Missing, null, or 1 means every interval. Above 1 is every nth week or month. */
  recurrenceInterval?: number | null;
  /** Monthly only: 1 is the first weekday of the month, 0 is the last. */
  indexWithinInterval?: number | null;
  /**
   * Each day's own series start. A folded group uses these so the file's
   * first date is a day that series really meets. Without them, `startDate`
   * anchors every day.
   */
  dayStarts?: readonly {
    day: DayOfWeek;
    startDate: string;
    endDate?: string | null;
  }[];
}

/**
 * A monthly series, or one that skips weeks or months, cannot use "the next
 * weekday" as its first date: RFC 5545 counts DTSTART as an occurrence, so
 * the wrong weekday shifts every later date. Those series need a real start.
 */
function seriesNeedsScheduleAnchor(event: {
  id: number;
  recurrencePattern?: EventCadence | null;
  recurrenceInterval?: number | null;
}): boolean {
  if (event.id < 0) return false;
  const interval = event.recurrenceInterval ?? 1;
  const pattern = event.recurrencePattern ?? "weekly";
  return pattern === "monthly" || interval > 1;
}

/** The next YYYY-MM-DD on or after `from` that falls on `day`. */
function nextWeekday(from: string, day: DayOfWeek): string {
  let date = parseDate(from);
  const wanted = dayIndex(day);
  for (let i = 0; i < 7 && date.getUTCDay() !== wanted; i++) {
    date = new Date(date.getTime() + 86_400_000);
  }
  return isoDate(date);
}

/**
 * True when the file would contain at least one meeting. A monthly or
 * every-nth series with no dates left does not count, and it does not hide
 * a sibling that still meets. A moved meeting still counts after the rule
 * has run out.
 */
export function canScheduleCalendar(
  events: readonly {
    id: number;
    dayOfWeek: DayOfWeek | null;
    startDate?: string | null;
    endDate?: string | null;
    recurrencePattern?: EventCadence | null;
    recurrenceInterval?: number | null;
    indexWithinInterval?: number | null;
    exceptions?: readonly { date: string; closed: boolean }[] | null;
  }[],
  today: string,
): boolean {
  return events.some((event) => {
    const moved = (event.exceptions ?? []).some(
      (change) => !change.closed && change.date >= today,
    );
    if (moved) return true;
    if (!seriesNeedsScheduleAnchor(event)) {
      // An ordinary weekly series that ends before its next weekday has no
      // meeting left. Writing that weekday would put DTSTART after the end.
      if (event.id >= 0 && event.endDate && event.dayOfWeek != null) {
        const from =
          event.startDate && event.startDate > today ? event.startDate : today;
        return nextWeekday(from, event.dayOfWeek) <= event.endDate;
      }
      return true;
    }
    if (event.dayOfWeek == null || !event.startDate) return false;
    return (
      seriesScheduleDates(
        {
          startDate: event.startDate,
          endDate: event.endDate ?? null,
          dayOfWeek: event.dayOfWeek,
          recurrencePattern: event.recurrencePattern ?? null,
          recurrenceInterval: event.recurrenceInterval ?? null,
          indexWithinInterval: event.indexWithinInterval ?? null,
        },
        4,
        today,
      ).length > 0
    );
  });
}

/**
 * A calendar file for one or more workouts: each an RRULE on its days (weekly,
 * every nth week, or a weekday of the month), or a single event for a one-off.
 * Known closures are left out of the rule
 * (EXDATE), and any other change (time, place, note) replaces its date's
 * occurrence (RECURRENCE-ID), so the file doesn't remind anyone to attend a
 * cancelled or moved workout. A change on a date the rule doesn't produce (a
 * moved day) is added as its own event. Times are "floating" (no time zone), so calendars show the
 * workout's local start time wherever the visitor opens it — the map has no
 * time zone for a location.
 */
export function buildWorkoutIcs(
  workouts: IcsWorkout | readonly IcsWorkout[],
  today: string,
): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//F3 Nation//F3 Map//EN",
    "CALSCALE:GREGORIAN",
    ...[workouts].flat().flatMap((workout) => workoutEvents(workout, today)),
    "END:VCALENDAR",
  ];
  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}

/**
 * Minutes from midnight of the start day to the end: an explicit end earlier
 * than the start (11 PM to 1 AM) is on the next day. Without a usable end,
 * `fallback` minutes after the start.
 */
const endMinutesOf = (
  startMinutes: number,
  endTime: string | null,
  fallback: number,
) => {
  if (!validTime(endTime) || minutes(endTime) === startMinutes) {
    return startMinutes + fallback;
  }
  const end = minutes(endTime);
  return end < startMinutes ? end + 1440 : end;
};

/** 1 is the first weekday of the month; 0 is the last, which iCalendar writes as -1. */
const monthIndex = (index: number | null | undefined) => {
  if (index == null) return 1;
  if (index === 0) return -1;
  return index;
};

/** The repeating workout's RRULE, including an interval above 1 and a monthly weekday. */
const rrule = (workout: IcsWorkout) => {
  const until = workout.endDate
    ? `;UNTIL=${workout.endDate.replace(/-/g, "")}T235959`
    : "";
  const interval =
    workout.recurrenceInterval != null && workout.recurrenceInterval > 1
      ? `;INTERVAL=${workout.recurrenceInterval}`
      : "";
  if (workout.recurrencePattern === "monthly") {
    const n = monthIndex(workout.indexWithinInterval);
    const byday = workout.days.map((d) => `${n}${ICS_DAY[d]}`).join(",");
    return `RRULE:FREQ=MONTHLY;BYDAY=${byday}${interval}${until}`;
  }
  const byday = workout.days.map((d) => ICS_DAY[d]).join(",");
  // seriesRhythm counts every-nth-week beats from Sunday (series-schedule.ts).
  // Calendars otherwise start weeks on Monday, so a Sunday and a Tuesday
  // folded into one INTERVAL=2 rule land a week apart.
  const weekStart = interval ? ";WKST=SU" : "";
  return `RRULE:FREQ=WEEKLY${interval}${weekStart};BYDAY=${byday}${until}`;
};

/**
 * A fifth weekday does not exist every month. An interval above 1 counts
 * only months that have one, so a monthly RRULE (which counts every calendar
 * month) lands on the wrong Saturdays. Those series list the dates
 * `seriesScheduleDates` returns, the same four-year window as the cascade.
 */
function listsExplicitDates(workout: IcsWorkout): boolean {
  return (
    workout.recurrencePattern === "monthly" &&
    workout.indexWithinInterval === 5 &&
    (workout.recurrenceInterval ?? 1) > 1
  );
}

/**
 * Dates the series really meets, on or after `today`. Null for a weekly
 * series (the next weekday is already a real date) and when a monthly or
 * every-nth series has no start to count from.
 */
function anchoredScheduleDates(
  workout: IcsWorkout,
  today: string,
): string[] | null {
  if (!seriesNeedsScheduleAnchor(workout) || workout.oneOff) return null;
  const pattern = workout.recurrencePattern ?? "weekly";
  const dates: string[] = [];
  for (const day of workout.days) {
    const start =
      workout.dayStarts?.find((entry) => entry.day === day)?.startDate ??
      workout.startDate;
    if (!start) return null;
    const end =
      workout.dayStarts?.find((entry) => entry.day === day)?.endDate ??
      workout.endDate;
    dates.push(
      ...seriesScheduleDates(
        {
          startDate: start,
          endDate: end ?? null,
          dayOfWeek: day,
          recurrencePattern: pattern,
          recurrenceInterval: workout.recurrenceInterval ?? null,
          indexWithinInterval: workout.indexWithinInterval ?? null,
        },
        4,
        today,
      ),
    );
  }
  dates.sort();
  return dates;
}

/** A workout's VEVENT lines: its schedule, then one per changed date. */
function workoutEvents(workout: IcsWorkout, today: string): string[] {
  const anchored = anchoredScheduleDates(workout, today);
  // An anchored series with nothing left must not fall through to the next
  // weekday: that date is not one of its meetings. A moved meeting on a
  // later date is still a real workout, so it is written on its own.
  const anchoredExhausted = anchored?.length === 0;

  const startMinutes = minutes(workout.startTime);
  const endMinutes = endMinutesOf(startMinutes, workout.endTime, 60);

  // First date on or after the later of today and the series start that falls
  // on one of the workout's days. A monthly or every-nth series uses its
  // first real occurrence instead: the next matching weekday is a different
  // beat, and calendars count DTSTART as an occurrence.
  let first = parseDate(
    workout.startDate && workout.startDate > today ? workout.startDate : today,
  );
  const earliest = anchored?.[0];
  if (earliest) {
    first = parseDate(earliest);
  } else if (workout.oneOff && workout.startDate) {
    first = parseDate(workout.startDate);
  } else if (!anchoredExhausted && workout.days.length) {
    const wanted = new Set(workout.days.map(dayIndex));
    for (let i = 0; i < 7 && !wanted.has(first.getUTCDay()); i++) {
      first = new Date(first.getTime() + 86_400_000);
    }
  }

  // An end at or past midnight belongs to the next day; hour 24+ isn't a
  // valid iCalendar time.
  const stamp = (date: Date, mins: number) => {
    const day = new Date(date.getTime() + Math.floor(mins / 1440) * 86_400_000);
    const m = mins % 1440;
    return `${isoDate(day).replace(/-/g, "")}T${pad(Math.floor(m / 60))}${pad(m % 60)}00`;
  };

  const uid = `UID:f3-workout-${workout.id}@map.f3nation.com`;
  const dtstamp = `DTSTAMP:${stamp(parseDate(today), 0)}Z`;
  const details = (location: string | null, note: string | null) => [
    `SUMMARY:${icsText(workout.name)}`,
    ...(location ? [`LOCATION:${icsText(location)}`] : []),
    `DESCRIPTION:${icsText(note ? `${note}\n\n${workout.description}` : workout.description)}`,
    `URL:${workout.url}`,
  ];

  const repeats = !workout.oneOff && workout.days.length > 0;
  // A weekly series can end on a day that is not one of its meetings. The
  // next weekday is then after the end, and calendars would still import
  // that DTSTART.
  const pastEnd =
    repeats && workout.endDate != null && isoDate(first) > workout.endDate;
  const ruleExhausted = anchoredExhausted || pastEnd;

  const lines: string[] = [];
  const anchoredDates = anchored?.length ? new Set(anchored) : null;
  // Only dates the rule produces can be excluded or moved; anything else
  // would add a stray date or be ignored. For a monthly or every-nth series
  // that is the schedule itself, not every matching weekday. An exhausted
  // rule has no occurrence left to override.
  const onRule = (date: string) =>
    !ruleExhausted &&
    (anchoredDates
      ? anchoredDates.has(date)
      : repeats &&
        date >= isoDate(first) &&
        (!workout.endDate || date <= workout.endDate) &&
        workout.days.some((d) => dayIndex(d) === parseDate(date).getUTCDay()));
  const exceptions = repeats
    ? [...(workout.exceptions ?? [])].sort((a, b) =>
        a.date.localeCompare(b.date),
      )
    : [];
  if (!ruleExhausted) {
    lines.push(
      "BEGIN:VEVENT",
      uid,
      dtstamp,
      `DTSTART:${stamp(first, startMinutes)}`,
      `DTEND:${stamp(first, endMinutes)}`,
    );
    if (repeats && listsExplicitDates(workout) && anchored?.length) {
      const rest = anchored.filter((date) => date !== isoDate(first));
      if (rest.length > 0) {
        lines.push(
          `RDATE:${rest.map((date) => stamp(parseDate(date), startMinutes)).join(",")}`,
        );
      }
    } else if (repeats) {
      lines.push(rrule(workout));
    }
    for (const change of exceptions) {
      // A floating EXDATE must match the occurrence's start time exactly.
      if (change.closed && onRule(change.date)) {
        lines.push(`EXDATE:${stamp(parseDate(change.date), startMinutes)}`);
      }
    }
    lines.push(...details(workout.location, null), "END:VEVENT");
  }

  const length = endMinutes - startMinutes;
  for (const change of exceptions) {
    // A closure off the rule has no occurrence to remove. Once the rule
    // itself is gone, only a later open change is still a meeting.
    if (change.closed) continue;
    if (ruleExhausted && change.date < today) continue;
    const day = parseDate(change.date);
    const newStart = validTime(change.startTime)
      ? minutes(change.startTime)
      : startMinutes;
    const newEnd = validTime(change.startTime)
      ? endMinutesOf(newStart, change.endTime, length)
      : newStart + length;
    lines.push(
      "BEGIN:VEVENT",
      ...(onRule(change.date)
        ? [uid, dtstamp, `RECURRENCE-ID:${stamp(day, startMinutes)}`]
        : [
            `UID:f3-workout-${workout.id}-${change.date.replace(/-/g, "")}@map.f3nation.com`,
            dtstamp,
          ]),
      `DTSTART:${stamp(day, newStart)}`,
      `DTEND:${stamp(day, newEnd)}`,
      ...details(change.location ?? workout.location, change.note),
      "END:VEVENT",
    );
  }
  return lines;
}

/**
 * Parses a stored website into a safe external link: http(s) only, with
 * `https://` assumed when the scheme is missing. Returns null otherwise.
 */
export const safeExternalUrl = (value: string | null | undefined) => {
  if (!value?.trim()) return null;
  const raw = value.trim();
  try {
    const url = new URL(
      /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`,
    );
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!url.hostname.includes(".")) return null;
    return url.toString();
  } catch {
    return null;
  }
};
