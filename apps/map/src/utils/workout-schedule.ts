import type { DayOfWeek } from "@acme/shared/app/enums";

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
 * the same name, AO, time and types on several days ("Tuesday / Thursday ·
 * 5:15–6:00 AM"). Series that end on different dates, or start on different
 * dates after `today`, stay apart, so one calendar rule never carries another
 * day's bounds. A start on or before `today` is ignored: every series has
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

/** Escapes text for an iCalendar TEXT value (RFC 5545 §3.3.11). */
const icsText = (value: string) =>
  value
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");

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
  /** Every known change to a date of the weekly workout. */
  exceptions?: readonly IcsException[];
}

/**
 * A calendar file for one or more workouts: each a weekly RRULE on its days,
 * or a single event for a one-off. Known closures are left out of the rule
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
  return `${lines.join("\r\n")}\r\n`;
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

/** A workout's VEVENT lines: its schedule, then one per changed date. */
function workoutEvents(workout: IcsWorkout, today: string): string[] {
  const startMinutes = minutes(workout.startTime);
  const endMinutes = endMinutesOf(startMinutes, workout.endTime, 60);

  // First date on or after the later of today and the series start that falls
  // on one of the workout's days.
  let first = parseDate(
    workout.startDate && workout.startDate > today ? workout.startDate : today,
  );
  if (workout.oneOff && workout.startDate) {
    first = parseDate(workout.startDate);
  } else if (workout.days.length) {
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

  const lines = [
    "BEGIN:VEVENT",
    uid,
    dtstamp,
    `DTSTART:${stamp(first, startMinutes)}`,
    `DTEND:${stamp(first, endMinutes)}`,
  ];
  const repeats = !workout.oneOff && workout.days.length > 0;
  // Only dates the rule produces can be excluded or moved; anything else
  // would add a stray date or be ignored.
  const onRule = (date: string) =>
    repeats &&
    date >= isoDate(first) &&
    (!workout.endDate || date <= workout.endDate) &&
    workout.days.some((d) => dayIndex(d) === parseDate(date).getUTCDay());
  if (repeats) {
    const until = workout.endDate
      ? `;UNTIL=${workout.endDate.replace(/-/g, "")}T235959`
      : "";
    lines.push(
      `RRULE:FREQ=WEEKLY;BYDAY=${workout.days.map((d) => ICS_DAY[d]).join(",")}${until}`,
    );
  }
  const exceptions = repeats
    ? [...(workout.exceptions ?? [])].sort((a, b) =>
        a.date.localeCompare(b.date),
      )
    : [];
  for (const change of exceptions) {
    // A floating EXDATE must match the occurrence's start time exactly.
    if (change.closed && onRule(change.date)) {
      lines.push(`EXDATE:${stamp(parseDate(change.date), startMinutes)}`);
    }
  }
  lines.push(...details(workout.location, null), "END:VEVENT");

  const length = endMinutes - startMinutes;
  for (const change of exceptions) {
    // A closure off the rule has no occurrence to remove.
    if (change.closed) continue;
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
