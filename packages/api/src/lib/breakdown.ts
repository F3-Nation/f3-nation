/**
 * Beatdown Breakdown: one man's year, worked out from his attendance.
 *
 * This file is the arithmetic only. It takes rows already read from the
 * database and has no I/O, so the counting rules in
 * docs/specs/me-beatdown-breakdown.md are tested without one. What the reads
 * themselves leave out (planned, cancelled, excluded and private workouts)
 * is in ../router/me/breakdown.ts and tested against the database.
 */

/** A workout he attended, as actual (not planned) attendance. */
export interface BreakdownPost {
  eventInstanceId: number;
  /** The event's start date, `YYYY-MM-DD`. */
  date: string;
  /** The org the event belongs to: an AO, or sometimes a region. */
  orgId: number;
  attendanceType: "pax" | "q" | "co_q";
  /** The headcount recorded on the backblast, when one was. */
  paxCount: number | null;
  /** What the event was called, usually the backblast's title. */
  title: string | null;
  /** The event's start and end time as recorded, usually `HHMM`. */
  startTime: string | null;
  endTime: string | null;
  /** Where it met, when the event has a location with coordinates. */
  location: { id: number; latitude: number; longitude: number } | null;
}

/** An org he posted at, with the region it sits under. */
export interface BreakdownOrg {
  id: number;
  name: string;
  regionId: number | null;
  regionName: string | null;
}

/** What is known about him from before, and up to, the year. */
interface BreakdownHistory {
  /** Posts on dates before January 1 of the year. */
  postsBeforeYear: number;
  /** Posts in the calendar year before this one. */
  previousYearPosts: number;
  /**
   * The start date he set on his own profile, when it is a real date. It
   * outranks his first recorded post for which year of his this is: many men
   * started before their region recorded attendance here.
   */
  startDate: string | null;
  /** His first post ever, up to the end of the year. */
  firstPostDate: string | null;
  firstPostOrgId: number | null;
  /** The first time he led (Q or co-Q) ever, up to the end of the year. */
  firstLedDate: string | null;
}

export interface BreakdownCrewMember {
  userId: number;
  f3Name: string | null;
  avatarUrl: string | null;
  /** Workouts in the year both men attended. */
  together: number;
  /** The date of each of those workouts, oldest first: one per workout. */
  dates: string[];
}

export interface BreakdownInput {
  year: number;
  /** Today, `YYYY-MM-DD` in UTC. */
  today: string;
  user: { id: number; f3Name: string | null; avatarUrl: string | null };
  /** His posts in the year, any order. One per event instance. */
  posts: BreakdownPost[];
  orgs: Map<number, BreakdownOrg>;
  history: BreakdownHistory;
  /** The men he posted with most, most first. */
  crew: BreakdownCrewMember[];
  /** How many different men he posted with. */
  paxMet: number;
}

interface BreakdownPlace {
  orgId: number;
  name: string;
  regionId: number | null;
  regionName: string | null;
  posts: number;
  /** Posts here where he was the Q or a co-Q. */
  led: number;
  /** Where most of his posts here met, when any had coordinates. */
  latitude: number | null;
  longitude: number | null;
}

/** One of his posts, as the story draws it. */
interface BreakdownPostRow {
  date: string;
  orgId: number;
  attendanceType: "pax" | "q" | "co_q";
  paxCount: number | null;
  /** When it started, `HHMM` in the workout's own local time. */
  startTime: string | null;
  title: string | null;
}

export interface Breakdown {
  year: number;
  complete: boolean;
  throughDate: string;
  user: { id: number; f3Name: string | null; avatarUrl: string | null };
  totals: {
    posts: number;
    qs: number;
    coQs: number;
    daysPosted: number;
    aos: number;
    regions: number;
    paxMet: number;
    minutes: number;
  };
  lifetime: {
    postsThroughYear: number;
    firstPostDate: string | null;
    firstPostAoName: string | null;
    yearsIn: number;
    isFirstYear: boolean;
  };
  previousYear: { posts: number };
  months: number[];
  weekdays: number[];
  postDates: string[];
  posts: BreakdownPostRow[];
  streak: { longestWeeks: number; bestWeekPosts: number };
  places: BreakdownPlace[];
  home: BreakdownPlace | null;
  crew: BreakdownCrewMember[];
  leading: {
    count: number;
    firstEverDate: string | null;
    firstThisYear: boolean;
    biggestPaxCount: number | null;
  };
}

/** How many places and crew members a Breakdown carries at most. */
export const BREAKDOWN_MAX_PLACES = 50;
export const BREAKDOWN_MAX_CREW = 16;
/** More than any man posts in a year; a guard, not a page size. */
export const BREAKDOWN_MAX_POSTS = 1000;
/** A post with no usable start and end time is counted as this long. */
export const BREAKDOWN_DEFAULT_MINUTES = 60;
/** A recorded length past this is taken for a typo, not a workout. */
const BREAKDOWN_LONGEST_MINUTES = 240;

const DAY_MS = 86_400_000;
/** Monday, January 5, 1970: the first Monday of the epoch. */
const FIRST_MONDAY_MS = 4 * DAY_MS;

const utcMs = (date: string): number => Date.parse(`${date}T00:00:00Z`);

/** Which Monday-to-Sunday week a date is in, counted from the epoch. */
export const weekIndex = (date: string): number =>
  Math.floor((utcMs(date) - FIRST_MONDAY_MS) / (7 * DAY_MS));

/** Minutes past midnight for a time recorded as `HHMM`, or null. */
const clockMinutes = (time: string | null): number | null => {
  if (time === null || !/^\d{4}$/.test(time)) return null;
  const hours = Number(time.slice(0, 2));
  const minutes = Number(time.slice(2));
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : null;
};

/** How long a post lasted, from its recorded times or the default. */
const postMinutes = (post: BreakdownPost): number => {
  const start = clockMinutes(post.startTime);
  const end = clockMinutes(post.endTime);
  const length = start !== null && end !== null ? end - start : 0;
  return length > 0 && length <= BREAKDOWN_LONGEST_MINUTES
    ? length
    : BREAKDOWN_DEFAULT_MINUTES;
};

/** The last date of the year that has happened yet, `YYYY-MM-DD`. */
export const breakdownThroughDate = (year: number, today: string): string => {
  const yearEnd = `${year}-12-31`;
  return today < yearEnd ? today : yearEnd;
};

export const buildBreakdown = (input: BreakdownInput): Breakdown => {
  const { year, today, posts, orgs, history } = input;
  const yearEnd = `${year}-12-31`;

  const months = Array.from({ length: 12 }, () => 0);
  const weekdays = Array.from({ length: 7 }, () => 0);
  const dates = new Set<string>();
  const perWeek = new Map<number, number>();
  const perOrg = new Map<
    number,
    {
      posts: number;
      led: number;
      locations: Map<
        number,
        { posts: number; latitude: number; longitude: number }
      >;
    }
  >();
  let minutes = 0;
  let qs = 0;
  let coQs = 0;
  let biggestPaxCount: number | null = null;

  for (const post of posts) {
    const day = new Date(utcMs(post.date));
    months[day.getUTCMonth()]!++;
    weekdays[day.getUTCDay()]!++;
    dates.add(post.date);
    const week = weekIndex(post.date);
    perWeek.set(week, (perWeek.get(week) ?? 0) + 1);

    const led = post.attendanceType !== "pax";
    if (post.attendanceType === "q") qs++;
    if (post.attendanceType === "co_q") coQs++;
    if (led && post.paxCount !== null) {
      biggestPaxCount = Math.max(biggestPaxCount ?? 0, post.paxCount);
    }
    minutes += postMinutes(post);
    const tally = perOrg.get(post.orgId) ?? {
      posts: 0,
      led: 0,
      locations: new Map<
        number,
        { posts: number; latitude: number; longitude: number }
      >(),
    };
    tally.posts++;
    if (led) tally.led++;
    if (post.location) {
      const { id, latitude, longitude } = post.location;
      const spot = tally.locations.get(id) ?? { posts: 0, latitude, longitude };
      spot.posts++;
      tally.locations.set(id, spot);
    }
    perOrg.set(post.orgId, tally);
  }

  // Most posts first; the lower org id breaks a tie so the order is stable
  const places: BreakdownPlace[] = [...perOrg.entries()]
    .map(([orgId, tally]) => {
      const org = orgs.get(orgId);
      // Where most of his posts here met; the lower location id on a tie
      const [spot] = [...tally.locations.entries()].sort(
        ([aId, a], [bId, b]) => b.posts - a.posts || aId - bId,
      );
      return {
        orgId,
        name: org?.name ?? "",
        regionId: org?.regionId ?? null,
        regionName: org?.regionName ?? null,
        posts: tally.posts,
        led: tally.led,
        latitude: spot?.[1].latitude ?? null,
        longitude: spot?.[1].longitude ?? null,
      };
    })
    .sort((a, b) => b.posts - a.posts || a.orgId - b.orgId);

  const regions = new Set(
    places.map((place) => place.regionId).filter((id) => id !== null),
  );

  // The longest run of back-to-back weeks with at least one post
  let longestWeeks = 0;
  let run = 0;
  let previous: number | null = null;
  for (const week of [...perWeek.keys()].sort((a, b) => a - b)) {
    run = previous !== null && week === previous + 1 ? run + 1 : 1;
    longestWeeks = Math.max(longestWeeks, run);
    previous = week;
  }

  // His own start date outranks his first post, unless it is still to come on
  // the last date counted
  const through = breakdownThroughDate(year, today);
  const started = [history.startDate, history.firstPostDate].find(
    (date) => date !== null && date <= through,
  );
  const startYear = started ? Number(started.slice(0, 4)) : null;
  const led = qs + coQs;

  return {
    year,
    complete: today > yearEnd,
    throughDate: breakdownThroughDate(year, today),
    user: input.user,
    totals: {
      posts: posts.length,
      qs,
      coQs,
      daysPosted: dates.size,
      aos: places.length,
      regions: regions.size,
      paxMet: input.paxMet,
      minutes,
    },
    lifetime: {
      postsThroughYear: history.postsBeforeYear + posts.length,
      firstPostDate: history.firstPostDate,
      firstPostAoName:
        history.firstPostOrgId === null
          ? null
          : (orgs.get(history.firstPostOrgId)?.name ?? null),
      yearsIn: startYear === null ? 0 : Math.max(0, year - startYear + 1),
      isFirstYear: startYear === year,
    },
    previousYear: { posts: history.previousYearPosts },
    months,
    weekdays,
    postDates: [...dates].sort(),
    // Oldest first; the event instance id keeps two posts on one date in a
    // stable order
    posts: [...posts]
      .sort(
        (a, b) =>
          a.date.localeCompare(b.date) || a.eventInstanceId - b.eventInstanceId,
      )
      .slice(0, BREAKDOWN_MAX_POSTS)
      .map((post) => ({
        date: post.date,
        orgId: post.orgId,
        attendanceType: post.attendanceType,
        paxCount: post.paxCount,
        startTime:
          clockMinutes(post.startTime) === null ? null : post.startTime,
        title: post.title?.trim() ? post.title.trim() : null,
      })),
    streak: {
      longestWeeks,
      bestWeekPosts: Math.max(0, ...perWeek.values()),
    },
    places: places.slice(0, BREAKDOWN_MAX_PLACES),
    home: places[0] ?? null,
    crew: input.crew.slice(0, BREAKDOWN_MAX_CREW),
    leading: {
      count: led,
      firstEverDate: history.firstLedDate,
      firstThisYear:
        led > 0 && history.firstLedDate?.slice(0, 4) === String(year),
      biggestPaxCount,
    },
  };
};
