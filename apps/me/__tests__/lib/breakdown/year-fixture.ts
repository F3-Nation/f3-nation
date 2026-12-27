import type { Breakdown } from "@/lib/breakdown/story";
import type { BreakdownView } from "@/lib/breakdown/view";
import { sameDayLastYear } from "@/lib/breakdown/story";
import { buildBreakdownView } from "@/lib/breakdown/view";

type Row = Breakdown["posts"][number];

const ORGS = [
  {
    orgId: 1,
    name: "The Depot",
    regionId: 10,
    regionName: "Riverside",
    latitude: 35.2,
    longitude: -80.8,
  },
  {
    orgId: 2,
    name: "Ironworks",
    regionId: 10,
    regionName: "Riverside",
    latitude: 35.3,
    longitude: -80.9,
  },
  {
    orgId: 3,
    name: "Summit",
    regionId: 11,
    regionName: "Highlands",
    latitude: null,
    longitude: null,
  },
  {
    orgId: 4,
    name: "Quarry",
    regionId: 10,
    regionName: "Riverside",
    latitude: 35.1,
    longitude: -80.7,
  },
] as const;

const CREW_NAMES = [
  "Hammer",
  "",
  "Chisel",
  "Anvil",
  "Rivet",
  "Forge",
  "Tongs",
  "Bellows",
  "Slag",
  "Ingot",
  "Crucible",
  "Billet",
  "Flux",
  "Quench",
  "Mandrel",
  "Swage",
];

const DAY_MS = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const mondayIndex = (date: string) =>
  Math.floor((Date.parse(`${date}T00:00:00Z`) - 4 * DAY_MS) / (7 * DAY_MS));

export interface YearOptions {
  year?: number;
  /** The last day counted. Defaults to December 31 (a finished year). */
  throughDate?: string;
  /** Post every this many days. */
  every?: number;
  /** Lead every this many posts; 0 for a man who never led. */
  leadEvery?: number;
  /** How many of the four AOs he gets to. */
  aos?: number;
  /** How many men are in his crew list. */
  crew?: number;
  f3Name?: string | null;
  /** Posts on record before this year. */
  postsBefore?: number;
  previousYearPosts?: number;
}

/**
 * A whole, self-consistent year as `me.breakdown` would return it: a post
 * every few days from January 2, rotating through the AOs (the first gets
 * half of them), with every total worked out from those same rows. The same
 * options always give the same year.
 */
export function yearFixture(options: YearOptions = {}): Breakdown {
  const {
    year = 2025,
    throughDate = `${year}-12-31`,
    every = 4,
    leadEvery = 8,
    aos = 4,
    crew = 6,
    f3Name = "Sandbag",
    postsBefore = 200,
    previousYearPosts = 80,
  } = options;

  const rows: Row[] = [];
  const end = Date.parse(`${throughDate}T00:00:00Z`);
  for (
    let at = Date.parse(`${year}-01-02T00:00:00Z`), i = 0;
    at <= end;
    at += every * DAY_MS, i++
  ) {
    const led = leadEvery > 0 && i % leadEvery === leadEvery - 1;
    // Every other post at the home AO, the rest shared out
    const org =
      ORGS[i % 2 === 0 ? 0 : 1 + (((i - 1) / 2) % Math.max(aos - 1, 1))]!;
    rows.push({
      date: iso(at),
      orgId: aos === 1 ? 1 : org.orgId,
      attendanceType: led
        ? i % (leadEvery * 3) === leadEvery - 1
          ? "co_q"
          : "q"
        : "pax",
      paxCount: led ? 10 + (i % 17) : i % 3 === 0 ? null : 8 + (i % 9),
      startTime: i % 5 === 4 ? null : i % 7 === 6 ? "0700" : "0530",
      title: led ? `Beatdown ${i + 1}` : null,
    });
  }

  const months = Array.from({ length: 12 }, () => 0);
  const weekdays = Array.from({ length: 7 }, () => 0);
  const perWeek = new Map<number, number>();
  const perOrg = new Map<number, { posts: number; led: number }>();
  for (const row of rows) {
    const day = new Date(`${row.date}T00:00:00Z`);
    months[day.getUTCMonth()]!++;
    weekdays[day.getUTCDay()]!++;
    perWeek.set(
      mondayIndex(row.date),
      (perWeek.get(mondayIndex(row.date)) ?? 0) + 1,
    );
    const tally = perOrg.get(row.orgId) ?? { posts: 0, led: 0 };
    tally.posts++;
    if (row.attendanceType !== "pax") tally.led++;
    perOrg.set(row.orgId, tally);
  }
  let longestWeeks = 0;
  let run = 0;
  let previous: number | null = null;
  for (const week of [...perWeek.keys()].sort((a, b) => a - b)) {
    run = previous !== null && week === previous + 1 ? run + 1 : 1;
    longestWeeks = Math.max(longestWeeks, run);
    previous = week;
  }
  const places = [...perOrg.entries()]
    .map(([orgId, tally]) => {
      const org = ORGS.find((each) => each.orgId === orgId)!;
      return { ...org, ...tally };
    })
    .sort((a, b) => b.posts - a.posts || a.orgId - b.orgId);
  const ledRows = rows.filter((row) => row.attendanceType !== "pax");
  const firstYear = postsBefore === 0;

  return {
    year,
    complete: throughDate === `${year}-12-31`,
    throughDate,
    user: { id: 42, f3Name, avatarUrl: null },
    totals: {
      posts: rows.length,
      qs: rows.filter((row) => row.attendanceType === "q").length,
      coQs: rows.filter((row) => row.attendanceType === "co_q").length,
      daysPosted: new Set(rows.map((row) => row.date)).size,
      aos: places.length,
      regions: new Set(places.map((place) => place.regionId)).size,
      paxMet: crew === 0 ? 0 : crew + 40,
      // 45 minutes where a start time is on record, an hour where not
      minutes: rows.reduce((sum, row) => sum + (row.startTime ? 45 : 60), 0),
    },
    lifetime: {
      postsThroughYear: postsBefore + rows.length,
      firstPostDate: firstYear ? (rows[0]?.date ?? null) : `${year - 4}-03-04`,
      firstPostAoName: "The Depot",
      yearsIn: firstYear ? 1 : 5,
      isFirstYear: firstYear,
    },
    previousYear: { posts: firstYear ? 0 : previousYearPosts },
    months,
    weekdays,
    postDates: [...new Set(rows.map((row) => row.date))],
    posts: rows,
    streak: {
      longestWeeks,
      bestWeekPosts: Math.max(0, ...perWeek.values()),
    },
    places,
    home: places[0] ?? null,
    crew: Array.from({ length: crew }, (_, i) => {
      const together = Math.max(1, Math.round(rows.length * (0.6 - i * 0.08)));
      return {
        userId: 100 + i,
        f3Name: i === 1 ? null : (CREW_NAMES[i] ?? `Pax ${i}`),
        avatarUrl: i === 0 ? "https://example.test/hammer.png" : null,
        together,
        // Spread evenly through his posts, the first of them included
        dates: Array.from(
          { length: together },
          (_, n) => rows[Math.floor((n * rows.length) / together)]!.date,
        ),
      };
    }),
    leading: {
      count: ledRows.length,
      firstEverDate: ledRows.length
        ? firstYear
          ? ledRows[0]!.date
          : `${year - 3}-06-01`
        : null,
      firstThisYear: ledRows.length > 0 && firstYear,
      biggestPaxCount: ledRows.length
        ? Math.max(...ledRows.map((row) => row.paxCount ?? 0))
        : null,
    },
  };
}

/**
 * {@link yearFixture} laid out for the scenes, with the year before it: all
 * of it for a finished year, and through the same day for one still going.
 */
export function viewFixture(options: YearOptions = {}): BreakdownView {
  const breakdown = yearFixture(options);
  const year = breakdown.year;
  const previous =
    breakdown.previousYear.posts > 0
      ? yearFixture({
          year: year - 1,
          every: 5,
          leadEvery: 10,
          aos: 3,
          throughDate: breakdown.complete
            ? undefined
            : sameDayLastYear(breakdown.throughDate),
        })
      : null;
  return buildBreakdownView(breakdown, previous);
}
