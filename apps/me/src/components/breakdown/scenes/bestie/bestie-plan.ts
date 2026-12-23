import type { BreakdownView, ViewCrewMate } from "@/lib/breakdown/view";
import { formatDate, plural } from "../../motion";

/** One day they posted together, as a mark on the strip of the year. */
interface Tick {
  /** The day of the year, 0 for January 1. */
  day: number;
  /** Where along the year, 0 to 100. */
  left: number;
  /** When it lights, in milliseconds, so the year fills in from January. */
  delay: number;
  first: boolean;
}

interface MonthMark {
  /** 0 for January. */
  index: number;
  initial: string;
  /** Share of the year it takes up, 0 to 100. */
  width: number;
  /** Hasn't started yet. */
  future: boolean;
}

export interface YearStrip {
  ticks: Tick[];
  months: MonthMark[];
  /** Said in place of the strip. */
  label: string;
  /** A handful of days: each mark is drawn wider. */
  sparse: boolean;
  /** Where the days still to come start, 0 to 100; null in a finished year. */
  ahead: number | null;
}

export interface BestiePlan {
  man: ViewCrewMate;
  /** The three to guess from, or none. */
  cards: ViewCrewMate[];
  /** Each card's name, sized so the longest F3 name still fits on it. */
  cardNameSizes: string[];
  /** Which card is him; -1 with no game. */
  rightIndex: number;
  /** The line that names him after a wrong guess, sized to stay on one. */
  ownUpSize: string;
  nameClass: string;
  /** A size of its own for a name too long for the three stock ones. */
  nameSize: string | null;
  /** "38%", or "every one" when no post was without him. */
  share: string;
  /** Their first one together this year, in words; "" when undated. */
  firstDate: string;
  /** What follows the date, or "" for nothing. */
  storyTail: string;
  runners: ViewCrewMate[];
  runnerNameSizes: string[];
  strip: YearStrip;
}

/**
 * The size to set a name at so that it fits a width, both in the same unit.
 * The display face's capitals run a little over half an em each.
 */
export function fitName(
  name: string,
  most: number,
  room: number,
  least: number,
): number {
  const fits = room / (Math.max(name.length, 1) * 0.57);
  return Math.round(Math.max(Math.min(most, fits), least) * 1000) / 1000;
}

/** The year as a strip, with a mark on each day they posted together. */
export function yearStrip(man: ViewCrewMate, data: BreakdownView): YearStrip {
  const total = data.daysInYear || 365;
  // two beatdowns on one day are still one mark
  const days = [...new Set(man.days)].sort((a, b) => a - b);
  const first = days[0] ?? -1;
  const going = !data.complete && data.daysElapsed < total;
  return {
    // the year fills in over about a second and a half, January first
    ticks: days.map((day) => ({
      day,
      left: ((day + 0.5) / total) * 100,
      delay: 1750 + Math.round((day / total) * 1500),
      first: day === first,
    })),
    months: data.months.map((month) => {
      const length =
        new Date(Date.UTC(data.year, month.index + 1, 0)).getUTCDate() || 30;
      return {
        index: month.index,
        initial: month.label.charAt(0),
        width: (length / total) * 100,
        future: month.future,
      };
    }),
    label: `${data.year}${going ? " so far" : ""}, with a mark on each of the ${plural(days.length, "day")} you posted together`,
    sparse: days.length <= 12,
    ahead: going ? (data.daysElapsed / total) * 100 : null,
  };
}

/**
 * His share of the year's posts, in words. "Every one" goes by the counts:
 * 199 of 200 rounds to 100, and is not every one.
 */
function shareOf(man: ViewCrewMate, posts: number): string {
  if (man.together >= posts) return "every one";
  if (man.share < 1) return "under 1%";
  return `${Math.min(man.share, 99)}%`;
}

/**
 * Everything the scene says about the man he posted with most, or null for
 * a man who posted with nobody.
 */
export function bestiePlan(data: BreakdownView): BestiePlan | null {
  const { crew } = data;
  const man = crew.bestie ?? crew.top[0] ?? null;
  if (!man) return null;

  const length = man.displayName.length;
  const runners = crew.top.filter((mate) => mate.key !== man.key).slice(0, 2);
  const right = crew.guess.findIndex((mate) => mate.key === man.key);
  const game = crew.guess.length === 3 && right >= 0;

  return {
    man,
    cards: game ? crew.guess : [],
    // a card is 85% name-width inside its padding
    cardNameSizes: game
      ? crew.guess.map(
          (mate) =>
            `calc(var(--card) * ${fitName(mate.displayName, 0.17, 0.85, 0.1)})`,
        )
      : [],
    rightIndex: game ? right : -1,
    // "It's " and the full stop are six more letters across the stage
    ownUpSize: `calc(var(--bb-u) * ${fitName(`It's ${man.displayName}.`, 8.2, 84, 4.8)})`,
    nameClass:
      length <= 7
        ? "bb-bestie-name--l"
        : length <= 11
          ? "bb-bestie-name--m"
          : "bb-bestie-name--s",
    // the smallest stock size holds about fourteen letters across the stage
    nameSize:
      length > 14
        ? `min(calc(var(--bb-u) * ${fitName(man.displayName, 10.5, 84, 6.2)}), calc(var(--bb-v) * 6.4))`
        : null,
    share: shareOf(man, data.totals.posts),
    firstDate: man.firstTogether ? formatDate(man.firstTogether, "long") : "",
    // Only a first year says anything about the two of them before it
    storyTail: data.isFirstYear
      ? "Rookie year, and you already found your guy."
      : "",
    runners,
    // a pill has room for about 25 stage units of name
    runnerNameSizes: runners.map(
      (mate) =>
        `calc(var(--bb-u) * ${fitName(mate.displayName, 5.2, 25, 3.3)})`,
    ),
    strip: yearStrip(man, data),
  };
}
