import type { BreakdownView } from "@/lib/breakdown/view";
import { ease, formatDate, plural } from "../../motion";

/** A fact under the dial. */
interface RingFact {
  value: string;
  label: string;
  note: string;
  /** The note is "still alive": show it lit. */
  alive: boolean;
}

/** A day he posted, ready to draw. */
interface RingSpoke {
  day: number;
  color: string;
  q: boolean;
}

/** A pulsing ring on a lit spoke, for a year with only a few of them. */
interface RingBeacon {
  /** Where it sits, in percent of the ring's box. */
  left: number;
  top: number;
  color: string;
  /** When the hand reaches it, as a CSS time. */
  at: string;
}

/** A month round the inside of the dial. */
interface RingMonth {
  /** The day it begins on, and the day after it ends. */
  start: number;
  end: number;
  /** "JAN" */
  label: string;
  /** How strongly its name is drawn: lit, quiet, or still to come. */
  ink: number;
}

/** What the middle of the dial says. */
interface RingHub {
  label: string;
  value: string;
  of: string;
  ofColor: string | null;
  note: string;
  /** The middle is the date of his one post, not a count. */
  isDate: boolean;
  /** On a quiet ring the middle waits for the hand to find his first. */
  waits: boolean;
}

/** His longest streak, as an arc outside the ring. */
interface RingStreak {
  /** The angles it runs between. */
  from: number;
  to: number;
  /** Its name, set along its back. */
  text: string;
}

/** Everything the scene shows, worked out once from his year. */
export interface RingModel {
  /** Days on the dial: 365 or 366. */
  n: number;
  /** The day the hand stops at: today, or the top again for a year gone. */
  sweepTo: number;
  spokes: RingSpoke[];
  /** Few enough lit spokes that each gets a glow and a beacon. */
  sparse: boolean;
  /** Lit spokes are wider on a ring with few of them, so each one reads. */
  spokeWidth: number;
  /** By day of the year: that day hasn't happened yet. */
  future: boolean[];
  months: RingMonth[];
  /** The days on which the number in the middle goes up by one. */
  countDays: number[];
  countTo: number;
  streak: RingStreak | null;
  /** How far from the middle the drawing gets sideways, in ring units. */
  reach: number;

  eyebrow: string;
  title: string;
  /** What the spokes mean, in words; empty when the legend says it. */
  key: string;
  hasQs: boolean;
  homeColor: string;
  hub: RingHub;
  facts: RingFact[];
  ledeLead: string;
  ledeRest: string;
  beacons: RingBeacon[];
  /** The whole dial in a sentence or two, for a screen reader. */
  summary: string;
}

export const TAU = Math.PI * 2;
/** Twelve o'clock, where January 1 begins. */
export const TOP = -Math.PI / 2;

/** The frame's orange, for an AO with no colour of its own. */
export const EMBER = "#ff7a3d";

/** Radii, in thousandths of the ring's box (so 500 is its edge). */
export const R = {
  month: 258,
  monthTick: 281,
  axle: 291,
  inner: 298,
  tick: 311,
  post: 404,
  q: 432,
  streak: 454,
  labelInner: 469,
  labelOuter: 493,
  handFrom: 277,
  handTo: 462,
} as const;

/** The streak's name: its size, in the same units. */
export const LABEL_SIZE = 31;

/** The storyboard, in ms after the scene appears. */
export const SWEEP_AT = 450;
export const SWEEP_MS = 2800;
export const SWEEP_END = SWEEP_AT + SWEEP_MS;
export const HAND_FADE = 600;
export const SETTLED = SWEEP_END + 1100;

const NUMBER_WORDS = [
  "Zero",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
] as const;

export const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** How far round the hand is: eases off the mark and into the finish. */
const sweepEase = (p: number): number => 0.45 * p + 0.55 * ease.inOutCubic(p);

/** The angle where a day begins: January 1 starts at twelve o'clock. */
export function edgeAngle(day: number, n: number): number {
  return TOP + (day / n) * TAU;
}

/** The angle through the middle of a day. */
export function midAngle(day: number, n: number): number {
  return edgeAngle(day + 0.5, n);
}

/** When the hand passes a day, in ms on the scene's clock. */
export function passesAt(day: number, sweepTo: number): number {
  const target = clamp01((day + 0.5) / sweepTo);
  let low = 0;
  let high = 1;
  for (let i = 0; i < 22; i++) {
    const middle = (low + high) / 2;
    if (sweepEase(middle) < target) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return SWEEP_AT + high * SWEEP_MS;
}

/** The day the hand is over at a moment on the scene's clock. */
export function handDay(t: number, sweepTo: number): number {
  return sweepEase(clamp01((t - SWEEP_AT) / SWEEP_MS)) * sweepTo;
}

/** The most |cos| gets between two angles: 1 when they straddle a side. */
export function widestCos(from: number, to: number): number {
  if (Math.floor(from / Math.PI) !== Math.floor(to / Math.PI)) return 1;
  return Math.max(Math.abs(Math.cos(from)), Math.abs(Math.cos(to)));
}

/** This week has no post yet, and days of it to go: not a week off. */
function weekStillOpen(data: BreakdownView): boolean {
  if (data.complete) return false;
  const elapsed = data.weeks.filter((week) => !week.future);
  const thisWeek = elapsed[elapsed.length - 1];
  const weekEnds =
    (data.weeks[elapsed.length]?.firstDayOfYear ?? data.daysInYear) - 1;
  return thisWeek?.posts === 0 && data.daysElapsed - 1 < weekEnds;
}

/** The weeks of the year he could have posted in by now. */
function weeksSoFar(data: BreakdownView): number {
  return data.totals.totalWeeks - (weekStillOpen(data) ? 1 : 0);
}

/** Weeks the middle counts out of: all so far, or since his first post. */
function weeksCounted(data: BreakdownView): number {
  const { totals, posts } = data;
  const first = posts[0];
  const soFar = weeksSoFar(data);
  if (!data.isFirstYear || !first) return soFar;
  return Math.max(soFar - first.week, totals.activeWeeks, 1);
}

/**
 * The weeks in a row he is on today, and the day that run began: null for a
 * run of one, or for a year gone by, which can't say what he is on now.
 */
function weeksRunning(
  data: BreakdownView,
): { weeks: number; startDayOfYear: number } | null {
  if (data.complete) return null;
  const elapsed = data.weeks.filter((week) => !week.future);
  let end = elapsed.length - 1;
  if (end < 0) return null;
  // No post yet this week, with days of it to go: last week's run stands
  if (weekStillOpen(data)) end--;
  let first = end;
  while (first >= 0 && (elapsed[first]?.posts ?? 0) > 0) first--;
  const start = elapsed[first + 1];
  const weeks = end - first;
  return weeks > 1 && start
    ? { weeks, startDayOfYear: start.firstDayOfYear }
    : null;
}

/** The two posts either side of his longest stretch away, or null. */
function longestGap(spokes: RingSpoke[]): { from: number; to: number } | null {
  let best: { from: number; to: number } | null = null;
  let before: RingSpoke | null = null;
  for (const spoke of spokes) {
    if (before && (!best || spoke.day - before.day > best.to - best.from)) {
      best = { from: before.day, to: spoke.day };
    }
    before = spoke;
  }
  return best;
}

/** The headline and the line under the dial: kind about the gaps. */
function words(
  data: BreakdownView,
  spokes: RingSpoke[],
  sparse: boolean,
): Pick<RingModel, "title" | "ledeLead" | "ledeRest"> {
  const { totals, streak, posts, months, days } = data;
  const rookie = data.isFirstYear;
  const lit = spokes.length;
  const first = posts[0];
  const firstMonth = first ? months[first.month]?.name : undefined;

  if (lit === 1 && first) {
    return {
      title: rookie ? "It starts with one" : "One on the board",
      ledeLead: "One spoke, lit.",
      ledeRest: rookie
        ? "Every full ring out there started exactly like this."
        : "You know the way back, and the gloom kept your spot.",
    };
  }

  if (sparse) {
    const title = "A few good mornings";
    if (!rookie && first && first.dayOfYear >= 60 && firstMonth) {
      return {
        title,
        ledeLead: `Quiet until ${firstMonth}.`,
        ledeRest: "And then you came back. Showing up again is the hard part.",
      };
    }
    return {
      title,
      ledeLead: `${NUMBER_WORDS[lit] ?? lit} mornings on the dial.`,
      ledeRest: rookie
        ? "They're yours for good, and there's a whole ring of room for more."
        : "The gloom kept your spot. Come light a few more.",
    };
  }

  const of = weeksCounted(data);
  const missed = of - totals.activeWeeks;
  const span =
    of < weeksSoFar(data)
      ? "since day one"
      : data.complete
        ? "all year"
        : "so far";
  if (missed <= 0) {
    return {
      title: "Not one week off",
      ledeLead: "Not one empty week.",
      ledeRest: "The hand went looking for a gap and came back with nothing.",
    };
  }
  if (missed <= 2) {
    return {
      title: "Barely a gap",
      ledeLead: `${NUMBER_WORDS[missed] ?? missed} ${
        missed === 1 ? "week" : "weeks"
      } off ${span}.`,
      ledeRest: "We'll allow it.",
    };
  }

  // A long dark stretch, and the comeback after it
  const title = `The shape of ${data.year}`;
  const lead = !rookie && first ? first.dayOfYear : 0;
  if (lead >= 45 && lead >= streak.longestGapDays && firstMonth) {
    return {
      title,
      ledeLead: `Quiet until ${firstMonth}.`,
      ledeRest: "And then you came back, and the ring shows it.",
    };
  }
  const gap = longestGap(spokes);
  const gapFrom = gap ? months[days[gap.from]?.month ?? -1]?.name : undefined;
  const gapTo = gap ? months[days[gap.to]?.month ?? -1]?.name : undefined;
  if (streak.longestGapDays >= 45 && gapFrom && gapTo) {
    return {
      title,
      ledeLead: `${streak.longestGapDays} days dark`,
      ledeRest: `from ${gapFrom} to ${gapTo}. And then you came back.`,
    };
  }

  if (totals.activeWeeks / of >= 0.7) {
    return {
      title,
      ledeLead: "More weeks on than off.",
      ledeRest: "That's not luck. That's a habit.",
    };
  }
  return {
    title,
    ledeLead: "Gaps and all, it's yours.",
    ledeRest: "Every lit spoke is a morning you beat the fartsack.",
  };
}

/** Lay his year out as a dial: what to draw, and what to say about it. */
export function buildRing(data: BreakdownView): RingModel {
  const { totals, streak, posts, days } = data;
  const n = days.length || data.daysInYear;
  const sweepTo = Math.min(Math.max(data.daysElapsed, 1), n);

  const spokes: RingSpoke[] = [];
  for (const day of days) {
    if (day.posts > 0 && !day.future) {
      spokes.push({
        day: day.dayOfYear,
        color: day.color ?? EMBER,
        q: day.q,
      });
    }
  }
  const lit = spokes.length;
  const sparse = lit <= 6;
  const spokeWidth = sparse ? 1.9 : lit <= 30 ? 1.15 : 0.64;

  const monthStarts: number[] = [];
  for (const day of days) {
    if (monthStarts.length <= day.month) monthStarts.push(day.dayOfYear);
  }
  const months: RingMonth[] = monthStarts.map((start, m) => {
    const month = data.months[m];
    return {
      start,
      end: monthStarts[m + 1] ?? n,
      label: (month?.label ?? "").toUpperCase(),
      ink: month?.future ? 0.3 : month?.posts ? 0.82 : 0.46,
    };
  });

  const rookie = data.isFirstYear;
  const first = posts[0];
  // two posts on his one day are not "once"
  const one = totals.posts === 1 && first !== undefined;

  // ---- the middle of the dial ----
  const countDays: number[] = [];
  let countTo = 0;
  const hub: RingHub = {
    label: "",
    value: "",
    of: "",
    ofColor: null,
    note: "",
    isDate: one,
    waits: sparse,
  };
  if (one) {
    hub.label = rookie ? "Day one" : "Lit on";
    hub.value = formatDate(first.date);
    hub.of = `at ${first.aoName}`;
    hub.ofColor = first.color;
  } else if (sparse) {
    hub.label = "Showed up";
    countDays.push(...spokes.map((spoke) => spoke.day));
    countTo = totals.activeDays;
    hub.of = countTo === 1 ? "morning" : "mornings";
  } else {
    const seen = new Set<number>();
    for (const post of posts) {
      if (!seen.has(post.week)) {
        seen.add(post.week);
        countDays.push(post.dayOfYear);
      }
    }
    countTo = totals.activeWeeks;
    const of = weeksCounted(data);
    hub.label = "Posted in";
    hub.of = `of ${of} ${of === 1 ? "week" : "weeks"}`;
    if (of < weeksSoFar(data)) hub.note = "since day one";
  }
  if (!one) hub.value = String(countTo);

  // ---- the streak ----
  // When the run he is on is as long as his longest, that is the one to draw
  const running = weeksRunning(data);
  const live = running?.weeks === streak.weeks ? running : null;
  const from = live ? live.startDayOfYear : streak.startDayOfYear;
  const to = live ? data.daysElapsed - 1 : streak.endDayOfYear;
  const hasStreak =
    streak.weeks >= 2 && from !== null && to !== null && to >= from;
  let arc: RingStreak | null = null;
  let reach = 450;
  if (hasStreak) {
    const start = edgeAngle(from, n);
    arc = {
      from: start,
      to: Math.min(edgeAngle(to + 1, n), start + TAU * 0.9985),
      text: `${streak.weeks} weeks straight`.toUpperCase(),
    };
    // the arc and its glow, and as much of its name as sits out sideways
    const middle = (arc.from + arc.to) / 2;
    const half = (arc.text.length * LABEL_SIZE * 0.58) / 2 / 480;
    reach = Math.max(
      470,
      (R.labelOuter + 3) * widestCos(middle - half, middle + half),
    );
  }

  // ---- the facts under it ----
  const facts: RingFact[] = [];
  const alive = hasStreak && live !== null;
  if (hasStreak) {
    const inRun = days.filter(
      (day) => day.posts > 0 && day.dayOfYear >= from && day.dayOfYear <= to,
    );
    const firstIn = inRun[0];
    const lastIn = inRun[inRun.length - 1];
    facts.push({
      value: String(streak.weeks),
      label: "week streak",
      note: alive
        ? "still alive"
        : firstIn && lastIn
          ? `${formatDate(firstIn.date)} to ${formatDate(lastIn.date)}`
          : "",
      alive,
    });
  }
  if (running && !alive) {
    facts.push({
      value: String(running.weeks),
      label: "weeks running",
      note: "still alive",
      alive: true,
    });
  }
  if (streak.bestWeekPosts >= 2) {
    facts.push({
      value: String(streak.bestWeekPosts),
      label: "posts in a week",
      // the week's Monday can fall in the December before
      note: streak.bestWeekStart
        ? `week of ${formatDate(
            streak.bestWeekStart < `${data.year}-01-01`
              ? `${data.year}-01-01`
              : streak.bestWeekStart,
          )}`
        : "",
      alive: false,
    });
  }

  // ---- a beacon on his latest, on a ring with only a few lit ----
  const beacons: RingBeacon[] = sparse
    ? spokes.slice(-1).map((spoke) => {
        const a = midAngle(spoke.day, n);
        const r = (spoke.q ? R.q : R.post) / 10;
        return {
          left: 50 + Math.cos(a) * r,
          top: 50 + Math.sin(a) * r,
          color: spoke.color,
          at: `${Math.round(passesAt(spoke.day, sweepTo))}ms`,
        };
      })
    : [];

  // ---- the same story, for someone who can't see the dial ----
  const qDays = spokes.filter((spoke) => spoke.q).length;
  const told = [
    one
      ? `You posted once, on ${formatDate(first.date, "long")} at ${first.aoName}.`
      : sparse
        ? `You showed up ${plural(countTo, "morning")}.`
        : `You posted in ${countTo} ${hub.of}${hub.note ? ` ${hub.note}` : ""}.`,
    `The dial lights ${plural(lit, "day")} of ${n}${
      qDays ? `, ${qDays} with you on Q` : ""
    }.`,
  ];
  if (arc) told.push(`Your longest streak: ${streak.weeks} weeks straight.`);

  return {
    n,
    sweepTo,
    spokes,
    sparse,
    spokeWidth,
    future: days.map((day) => day.future),
    months,
    countDays,
    countTo,
    streak: arc,
    reach,
    eyebrow: `${n} days, one dial`,
    ...words(data, spokes, sparse),
    key: sparse ? "One spoke for every day. Watch for yours." : "",
    hasQs: totals.qs > 0,
    homeColor: data.home.color,
    hub,
    facts,
    beacons,
    summary: told.join(" "),
  };
}
