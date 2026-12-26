import type { Trophy, TrophyTier } from "@/lib/breakdown/trophies";

/** One place in the case: a trophy, and when its medal drops in. */
interface Medal {
  trophy: Trophy;
  index: number;
  /** Milliseconds after the scene appears that the medal starts to fall. */
  delay: number;
  /** One of the easy ones, pointed out to a man with an empty case. */
  starter: boolean;
  /** Said over its caption. */
  kicker: string;
  /** The whole of it in words, for a screen reader. */
  label: string;
}

interface TierCount {
  tier: TrophyTier;
  count: number;
}

/** The case as the scene draws it. */
export interface TrophyCase {
  medals: Medal[];
  /** Gold, silver, bronze: how many of each he earned. */
  tiers: TierCount[];
  earned: number;
  total: number;
  line: string;
  countLabel: string;
  tiersLabel: string;
  /** When the last medal has settled, ms after the scene appears. */
  done: number;
  /** The medals the caption walks through, in order. */
  tour: number[];
}

/** The easiest to earn, easiest first: where an empty case starts. */
const STARTERS = ["double-down", "road-warrior", "fifty", "numbers"];

/** When the first medal drops, after the case has come up. */
export const FIRST_DROP = 720;
/** How long a medal takes to fall and settle (the CSS animation). */
export const DROP = 660;
/** How far into its fall a medal hits the socket. */
export const LAND = 360;

function lineFor(
  earned: number,
  total: number,
  year: number,
  complete: boolean,
  ahead: number,
): string {
  if (earned === 0) {
    return complete
      ? `The case is empty. ${ahead} is wide open.`
      : `The case is empty. The rest of ${year} is wide open.`;
  }
  if (earned >= total) return "Clean sweep. You need a bigger case.";
  if (earned >= total - 3) return "Running out of shelf.";
  if (earned >= 8) return `A serious haul. ${total - earned} left to chase.`;
  if (earned >= 4) return "A solid haul. Shelf space to spare.";
  if (earned === 1) return "One on the board. It wants company.";
  return "On the board. Plenty of room for more.";
}

/**
 * Set the trophies out in the case: when each medal drops, what is said
 * about it, and the order the caption walks them in.
 * @param ahead The next year still to come, for a finished year with an
 *     empty case: the year after it unless that one has gone by too
 */
export function layCase(
  trophies: Trophy[],
  year: number,
  complete = true,
  ahead = year + 1,
): TrophyCase {
  const total = trophies.length;
  const earned = trophies.filter((trophy) => trophy.earned).length;
  // A full case fills in about two seconds, however many there are
  const stagger = Math.min(190, Math.max(80, 1900 / Math.max(earned, 1)));
  const none = earned === 0;

  let nth = 0;
  const medals: Medal[] = trophies.map((trophy, index) => {
    const starter = none && STARTERS.includes(trophy.id);
    return {
      trophy,
      index,
      delay: trophy.earned ? Math.round(FIRST_DROP + nth++ * stagger) : 0,
      starter,
      kicker: trophy.earned
        ? trophy.tier
        : starter
          ? "Start here"
          : "Up for grabs",
      label: trophy.earned
        ? `${trophy.title}, ${trophy.tier}, earned: ${trophy.detail}`
        : `${trophy.title}, not earned yet: ${trophy.detail}`,
    };
  });

  const last = medals.filter((medal) => medal.trophy.earned).pop();
  const order: TrophyTier[] = ["gold", "silver", "bronze"];
  const tiers = order.map((tier) => ({
    tier,
    count: trophies.filter((trophy) => trophy.earned && trophy.tier === tier)
      .length,
  }));

  let tour: number[];
  if (none) {
    // easiest first, whatever order they sit in the case
    tour = STARTERS.map((id) =>
      trophies.findIndex((trophy) => trophy.id === id),
    ).filter((index) => index >= 0);
    if (!tour.length) {
      tour = medals
        .slice(-4)
        .map((medal) => medal.index)
        .reverse();
    }
  } else {
    tour = medals
      .filter((medal) => medal.trophy.earned)
      .map((medal) => medal.index);
  }

  return {
    medals,
    tiers,
    earned,
    total,
    line: lineFor(earned, total, year, complete, ahead),
    countLabel: `${earned} of ${total} ${total === 1 ? "trophy" : "trophies"} earned`,
    tiersLabel: tiers.map((tier) => `${tier.count} ${tier.tier}`).join(", "),
    done: last ? last.delay + DROP : 1100,
    tour,
  };
}
