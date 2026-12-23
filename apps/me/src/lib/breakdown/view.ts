import type { Breakdown } from "@/lib/breakdown/story";

/**
 * A man's year laid out for drawing. `me.breakdown` returns the facts; the
 * scenes want them by day, by week and by AO, with a colour for each AO.
 * Everything here is worked out from that one response (and, for the
 * comparison with last year, the same response for the year before), so the
 * story never shows a number the API did not give.
 *
 * Conventions:
 * - Dates are `YYYY-MM-DD` strings, read as UTC.
 * - `dayOfYear` is 0 for January 1.
 * - `weekday` is 0 for Sunday; `month` is 0 for January.
 * - Weeks run Monday to Sunday, as the API counts a streak.
 */
export interface BreakdownView {
  year: number;
  /** The last day counted: today, or December 31 for a year gone by. */
  asOf: string;
  /** The year is over. */
  complete: boolean;
  /** Days of the year so far, up to and including {@link asOf}. */
  daysElapsed: number;
  /** 365 or 366. */
  daysInYear: number;
  /**
   * The year it is today, which can be years past {@link year}: what is still
   * to come is never a year already gone.
   */
  currentYear: number;

  pax: ViewPerson;
  isFirstYear: boolean;
  /** His first post on record, or null. */
  firstPostEver: string | null;
  firstPostAoName: string | null;
  yearsIn: number;
  allTimePosts: number;

  totals: ViewTotals;
  /** Each post of the year, oldest first. */
  posts: ViewPost[];
  /** One entry per day of the year, by dayOfYear. */
  days: ViewDay[];
  /** Monday-to-Sunday weeks that touch the year, oldest first. */
  weeks: ViewWeek[];
  /** Always 12, January first. */
  months: ViewMonth[];
  /** Always 7, Sunday first. */
  weekdays: ViewWeekday[];
  streak: ViewStreak;

  /** The AOs he posted at, most posts first. Never empty in a story. */
  aos: ViewAo[];
  /** The AO he posted at most. */
  home: ViewAo;
  aoRace: ViewAoRace;
  map: ViewMap;

  crew: ViewCrew;
  q: ViewQ;
  /**
   * This year against last. Null when last year has no posts to compare or
   * could not be read. A man who posted last year, but not yet by the same
   * day of it, is compared against zero.
   */
  versus: ViewVersus | null;
}

export interface ViewPerson {
  /** His F3 name as recorded, or "A PAX" when he has none. */
  displayName: string;
  photoUrl: string | null;
}

interface ViewTotals {
  posts: number;
  /** Times he led, as Q or co-Q. */
  qs: number;
  aos: number;
  regions: number;
  /** Different men he posted with. */
  paxMet: number;
  /** Days with at least one post. */
  activeDays: number;
  /** Days with two or more posts. */
  doubleDays: number;
  /** Weeks with at least one post, of {@link totalWeeks}. */
  activeWeeks: number;
  /** Weeks of the year so far. */
  totalWeeks: number;
  /** Time at those posts, to the nearest hour. */
  hours: number;
}

interface ViewPost {
  date: string;
  dayOfYear: number;
  weekday: number;
  month: number;
  /** Index into {@link BreakdownView.weeks}. */
  week: number;
  aoKey: string;
  aoName: string;
  color: string;
  /** The headcount on the backblast, when one was recorded. */
  paxCount: number | null;
  /** He led it, as Q or co-Q. */
  wasQ: boolean;
  /** What the workout was called, when it had a name. */
  title: string | null;
}

export interface ViewDay {
  date: string;
  dayOfYear: number;
  weekday: number;
  month: number;
  posts: number;
  /** He led that day. */
  q: boolean;
  /** The AO (the first, on a day with two), or null with no post. */
  aoKey: string | null;
  color: string | null;
  /** Past {@link BreakdownView.asOf}: hasn't happened yet. */
  future: boolean;
}

interface ViewWeek {
  /** The Monday it starts on, which can be in the previous December. */
  start: string;
  /** The first day of the week that is inside the year. */
  firstDayOfYear: number;
  posts: number;
  future: boolean;
}

interface ViewMonth {
  /** "Jan" */
  label: string;
  /** "January" */
  name: string;
  index: number;
  posts: number;
  /** Times he led that month. */
  qs: number;
  /** His best month (the first, when several tie). */
  best: boolean;
  future: boolean;
}

interface ViewWeekday {
  /** "Sun" */
  label: string;
  /** "Sunday" */
  name: string;
  index: number;
  posts: number;
  /** Share of his posts, 0 to 100. */
  share: number;
  best: boolean;
}

interface ViewStreak {
  /** His longest run of weeks in a row with a post, inside the year. */
  weeks: number;
  /** The first and last day of that run inside the year, or null. */
  startDayOfYear: number | null;
  endDayOfYear: number | null;
  /** Weeks in a row he is on as of {@link BreakdownView.asOf}. */
  current: number;
  /** The most he posted in one week, and the Monday it started. */
  bestWeekPosts: number;
  bestWeekStart: string | null;
  /** The longest he went between posts in the year, in days. */
  longestGapDays: number;
}

interface ViewAo {
  key: string;
  name: string;
  color: string;
  posts: number;
  /** Times he led there. */
  qs: number;
  /** Share of his posts, 0 to 100. */
  share: number;
  /** His first and last post there this year, or null past the post cap. */
  firstDate: string | null;
  lastDate: string | null;
  regionLabel: string | null;
}

/** Where he posted, for a map drawn from the points alone. */
interface ViewMap {
  /** The AOs he posted at that have a place on a map, most posts first. */
  aos: {
    key: string;
    name: string;
    color: string;
    coords: { lat: number; lng: number };
    posts: number;
    regionLabel: string | null;
  }[];
  /**
   * Every AO he posted at in the order he first got to each, on the map or
   * not. An AO past the post cap, with no first date, is left out.
   */
  route: { key: string; name: string; color: string; date: string }[];
  /** The regions he posted in, most posts first. */
  regions: { label: string; posts: number }[];
  /** Miles between his two AOs that are farthest apart, or 0. */
  spanMiles: number;
}

/** His top AOs' running totals through the year, for a bar chart race. */
interface ViewAoRace {
  /** One frame per week so far; the Monday each starts on. */
  weekStarts: string[];
  /** Up to 6 AOs, the final leader first. */
  series: {
    key: string;
    name: string;
    color: string;
    /** Posts there through the end of each week: as long as weekStarts. */
    cumulative: number[];
  }[];
}

export interface ViewCrewMate extends ViewPerson {
  /** Stable per man, for a React key. */
  key: string;
  /** Workouts together this year. */
  together: number;
  /** Share of his posts this man was at, 0 to 100. */
  share: number;
  /** dayOfYear of each workout together, oldest first. */
  days: number[];
  /** Their first workout together this year, or null if none is dated. */
  firstTogether: string | null;
}

interface ViewCrew {
  totalMet: number;
  /** The men he posted with most: up to 16, most first. */
  top: ViewCrewMate[];
  /** The one he posted with most, or null for a man who posted alone. */
  bestie: ViewCrewMate | null;
  /**
   * There is one clear bestie: a man he posted with at least twice, and
   * more than anyone else. False on a tie for first, when naming one of
   * them would be a coin toss.
   */
  bestieClear: boolean;
  /**
   * Three to guess the bestie from, in a shuffled order that stays the same
   * for the same man and year. Empty unless two others trail the bestie.
   */
  guess: ViewCrewMate[];
}

export interface ViewBeatdown {
  date: string;
  aoKey: string;
  aoName: string;
  color: string;
  paxCount: number | null;
  title: string | null;
}

interface ViewQ {
  /** Times he led this year. Zero is common: handle it. */
  count: number;
  /** Each one he led, oldest first. */
  led: ViewBeatdown[];
  /** The one with the biggest recorded headcount, or null. */
  biggest: ViewBeatdown | null;
  /** The AO he led at most, or null. */
  favoriteAo: {
    key: string;
    name: string;
    color: string;
    count: number;
  } | null;
  /** Always 12: times he led per month. */
  byMonth: number[];
  /** The first time he ever led, or null for a man who never has. */
  firstEver: string | null;
  /** That first time was this year. */
  vqThisYear: boolean;
  /** Average recorded headcount at the workouts he led, rounded; 0 if none. */
  avgPax: number;
}

export interface ViewVersus {
  previousYear: number;
  /**
   * True when last year is counted only through the same day of the year,
   * because this year is not over.
   */
  throughSameDay: boolean;
  rows: ViewVersusRow[];
}

export interface ViewVersusRow {
  key: "posts" | "qs" | "aos" | "activeWeeks" | "paxMet" | "hours";
  label: string;
  current: number;
  previous: number;
}

const MONTH_NAMES = [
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

const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

/**
 * AO colours for the dark stage, the home AO first. An AO past the end of
 * the list gets the last, quiet one.
 */
export const AO_COLORS = [
  "#ff7a3d",
  "#7fd0ff",
  "#f2c14e",
  "#9be37a",
  "#c79bff",
  "#ff8fb1",
  "#5fe0c8",
  "#8aa8ff",
  "#e6e06b",
  "#ffa94d",
  "#9aa4b2",
] as const;

const DAY_MS = 86_400_000;
const utc = (date: string): number => Date.parse(`${date}T00:00:00Z`);
const iso = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** 0 for January 1 of the date's own year. */
export function dayOfYear(date: string): number {
  return Math.round((utc(date) - utc(`${date.slice(0, 4)}-01-01`)) / DAY_MS);
}

interface LatLng {
  lat: number;
  lng: number;
}

/** Straight-line distance in miles between two points. */
function milesBetween(a: LatLng, b: LatLng): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 3958.8 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/** The Monday on or before a date. */
function mondayOf(ms: number): number {
  const weekday = new Date(ms).getUTCDay();
  return ms - ((weekday + 6) % 7) * DAY_MS;
}

/** How many Monday-to-Sunday weeks hold at least one of these dates. */
function activeWeekCount(dates: readonly string[]): number {
  return new Set(dates.map((date) => mondayOf(utc(date)))).size;
}

const aoColor = (rank: number): string =>
  AO_COLORS[Math.min(rank, AO_COLORS.length - 1)]!;

const aoKey = (orgId: number): string => `org-${orgId}`;

/** A small, stable number from a string, for a shuffle that stays put. */
function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  }
  return h >>> 0;
}

const hoursOf = (minutes: number): number => Math.round(minutes / 60);

/** A man's F3 name as recorded, or "A PAX" when it is missing or blank. */
function nameOf(f3Name: string | null | undefined): string {
  // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank name must fall back too
  return f3Name?.trim() || "A PAX";
}

/**
 * The next year still to come for this story: the year after the one shown,
 * or this year when the story is of a year further back.
 */
export function yearAhead(data: BreakdownView): number {
  return Math.max(data.year + 1, data.currentYear);
}

/**
 * This year against last. For a year still going, `previous` is last year
 * as it stood on the same day, so the two are always like for like.
 */
function versus(
  breakdown: Breakdown,
  activeWeeks: number,
  previous: Breakdown | null,
): ViewVersus | null {
  if (!previous) return null;
  return {
    previousYear: previous.year,
    throughSameDay: !breakdown.complete,
    rows: [
      {
        key: "posts",
        label: "Posts",
        current: breakdown.totals.posts,
        previous: previous.totals.posts,
      },
      {
        key: "qs",
        label: "Times led",
        current: breakdown.leading.count,
        previous: previous.leading.count,
      },
      {
        key: "aos",
        label: "AOs",
        current: breakdown.totals.aos,
        previous: previous.totals.aos,
      },
      {
        key: "activeWeeks",
        label: "Weeks you posted",
        current: activeWeeks,
        previous: activeWeekCount(previous.postDates),
      },
      {
        key: "paxMet",
        label: "Men you posted with",
        current: breakdown.totals.paxMet,
        previous: previous.totals.paxMet,
      },
      {
        key: "hours",
        label: "Hours in the gloom",
        current: hoursOf(breakdown.totals.minutes),
        previous: hoursOf(previous.totals.minutes),
      },
    ],
  };
}

/**
 * Lay a year out for the scenes.
 * @param breakdown A year with at least one post
 * @param previous The year before, when he posted in it and it loaded: as
 *   it stood on the same day when this year is not over
 * @param currentYear The year it is today. Left out, it is the soonest it
 *   can be: the year shown while that is still going, the next once it is over
 */
export function buildBreakdownView(
  breakdown: Breakdown,
  previous: Breakdown | null = null,
  currentYear?: number,
): BreakdownView {
  const { year, totals } = breakdown;
  const yearStart = utc(`${year}-01-01`);
  const daysInYear = Math.round(
    (utc(`${year + 1}-01-01`) - yearStart) / DAY_MS,
  );
  const asOfDay = dayOfYear(breakdown.throughDate);

  // AOs, coloured by rank
  const aos: ViewAo[] = breakdown.places.map((place, rank) => ({
    key: aoKey(place.orgId),
    name: place.name || "An AO",
    color: aoColor(rank),
    posts: place.posts,
    qs: place.led,
    share: totals.posts ? Math.round((place.posts / totals.posts) * 100) : 0,
    firstDate: null,
    lastDate: null,
    regionLabel: place.regionName,
  }));
  const aoByKey = new Map(aos.map((ao) => [ao.key, ao]));
  const unknownAo = (key: string): ViewAo => ({
    key,
    name: "An AO",
    color: aoColor(AO_COLORS.length),
    posts: 0,
    qs: 0,
    share: 0,
    firstDate: null,
    lastDate: null,
    regionLabel: null,
  });

  // Weeks that touch the year
  const weeks: ViewWeek[] = [];
  const lastDay = yearStart + (daysInYear - 1) * DAY_MS;
  for (let start = mondayOf(yearStart); start <= lastDay; start += 7 * DAY_MS) {
    const firstInYear = Math.max(start, yearStart);
    const firstDayOfYear = Math.round((firstInYear - yearStart) / DAY_MS);
    weeks.push({
      start: iso(start),
      firstDayOfYear,
      posts: 0,
      future: firstDayOfYear > asOfDay,
    });
  }
  const firstMonday = mondayOf(yearStart);
  const weekOf = (date: string): number =>
    Math.round((mondayOf(utc(date)) - firstMonday) / (7 * DAY_MS));

  const days: ViewDay[] = Array.from({ length: daysInYear }, (_, d) => {
    const at = new Date(yearStart + d * DAY_MS);
    return {
      date: iso(at.getTime()),
      dayOfYear: d,
      weekday: at.getUTCDay(),
      month: at.getUTCMonth(),
      posts: 0,
      q: false,
      aoKey: null,
      color: null,
      future: d > asOfDay,
    };
  });

  const qsByMonth = Array.from({ length: 12 }, () => 0);
  const posts: ViewPost[] = breakdown.posts.map((row) => {
    const key = aoKey(row.orgId);
    const ao = aoByKey.get(key) ?? unknownAo(key);
    const d = dayOfYear(row.date);
    const day = days[d]!;
    const wasQ = row.attendanceType !== "pax";
    const week = weekOf(row.date);
    day.posts++;
    day.q ||= wasQ;
    day.aoKey ??= ao.key;
    day.color ??= ao.color;
    weeks[week]!.posts++;
    if (wasQ) qsByMonth[day.month]!++;
    ao.firstDate ??= row.date;
    ao.lastDate = row.date;
    return {
      date: row.date,
      dayOfYear: d,
      weekday: day.weekday,
      month: day.month,
      week,
      aoKey: ao.key,
      aoName: ao.name,
      color: ao.color,
      paxCount: row.paxCount,
      wasQ,
      title: row.title,
    };
  });

  const bestMonth = breakdown.months.indexOf(Math.max(...breakdown.months));
  const months: ViewMonth[] = breakdown.months.map((count, index) => ({
    label: MONTH_NAMES[index]!.slice(0, 3),
    name: MONTH_NAMES[index]!,
    index,
    posts: count,
    qs: qsByMonth[index]!,
    best: count > 0 && index === bestMonth,
    future:
      utc(`${year}-${String(index + 1).padStart(2, "0")}-01`) >
      utc(breakdown.throughDate),
  }));

  const bestWeekday = breakdown.weekdays.indexOf(
    Math.max(...breakdown.weekdays),
  );
  const weekdays: ViewWeekday[] = breakdown.weekdays.map((count, index) => ({
    label: WEEKDAY_NAMES[index]!.slice(0, 3),
    name: WEEKDAY_NAMES[index]!,
    index,
    posts: count,
    share: totals.posts ? Math.round((count / totals.posts) * 100) : 0,
    best: count > 0 && index === bestWeekday,
  }));

  // The longest run of weeks with a post, where it sits, and the run he is on
  const elapsedWeeks = weeks.filter((week) => !week.future);
  let run = 0;
  let longest = 0;
  let longestEnd = -1;
  let bestWeek = -1;
  elapsedWeeks.forEach((week, i) => {
    run = week.posts > 0 ? run + 1 : 0;
    if (run > longest) {
      longest = run;
      longestEnd = i;
    }
    if (week.posts > (elapsedWeeks[bestWeek]?.posts ?? 0)) bestWeek = i;
  });
  let current = 0;
  for (
    let i = elapsedWeeks.length - 1;
    i >= 0 && elapsedWeeks[i]!.posts > 0;
    i--
  ) {
    current++;
  }
  const postDays = [...new Set(posts.map((post) => post.dayOfYear))];
  let longestGapDays = 0;
  for (let i = 1; i < postDays.length; i++) {
    longestGapDays = Math.max(
      longestGapDays,
      postDays[i]! - postDays[i - 1]! - 1,
    );
  }
  const streakStartWeek = longest > 0 ? weeks[longestEnd - longest + 1]! : null;
  const streakEndWeek = longest > 0 ? weeks[longestEnd]! : null;

  // Running totals for his top AOs, a frame a week
  const raceWeeks = elapsedWeeks.length;
  const aoRace: ViewAoRace = {
    weekStarts: elapsedWeeks.map((week) => week.start),
    series: aos.slice(0, 6).map((ao) => {
      const perWeek = Array.from({ length: raceWeeks }, () => 0);
      for (const post of posts) {
        if (post.aoKey === ao.key && post.week < raceWeeks)
          perWeek[post.week]!++;
      }
      let total = 0;
      return {
        key: ao.key,
        name: ao.name,
        color: ao.color,
        cumulative: perWeek.map((count) => (total += count)),
      };
    }),
  };

  // The workouts he led
  const led: ViewBeatdown[] = posts
    .filter((post) => post.wasQ)
    .map(({ date, aoKey: key, aoName, color, paxCount, title }) => ({
      date,
      aoKey: key,
      aoName,
      color,
      paxCount,
      title,
    }));
  const counted = led.filter((beatdown) => beatdown.paxCount !== null);
  const biggest = counted.reduce<ViewBeatdown | null>(
    (best, beatdown) =>
      !best || beatdown.paxCount! > best.paxCount! ? beatdown : best,
    null,
  );
  const ledAt = new Map<string, number>();
  for (const beatdown of led) {
    ledAt.set(beatdown.aoKey, (ledAt.get(beatdown.aoKey) ?? 0) + 1);
  }
  const favorite = [...ledAt.entries()].sort((a, b) => b[1] - a[1])[0];
  const favoriteAo = favorite
    ? (aoByKey.get(favorite[0]) ?? unknownAo(favorite[0]))
    : null;

  const activeWeeks = elapsedWeeks.filter((week) => week.posts > 0).length;

  // Where he posted: the AOs with coordinates, the order he reached each
  // AO, his regions, and how far apart his two farthest AOs are
  const located = breakdown.places.flatMap((place) => {
    const ao = aoByKey.get(aoKey(place.orgId));
    if (!ao || place.latitude === null || place.longitude === null) return [];
    return [
      {
        key: ao.key,
        name: ao.name,
        color: ao.color,
        coords: { lat: place.latitude, lng: place.longitude },
        posts: ao.posts,
        regionLabel: ao.regionLabel,
      },
    ];
  });
  let spanMiles = 0;
  located.forEach((a, i) => {
    for (const b of located.slice(i + 1)) {
      spanMiles = Math.max(spanMiles, milesBetween(a.coords, b.coords));
    }
  });
  const perRegion = new Map<string, number>();
  for (const ao of aos) {
    if (ao.regionLabel === null) continue;
    perRegion.set(
      ao.regionLabel,
      (perRegion.get(ao.regionLabel) ?? 0) + ao.posts,
    );
  }

  // The men he posted with most, and the one above the rest
  const mates: ViewCrewMate[] = breakdown.crew.map((mate) => ({
    key: `user-${mate.userId}`,
    displayName: nameOf(mate.f3Name),
    photoUrl: mate.avatarUrl,
    together: mate.together,
    share: totals.posts ? Math.round((mate.together / totals.posts) * 100) : 0,
    days: mate.dates.map(dayOfYear),
    firstTogether: mate.dates[0] ?? null,
  }));
  const bestie = mates[0] ?? null;
  // Two men he posted with less than his bestie: only then is there one
  // right answer to guess
  const decoys = bestie
    ? mates.slice(1, 8).filter((mate) => mate.together < bestie.together)
    : [];
  const shuffle = (mate: ViewCrewMate) =>
    hash(`${mate.key}:${breakdown.user.id}:${year}`);
  const guess =
    bestie && decoys[0] && decoys[1]
      ? [bestie, decoys[0], decoys[1]].sort((a, b) => shuffle(a) - shuffle(b))
      : [];

  return {
    year,
    asOf: breakdown.throughDate,
    complete: breakdown.complete,
    daysElapsed: asOfDay + 1,
    daysInYear,
    currentYear: Math.max(
      currentYear ?? (breakdown.complete ? year + 1 : year),
      year,
    ),
    pax: {
      displayName: nameOf(breakdown.user.f3Name),
      photoUrl: breakdown.user.avatarUrl,
    },
    isFirstYear: breakdown.lifetime.isFirstYear,
    firstPostEver: breakdown.lifetime.firstPostDate,
    firstPostAoName: breakdown.lifetime.firstPostAoName,
    yearsIn: breakdown.lifetime.yearsIn,
    allTimePosts: breakdown.lifetime.postsThroughYear,
    totals: {
      posts: totals.posts,
      qs: breakdown.leading.count,
      aos: totals.aos,
      regions: totals.regions,
      paxMet: totals.paxMet,
      activeDays: totals.daysPosted,
      doubleDays: days.filter((day) => day.posts >= 2).length,
      activeWeeks,
      totalWeeks: elapsedWeeks.length,
      hours: hoursOf(totals.minutes),
    },
    posts,
    days,
    weeks,
    months,
    weekdays,
    streak: {
      weeks: breakdown.streak.longestWeeks,
      startDayOfYear: streakStartWeek?.firstDayOfYear ?? null,
      endDayOfYear: streakEndWeek
        ? Math.min(streakEndWeek.firstDayOfYear + 6, daysInYear - 1, asOfDay)
        : null,
      current,
      bestWeekPosts: breakdown.streak.bestWeekPosts,
      bestWeekStart: elapsedWeeks[bestWeek]?.start ?? null,
      longestGapDays,
    },
    aos,
    home: aos[0] ?? unknownAo("org-0"),
    aoRace,
    map: {
      aos: located,
      route: aos
        .flatMap((ao) =>
          ao.firstDate === null
            ? []
            : [
                {
                  key: ao.key,
                  name: ao.name,
                  color: ao.color,
                  date: ao.firstDate,
                },
              ],
        )
        .sort((a, b) => a.date.localeCompare(b.date)),
      regions: [...perRegion.entries()]
        .map(([label, count]) => ({ label, posts: count }))
        .sort((a, b) => b.posts - a.posts || a.label.localeCompare(b.label)),
      spanMiles: Math.round(spanMiles),
    },
    crew: {
      totalMet: totals.paxMet,
      top: mates,
      bestie,
      bestieClear:
        bestie !== null &&
        bestie.together >= 2 &&
        (mates[1] === undefined || mates[1].together < bestie.together),
      guess,
    },
    q: {
      count: breakdown.leading.count,
      led,
      biggest,
      favoriteAo: favoriteAo
        ? {
            key: favoriteAo.key,
            name: favoriteAo.name,
            color: favoriteAo.color,
            count: favorite![1],
          }
        : null,
      byMonth: qsByMonth,
      firstEver: breakdown.leading.firstEverDate,
      vqThisYear: breakdown.leading.firstThisYear,
      avgPax: counted.length
        ? Math.round(
            counted.reduce((sum, beatdown) => sum + beatdown.paxCount!, 0) /
              counted.length,
          )
        : 0,
    },
    versus: versus(breakdown, activeWeeks, previous),
  };
}
