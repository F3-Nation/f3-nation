import type { BreakdownView, ViewBeatdown } from "@/lib/breakdown/view";
import { yearAhead } from "@/lib/breakdown/view";
import { formatDate } from "../../motion";

/** One beatdown he led, as a ticket stub in his set list. */
export interface Stub {
  /** What he called it, or the AO when it had no name. */
  headline: string;
  /**
   * Under the headline: the AO when the headline is a title, and the men he
   * led ("16 PAX", "Just you") when a headcount was recorded. Null when
   * there is nothing more to say.
   */
  detail: string | null;
  /** The headline is a title he gave it. */
  titled: boolean;
  month: string;
  day: string;
  color: string;
}

interface MonthBar {
  label: string;
  /** Percent of the tallest bar. */
  height: number;
  peak: boolean;
}

interface LedFacts {
  biggest: { men: string; what: string } | null;
  favorite: { count: string; label: string; color: string } | null;
  months: MonthBar[];
  /** The month he led most, by name, or "" when there isn't one. */
  busiest: string;
}

/** What the scene says to a man who took the Q this year. */
export interface LedTelling {
  count: number;
  timesWord: "time" | "times";
  /** Men at his Qs, added up, himself not counted. */
  paxLed: number;
  /** How many of his Qs have a headcount on record. */
  counted: number;
  /** "About 5 a Q.", or "" when there is too little to average. */
  average: string;
  /**
   * The AO colour the men in the ranks wear, in the order they came: one
   * each, or an even sample of {@link MAX_COLORS} when there are more men.
   */
  colors: string[];
  /** His first Q ever was this year: when, long and short. */
  vq: { long: string; month: string; day: string; after: string } | null;
  stubs: Stub[];
  /** Null for a single Q, which is all there in the headline. */
  facts: LedFacts | null;
}

/** What the scene says to a man who didn't. */
export interface OpenTelling {
  /** The year that has a Q waiting for him. */
  year: number;
  /** That year is this one, and it isn't over. */
  still: boolean;
  /** He has led in a year before this one. */
  ledBefore: boolean;
}

/**
 * The most colours kept for the ranks, well past the figures a stage holds:
 * a headcount is whatever was typed in, and must not size a list.
 */
export const MAX_COLORS = 2000;

/** The set list is a taste of a big year, not a nine-minute scroll. */
export const MAX_STUBS = 40;

/**
 * The men he led at one beatdown: the headcount less himself. Null when no
 * headcount was recorded, which is not the same as nobody coming.
 */
export function menLed(beatdown: ViewBeatdown): number | null {
  const headcount = beatdown.paxCount;
  return headcount === null || headcount < 1 ? null : headcount - 1;
}

/** What he called a beatdown, or null when it had no name worth showing. */
export function titleOf(beatdown: ViewBeatdown): string | null {
  return beatdown.title?.trim() ? beatdown.title.trim() : null;
}

/** "Jan 17" as its two halves. */
function shortDate(date: string): { month: string; day: string } {
  const [month = "", day = ""] = formatDate(date, "short").split(" ");
  return { month, day };
}

/** His Qs, oldest first: all of them, or an even sample of a big year. */
export function buildStubs(
  led: readonly ViewBeatdown[],
  biggest: ViewBeatdown | null,
): Stub[] {
  let picked = led;
  if (led.length > MAX_STUBS) {
    // an even sample across the year, the biggest one always in
    const keep = new Set<ViewBeatdown>();
    for (let i = 0; i < MAX_STUBS; i++) {
      const beatdown = led[Math.floor((i * led.length) / MAX_STUBS)];
      if (beatdown) keep.add(beatdown);
    }
    const big = biggest
      ? led.find(
          (beatdown) =>
            beatdown.date === biggest.date &&
            beatdown.aoKey === biggest.aoKey &&
            beatdown.paxCount === biggest.paxCount,
        )
      : undefined;
    if (big) keep.add(big);
    picked = led.filter((beatdown) => keep.has(beatdown));
  }
  return picked.map((beatdown) => {
    const title = titleOf(beatdown);
    const led = menLed(beatdown);
    const men =
      led === null
        ? null
        : led === 0
          ? "Just you"
          : `${led.toLocaleString("en-US")} PAX`;
    return {
      headline: title ?? beatdown.aoName,
      detail: title
        ? [beatdown.aoName, men].filter(Boolean).join(" \u00b7 ")
        : men,
      titled: title !== null,
      ...shortDate(beatdown.date),
      color: beatdown.color,
    };
  });
}

function buildFacts(data: BreakdownView): LedFacts {
  const q = data.q;

  const big = q.biggest;
  const crowd = big ? menLed(big) : null;
  const biggest =
    big && crowd !== null && crowd > 0
      ? {
          men: crowd.toLocaleString("en-US"),
          what: titleOf(big) ?? `${big.aoName}, ${formatDate(big.date)}`,
        }
      : null;

  const ao = q.favoriteAo;
  const favorite = ao
    ? {
        count: ao.count.toLocaleString("en-US"),
        label: `${ao.count === 1 ? "Q" : "Qs"} at ${ao.name}`,
        color: ao.color,
      }
    : null;

  const most = Math.max(1, ...q.byMonth);
  // On a tie no month is the busiest
  const alone = q.byMonth.filter((qs) => qs === most).length === 1;
  const peak = alone ? q.byMonth.indexOf(most) : -1;
  const months = q.byMonth.map((qs, index) => ({
    label: data.months[index]?.label ?? "",
    height: Math.round((qs / most) * 100),
    peak: index === peak,
  }));

  return {
    biggest,
    favorite,
    months,
    busiest: data.months[peak]?.name ?? "",
  };
}

/** Everything the scene shows a man who led, worked out from his year. */
export function ledTelling(data: BreakdownView): LedTelling {
  const q = data.q;

  // each man wears the colour of the AO he came out to
  const crowds: { men: number; color: string }[] = [];
  let counted = 0;
  let paxLed = 0;
  for (const beatdown of q.led) {
    const men = menLed(beatdown);
    if (men === null) continue;
    counted++;
    paxLed += men;
    crowds.push({ men, color: beatdown.color });
  }
  const colors: string[] = [];
  const kept = Math.min(paxLed, MAX_COLORS);
  let crowd = 0;
  let before = 0;
  for (let i = 0; i < kept; i++) {
    // the man this colour stands for, counting through the crowds in order
    const man = Math.floor((i * paxLed) / kept);
    while (man >= before + (crowds[crowd]?.men ?? Infinity)) {
      before += crowds[crowd]!.men;
      crowd++;
    }
    colors.push(crowds[crowd]?.color ?? "");
  }
  const perQ = counted > 1 ? Math.round(paxLed / counted) : 0;

  let vq: LedTelling["vq"] = null;
  if (q.vqThisYear && q.firstEver) {
    vq = {
      long: formatDate(q.firstEver, "long"),
      ...shortDate(q.firstEver),
      after:
        q.count === 1
          ? "The first one is the hard one."
          : q.count === 2
            ? "Then you did it again."
            : `Then ${q.count - 1} more.`,
    };
  }

  return {
    count: q.count,
    timesWord: q.count === 1 ? "time" : "times",
    paxLed,
    counted,
    average: perQ > 0 ? `About ${perQ} a Q.` : "",
    colors,
    vq,
    stubs: buildStubs(q.led, q.biggest),
    facts: q.count >= 2 ? buildFacts(data) : null,
  };
}

/**
 * What one figure in the ranks stands for, and how many of his Qs the count
 * covers when some had no headcount.
 */
export function scaleNote(per: number, counted: number, count: number): string {
  const partial = counted < count;
  if (per === 1) {
    if (count === 1) return "One figure for every man who came.";
    return partial
      ? `One figure for every man counted, at ${counted} of your ${count} Qs.`
      : "One figure for every man at every Q.";
  }
  const each = `Each figure is ${per} men.`;
  return partial ? `${each} Counted at ${counted} of your ${count} Qs.` : each;
}

/** The year with a Q in it for a man who hasn't taken one this year. */
export function openTelling(data: BreakdownView): OpenTelling {
  // with December under way, the open dates are next year's
  const still = !data.complete && Number(data.asOf.slice(5, 7)) < 12;
  const firstEver = data.q.firstEver;
  return {
    year: still ? data.year : yearAhead(data),
    still,
    ledBefore: firstEver !== null && firstEver < `${data.year}-01-01`,
  };
}
