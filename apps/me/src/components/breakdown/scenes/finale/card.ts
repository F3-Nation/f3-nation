import { buildTrophies } from "@/lib/breakdown/trophies";
import type { BreakdownView } from "@/lib/breakdown/view";
import { formatDate, ordinal } from "../../motion";

/** One number in the card's table, with what it counts. */
interface CardStat {
  value: string;
  label: string;
  /** The same thing as it is read out: "21 Qs", "a 13 week streak". */
  said: string;
}

/** Everything written on the card, worked out once from his year. */
export interface CardFacts {
  posts: string;
  postsLabel: string;
  /** Fewer digits leave room for a bigger number inside the sunrise. */
  postsDigits: number;
  /** His other headline numbers: the ones that aren't zero. Six at most. */
  stats: CardStat[];
  /** The one man he posted with most, when there is one. */
  bestie: string | null;
  /** A rookie's first post ("Nov 14"): the day the card's story starts. */
  debut: string | null;
  /** "Rookie card", or which year of his this was. */
  badge: string | null;
  rookie: boolean;
  /** The card read out as one sentence. */
  summary: string;
  shareTitle: string;
  shareText: string;
}

const count = (n: number): string => n.toLocaleString("en-US");

/** Work out what the card says from his year. */
export function cardFacts(data: BreakdownView): CardFacts {
  const { totals, streak, crew, pax, year } = data;

  const posts = count(totals.posts);
  const postsLabel = totals.posts === 1 ? "Post" : "Posts";

  const stats: CardStat[] = [];
  const add = (n: number, one: string, many: string) => {
    if (n <= 0) return;
    const label = n === 1 ? one : many;
    stats.push({ value: count(n), label, said: `${count(n)} ${label}` });
  };
  add(totals.qs, "Q", "Qs");
  add(totals.hours, "Hour", "Hours");
  add(totals.aos, "AO", "AOs");
  add(totals.paxMet, "PAX met", "PAX met");
  // one week in a row isn't a streak
  if (streak.weeks > 1) {
    stats.push({
      value: count(streak.weeks),
      label: "Week streak",
      said: `a ${count(streak.weeks)} week streak`,
    });
  }
  add(
    buildTrophies(data).filter((trophy) => trophy.earned).length,
    "Trophy",
    "Trophies",
  );

  // Named only when one man is clearly ahead: on a tie for first, naming
  // one of them would be a coin toss
  const bestie =
    crew.bestieClear && crew.bestie ? crew.bestie.displayName : null;

  const rookie = data.isFirstYear;
  const debut =
    rookie && data.firstPostEver
      ? formatDate(data.firstPostEver, "short") || null
      : null;
  const badge = rookie
    ? "Rookie card"
    : data.yearsIn > 1
      ? `${ordinal(data.yearsIn)} year`
      : null;

  const counted = `${posts} ${postsLabel.toLowerCase()}`;
  // a year still going is never told as if it were final
  const whose = `${pax.displayName}'s ${year}${data.complete ? "" : " so far"}`;
  const summary = [
    whose,
    counted,
    ...stats.map((stat) => stat.said),
    `home AO ${data.home.name}`,
    ...(bestie ? [`bestie ${bestie}`] : []),
  ].join(", ");

  return {
    posts,
    postsLabel,
    postsDigits: String(totals.posts).length,
    stats,
    bestie,
    debut,
    badge,
    rookie,
    summary,
    shareTitle: `${pax.displayName}'s ${year} Beatdown Breakdown`,
    shareText: `${whose} in the gloom: ${[
      counted,
      ...stats.slice(0, 3).map((stat) => stat.said),
    ].join(", ")}.`,
  };
}

/**
 * His name as big as the card's width allows, on one line if it can be.
 * @param room The width there is for it, in pixels
 * @param wide How wide the name measured at `max`
 * @param max The biggest type it may be set in, in pixels
 * @param min Below this a name of several words wraps instead of shrinking
 * @param words The name has more than one word
 */
export function nameSize(
  room: number,
  wide: number,
  max: number,
  min: number,
  words: boolean,
): { size: number; wrap: boolean } {
  const size = Math.min(max, (max * room) / wide);
  // A long name of several words reads better on two lines
  if (size < min && words) return { size: min, wrap: true };
  return { size: Math.floor(size * 10) / 10, wrap: false };
}
