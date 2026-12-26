import type {
  BreakdownView,
  ViewVersus,
  ViewVersusRow,
} from "@/lib/breakdown/view";
import { sameDayLastYear } from "@/lib/breakdown/story";
import { yearAhead } from "@/lib/breakdown/view";
import { formatDate, plural } from "../../motion";

/** When the first row of the tape comes in, and how far apart they are. */
const ROW_START = 1250;
const ROW_STEP = 400;
/** The line from day one is drawn from here, for this long (see the css). */
const LINE_START = 1250;
const LINE_MS = 1700;

type Side = "cur" | "prev" | "even";
export type Tone = "up" | "down" | "even" | "new";

interface TapeRow {
  key: ViewVersusRow["key"];
  label: string;
  current: number;
  previous: number;
  /** Bar lengths, 0 to 1 of half the tape, against the larger of the two. */
  curW: number;
  prevW: number;
  winner: Side;
  /** "+44%", "+4", "new", "even" */
  chip: string;
  tone: Tone;
  /** When the row comes in, ms after the scene does. */
  delay: number;
  /** The row in a sentence, for a screen reader. */
  said: string;
}

interface Verdict {
  kind: "win" | "loss" | "draw";
  head: string;
  tail: string;
  /** What is pinned on the corner that took it, or null for a draw. */
  belt: string | null;
}

/** The row that grew most, in words; or a kind word when none did. */
interface Swing {
  tag: string | null;
  lead: string;
  rest: string;
}

/** He posted last year too: the tale of the tape. */
export interface FightStory {
  variant: "fight";
  year: number;
  previousYear: number;
  rows: TapeRow[];
  verdict: Verdict;
  /** When the verdict lands, ms after the scene comes in. */
  verdictDelay: number;
  swing: Swing;
  /** "December 23" when this year is counted through that day; or null. */
  through: string | null;
  /**
   * The day last year is counted through when it is not that same one:
   * "February 28" on a leap day. Null otherwise.
   */
  previousThrough: string | null;
}

interface Tick {
  x: number;
  color: string;
  q: boolean;
  /** When it comes up, ms after the scene does: as the line reaches it. */
  delay: number;
}

/** From his first post to the last day counted; positions are 0-100. */
interface Timeline {
  segments: { from: number; width: number; kind: "now" | "past" }[];
  ticks: Tick[];
  marks: { x: number; label: string }[];
  startLabel: string;
  startDate: string;
  endLabel: string;
  endDate: string;
  said: string;
}

export interface SoloStat {
  value: number;
  label: string;
}

/**
 * Nobody in the other corner: a man in his first year, or one whose last
 * year there are no numbers for. The line from day one runs to today instead.
 */
export interface SoloStory {
  variant: "rookie" | "lifetime";
  year: number;
  previousYear: number;
  nextYear: number;
  titleLead: string;
  titleFire: string;
  emptyCaption: string;
  hero: SoloStat;
  timeline: Timeline;
  stats: SoloStat[];
  closing: string;
}

export type VersusStory = FightStory | SoloStory;

const count = (n: number): string => n.toLocaleString("en-US");

/** Whole days from one `YYYY-MM-DD` to another. */
export function daysBetween(from: string, to: string): number {
  const utc = (date: string) => {
    const [y, m, d] = date.split("-").map(Number);
    return Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1);
  };
  return Math.round((utc(to) - utc(from)) / 86_400_000);
}

function clampPercent(share: number): number {
  return Math.min(Math.max(share, 0), 1) * 100;
}

/** What goes in a row's chip: this year against last. */
export function describeDelta(
  current: number,
  previous: number,
): { text: string; tone: Tone } {
  if (current === previous) return { text: "even", tone: "even" };
  if (previous === 0) return { text: "new", tone: "new" };
  const diff = current - previous;
  const sign = diff > 0 ? "+" : "\u2212";
  const percent = Math.round((Math.abs(diff) / previous) * 100);
  // "+300%" of 2 is noise: with small numbers, say how many
  const text =
    previous < 10 || percent === 0 || percent > 999
      ? `${sign}${count(Math.abs(diff))}`
      : `${sign}${percent}%`;
  return { text, tone: diff > 0 ? "up" : "down" };
}

/** A post on the line, coming up as the line reaches it. */
function tick(x: number, color: string, q: boolean): Tick {
  // the line is drawn ease-in-out: when is it this far along?
  const p = x / 100;
  const t = p < 0.5 ? Math.sqrt(p / 2) : 1 - Math.sqrt((1 - p) / 2);
  return { x, color, q, delay: Math.round(LINE_START + t * LINE_MS) };
}

// -------------------------------------------------------------------
// He posted last year: the tale of the tape
// -------------------------------------------------------------------

/** The row with the largest relative gain, as a sentence. */
function describeSwing(data: BreakdownView, versus: ViewVersus): Swing {
  let best: ViewVersusRow | null = null;
  let bestGain = 0;
  for (const row of versus.rows) {
    if (row.current <= row.previous) continue;
    const gain =
      row.previous > 0
        ? (row.current - row.previous) / row.previous
        : Number.MAX_VALUE;
    if (gain > bestGain) {
      best = row;
      bestGain = gain;
    }
  }
  if (!best) {
    // nothing grew: he still showed up, and that is the part that counts
    return {
      tag: null,
      lead: `${plural(data.totals.posts, "post")} kept you in the ring.`,
      rest: data.complete
        ? ` The gloom will be there in ${yearAhead(data)} too.`
        : " The gloom will still be there in January.",
    };
  }
  const more = best.current - best.previous;
  const tag = "Biggest swing";
  const than = versus.throughSameDay
    ? "than this time last year."
    : "than last year.";
  switch (best.key) {
    case "posts":
      return { tag, lead: plural(more, "more post"), rest: ` ${than}` };
    case "hours":
      return {
        tag,
        lead: plural(more, "more hour"),
        rest: ` in the gloom ${than}`,
      };
    case "qs":
      return best.previous === 0
        ? {
            tag,
            lead: "You picked up the Q:",
            rest: ` ${plural(best.current, "time")} this year.`,
          }
        : { tag, lead: plural(more, "more Q"), rest: ` ${than}` };
    case "paxMet":
      return {
        tag,
        lead: plural(more, "more man", "more men"),
        rest: ` in your corner ${than}`,
      };
    case "aos":
      return {
        tag,
        lead: plural(more, "more AO"),
        rest: ` on your map ${than}`,
      };
    default:
      return {
        tag,
        lead: plural(more, "more week"),
        rest: ` with a post ${than}`,
      };
  }
}

function buildFight(data: BreakdownView, versus: ViewVersus): FightStory {
  const { year } = data;
  const prev = versus.previousYear;
  // a year still going is only ahead or behind: nothing is settled yet
  const live = !data.complete;
  const ahead = yearAhead(data);
  const through = versus.throughSameDay ? formatDate(data.asOf, "long") : null;
  const lastThrough = versus.throughSameDay
    ? formatDate(sameDayLastYear(data.asOf), "long")
    : null;
  const previousThrough = lastThrough === through ? null : lastThrough;
  let wins = 0;
  let losses = 0;
  const rows = versus.rows.map((row, i): TapeRow => {
    const max = Math.max(row.current, row.previous, 1);
    // a bar that isn't nothing has to be seen
    const width = (n: number) => (n <= 0 ? 0 : Math.max(n / max, 0.04));
    const winner: Side =
      row.current > row.previous
        ? "cur"
        : row.current < row.previous
          ? "prev"
          : "even";
    if (winner === "cur") wins++;
    if (winner === "prev") losses++;
    const delta = describeDelta(row.current, row.previous);
    return {
      key: row.key,
      label: row.label,
      current: row.current,
      previous: row.previous,
      curW: width(row.current),
      prevW: width(row.previous),
      winner,
      chip: delta.text,
      tone: delta.tone,
      delay: ROW_START + i * ROW_STEP,
      said: versus.throughSameDay
        ? `${row.label}: ${count(row.previous)} by ${previousThrough ?? "this day"} in ${prev}, ${count(row.current)} so far in ${year}.`
        : `${row.label}: ${count(row.previous)} in ${prev}, ${count(row.current)} in ${year}.`,
    };
  });

  let verdict: Verdict;
  if (wins > losses) {
    const knockout = wins === rows.length;
    verdict = {
      kind: "win",
      head: live
        ? knockout
          ? `${year} leads every round,`
          : `${year} is ahead,`
        : knockout
          ? `${year} by knockout,`
          : `${year} takes it,`,
      tail: `${wins} to ${losses}.`,
      belt: live ? "Ahead" : "Winner",
    };
  } else if (losses > wins) {
    verdict = live
      ? {
          kind: "loss",
          head: `${prev} you leads on points.`,
          tail: "The bell hasn't rung.",
          belt: "Ahead",
        }
      : {
          kind: "loss",
          head: `${prev} you still holds the belt.`,
          tail: `Rematch in ${ahead}.`,
          belt: "Champ",
        };
  } else {
    verdict = {
      kind: "draw",
      head: "Dead even.",
      tail: live ? "Still anyone's fight." : `Rematch in ${ahead}.`,
      belt: null,
    };
  }

  return {
    variant: "fight",
    year,
    previousYear: prev,
    rows,
    verdict,
    // once the last row has been called
    verdictDelay: ROW_START + Math.max(rows.length - 1, 0) * ROW_STEP + 1200,
    swing: describeSwing(data, versus),
    through,
    previousThrough,
  };
}

// -------------------------------------------------------------------
// Nobody in the other corner
// -------------------------------------------------------------------

/**
 * One year on the whole line, from `start` to the last day counted, with a
 * letter under the first of each month once there is room for them.
 */
function yearLine(
  data: BreakdownView,
  start: string,
): Pick<Timeline, "segments" | "ticks" | "marks"> {
  const days = Math.max(daysBetween(start, data.asOf), 0);
  const span = Math.max(days, 1);
  const at = (date: string) => clampPercent(daysBetween(start, date) / span);
  const marks: Timeline["marks"] = [];
  if (days >= 60) {
    const firstMonth = Number(start.slice(5, 7));
    const lastMonth = Number(data.asOf.slice(5, 7));
    for (let m = firstMonth + 1; m <= lastMonth; m++) {
      const x = at(`${data.year}-${String(m).padStart(2, "0")}-01`);
      // clear of the dots at either end
      if (x < 5 || x > 96) continue;
      marks.push({ x, label: "JFMAMJJASOND".charAt(m - 1) });
    }
  }
  return {
    segments: [{ from: 0, width: 100, kind: "now" }],
    ticks: data.posts.map((post) => tick(at(post.date), post.color, post.wasQ)),
    marks,
  };
}

/** His first year: nobody in the other corner yet. */
function buildRookie(data: BreakdownView): SoloStory {
  const { totals, year } = data;
  const first = data.firstPostEver ?? data.posts[0]?.date ?? data.asOf;
  const days = Math.max(daysBetween(first, data.asOf), 0);
  const live = !data.complete;
  const posts = plural(totals.posts, "post");

  let closing: string;
  if (totals.posts === 1) {
    closing =
      "One post on the books. Every streak there is started exactly like that.";
  } else if (totals.posts <= 5) {
    closing = `${posts} in. The first one is the hardest, and it's behind you.`;
  } else if (totals.posts < 30) {
    closing = `${posts} in your first year. That's a habit taking hold.`;
  } else if (totals.posts < 100) {
    closing = `${posts} as a rookie. ${yearAhead(data)} you has a real fight coming.`;
  } else {
    closing = `${posts} as a rookie. ${yearAhead(data)} you has his work cut out.`;
  }

  const startDate = formatDate(first, "weekday");
  return {
    variant: "rookie",
    year,
    previousYear: year - 1,
    nextYear: yearAhead(data),
    titleLead: "Rookie",
    titleFire: "season",
    emptyCaption: `No ${year - 1} you to fight`,
    hero:
      days === 0
        ? { value: 1, label: "day in. It starts here" }
        : {
            value: days,
            label: `${days === 1 ? "day" : "days"} ${
              live ? "since day one" : "from day one to year's end"
            }`,
          },
    timeline: {
      ...yearLine(data, first),
      startLabel: "Day one",
      startDate,
      endLabel: live ? "Today" : "Year's end",
      endDate: formatDate(data.asOf, "short"),
      said:
        `A line from your first post on ${startDate} to ` +
        `${formatDate(data.asOf, "long")}, with a mark for each of your ${posts}.`,
    },
    stats: [
      { value: totals.posts, label: totals.posts === 1 ? "post" : "posts" },
      { value: totals.qs, label: totals.qs === 1 ? "Q" : "Qs" },
      {
        value: totals.paxMet,
        label: totals.paxMet === 1 ? "man met" : "men met",
      },
      { value: totals.aos, label: totals.aos === 1 ? "AO" : "AOs" },
      // a rookie without a Q yet doesn't need a zero pointed out
    ].filter((stat) => stat.value > 0),
    closing,
  };
}

/**
 * Not his first year, but no last year to hold this one against: the line
 * runs from his first post ever, and the numbers are the lifetime ones.
 */
function buildLifetime(data: BreakdownView): SoloStory {
  const { totals, year } = data;
  const yearStart = `${year}-01-01`;
  const first = data.firstPostEver;
  const live = !data.complete;
  const allTime = Math.max(data.allTimePosts, totals.posts);
  const posts = plural(totals.posts, "post");
  const endLong = formatDate(data.asOf, "long");

  let line: Pick<Timeline, "segments" | "ticks" | "marks">;
  let startLabel = "Day one";
  let startDate: string;
  let said: string;
  let closing: string;
  if (first && first < yearStart) {
    const firstYear = Number(first.slice(0, 4));
    // Not to scale: the years before get the left half, and this year the
    // right half, where his posts stand
    const pastSpan = Math.max(daysBetween(first, yearStart), 1);
    const nowSpan = Math.max(daysBetween(yearStart, data.asOf), 1);
    const past = (date: string) =>
      clampPercent(daysBetween(first, date) / pastSpan) / 2;
    const now = (date: string) =>
      50 + clampPercent(daysBetween(yearStart, date) / nowSpan) / 2;

    const marks: Timeline["marks"] = [];
    // every new year when there are few; every other one when there are many
    const step = year - firstYear > 6 ? 2 : 1;
    for (let y = year; y > firstYear; y -= step) {
      const x = past(`${y}-01-01`);
      // clear of the dot at the start
      if (x < 6) continue;
      marks.push({ x, label: `'${String(y).slice(2)}` });
    }
    line = {
      segments: [
        { from: 0, width: 50, kind: "past" },
        { from: 50, width: 50, kind: "now" },
      ],
      ticks: data.posts.map((post) =>
        tick(now(post.date), post.color, post.wasQ),
      ),
      marks,
    };
    startDate = `${formatDate(first, "long")}, ${firstYear}`;
    const where = data.firstPostAoName ? ` at ${data.firstPostAoName}` : "";
    said =
      `A line from your first post${where} on ${startDate} to ${endLong}, ` +
      `with a mark for each of your ${posts} in ${year}.`;
    closing =
      `It started${where} in ${firstYear}. ${plural(allTime, "post")} ` +
      "later, you're still answering the bell.";
  } else {
    // no day one on record before this year: the line is this year's
    const start = first ?? yearStart;
    line = yearLine(data, start);
    if (first) {
      startDate = formatDate(first, "long");
    } else {
      startLabel = "This year";
      startDate = "January 1";
    }
    said =
      `A line from ${startDate} to ${endLong}, ` +
      `with a mark for each of your ${posts} in ${year}.`;
    closing = `${plural(allTime, "post")} on the books, and you're still answering the bell.`;
  }

  const round = data.yearsIn >= 2;
  return {
    variant: "lifetime",
    year,
    previousYear: year - 1,
    nextYear: yearAhead(data),
    // each year of his is a round of the same fight
    titleLead: round ? "Round" : "Still in the",
    titleFire: round ? count(data.yearsIn) : "gloom",
    emptyCaption: `No ${year - 1} tape to read`,
    hero: {
      value: allTime,
      label: `${allTime === 1 ? "post" : "posts"} since day one`,
    },
    timeline: {
      ...line,
      startLabel,
      startDate,
      endLabel: live ? "Today" : "Year's end",
      endDate: formatDate(data.asOf, "short"),
      said,
    },
    stats: [
      {
        value: data.yearsIn,
        label: data.yearsIn === 1 ? "year in" : "years in",
      },
      {
        value: totals.posts,
        label: `${totals.posts === 1 ? "post" : "posts"} in ${year}`,
      },
      {
        value: totals.paxMet,
        label: `${totals.paxMet === 1 ? "man" : "men"} in ${year}`,
      },
    ].filter((stat) => stat.value > 0),
    closing,
  };
}

/**
 * You vs you, from his year: a tale of the tape when there is a last year
 * to hold it against, and otherwise the line from his first day to today.
 */
export function buildVersusStory(data: BreakdownView): VersusStory {
  if (data.versus) return buildFight(data, data.versus);
  return data.isFirstYear ? buildRookie(data) : buildLifetime(data);
}
