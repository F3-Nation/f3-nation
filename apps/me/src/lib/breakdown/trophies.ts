import type { BreakdownView } from "./view";

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

export type TrophyTier = "gold" | "silver" | "bronze";

export type TrophyIconName =
  | "shield"
  | "barbell"
  | "flame"
  | "calendar"
  | "map"
  | "compass"
  | "pulse"
  | "repeat"
  | "ribbon"
  | "megaphone"
  | "people"
  | "globe";

export interface Trophy {
  id: string;
  icon: TrophyIconName;
  title: string;
  /** What it's for, with his number in it when earned. */
  detail: string;
  earned: boolean;
  tier: TrophyTier;
}

const TIER_ORDER: Record<TrophyTier, number> = {
  gold: 0,
  silver: 1,
  bronze: 2,
};

/**
 * Every trophy there is, the ones he earned first and the best of those on
 * top. Each rule reads only what the year's view holds, so a trophy is never
 * lit on a guess.
 */
export function buildTrophies(data: BreakdownView): Trophy[] {
  const { totals, streak, year, q } = data;
  const begun = data.months.filter((month) => !month.future);
  // The month under way counts once he has posted in it, never against him
  const monthsSoFar =
    !data.complete && begun.at(-1)?.posts === 0 ? begun.slice(0, -1) : begun;
  // Half a year at least, so January alone doesn't win it
  const everyMonth =
    monthsSoFar.length >= 6 && monthsSoFar.every((month) => month.posts > 0);
  // The biggest headcount on any backblast he was on
  const biggest = data.posts.reduce(
    (most, post) => Math.max(most, post.paxCount ?? 0),
    0,
  );
  const led = q.count >= 1;
  const vq = led && q.vqThisYear;

  const trophies: Trophy[] = [
    {
      id: "centurion",
      icon: "shield",
      title: "Centurion",
      earned: totals.posts >= 100,
      tier: "gold",
      detail:
        totals.posts >= 100
          ? `${totals.posts} posts in ${year}`
          : "Post 100 times in a year",
    },
    {
      id: "fifty",
      icon: "barbell",
      title: "Fifty Strong",
      earned: totals.posts >= 50,
      tier: "silver",
      detail:
        totals.posts >= 50
          ? `${totals.posts} posts in ${year}`
          : "Post 50 times in a year",
    },
    {
      id: "iron-streak",
      icon: "flame",
      title: "Iron Streak",
      earned: streak.weeks >= 12,
      tier: streak.weeks >= 26 ? "gold" : "silver",
      detail:
        streak.weeks >= 12
          ? `${streak.weeks} weeks in a row without a miss`
          : "Post 12 weeks in a row",
    },
    {
      id: "every-month",
      icon: "calendar",
      title: "Every Month",
      earned: everyMonth,
      tier: "gold",
      detail: everyMonth
        ? `Posted in all ${monthsSoFar.length} months`
        : "Post in every month of the year",
    },
    {
      id: "road-warrior",
      icon: "map",
      title: "Road Warrior",
      earned: totals.aos >= 5,
      tier: totals.aos >= 10 ? "silver" : "bronze",
      detail:
        totals.aos >= 5
          ? `Posted at ${totals.aos} AOs`
          : "Post at 5 different AOs",
    },
    {
      id: "four-corners",
      icon: "compass",
      title: "Four Corners",
      earned: totals.regions >= 4,
      tier: "gold",
      detail:
        totals.regions >= 4
          ? `Posted in ${totals.regions} regions`
          : "Post in 4 different regions",
    },
    {
      id: "full-week",
      icon: "pulse",
      title: "Full Send",
      earned: streak.bestWeekPosts >= 5,
      tier: "silver",
      detail:
        streak.bestWeekPosts >= 5
          ? `${streak.bestWeekPosts} posts in a single week`
          : "Post 5 times in one week",
    },
    {
      id: "double-down",
      icon: "repeat",
      title: "Double Down",
      earned: totals.doubleDays > 0,
      tier: "bronze",
      detail:
        totals.doubleDays > 0
          ? `Two beatdowns in a day, ${plural(totals.doubleDays, "time")}`
          : "Post twice in one day",
    },
    // For leading at all this year, so a man who took his first Q years ago
    // can still fill the case. The man whose first Q ever was this year
    // gets it in gold, as his VQ.
    {
      id: "vq",
      icon: "ribbon",
      title: vq ? "VQ" : "Took the Q",
      earned: led,
      tier: vq ? "gold" : "silver",
      detail: vq
        ? "Led your first beatdown"
        : led
          ? `Led ${plural(q.count, "beatdown")}`
          : "Lead a beatdown",
    },
    {
      id: "q-dozen",
      icon: "megaphone",
      title: "Dozen Qs",
      earned: q.count >= 12,
      tier: "gold",
      detail:
        q.count >= 12
          ? `Led ${q.count} beatdowns`
          : "Lead 12 beatdowns in a year",
    },
    {
      id: "numbers",
      icon: "people",
      title: "Strength in Numbers",
      earned: biggest >= 40,
      tier: "bronze",
      detail:
        biggest >= 40
          ? `Stood in a circle of ${biggest}`
          : "Post at a beatdown of 40 or more",
    },
    {
      id: "everybody",
      icon: "globe",
      title: "Knows Everybody",
      earned: totals.paxMet >= 100,
      tier: "silver",
      detail:
        totals.paxMet >= 100
          ? `Posted with ${totals.paxMet} different men`
          : "Post with 100 different men",
    },
  ];

  return trophies
    .map((trophy, index) => ({ trophy, index }))
    .sort(
      (a, b) =>
        Number(b.trophy.earned) - Number(a.trophy.earned) ||
        TIER_ORDER[a.trophy.tier] - TIER_ORDER[b.trophy.tier] ||
        a.index - b.index,
    )
    .map((entry) => entry.trophy);
}
