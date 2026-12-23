import type { BreakdownView } from "@/lib/breakdown/view";
import { plural } from "../../motion";
import {
  ridgeProfile,
  SAMPLES_PER_MONTH,
  seeded,
  smoothed,
} from "./ridge-profile";

interface MonthMark {
  /** "Jan": the letters under the range are its first. */
  label: string;
  initial: string;
  best: boolean;
  /** A month gone by without a post. */
  flat: boolean;
  future: boolean;
}

interface DayBar {
  label: string;
  /** "Monday: 20 posts", for a screen reader. */
  spoken: string;
  posts: number;
  best: boolean;
  /** How much of its column it ends up filling, 0 to 1. */
  fill: number;
  /** Where it jumps to on the way there. */
  jumps: [number, number, number, number];
}

/** The ranges of the picture: heights 0 to 1, left to right. */
export interface RidgeRange {
  /** His months. */
  near: number[];
  /** Two ranges behind them. */
  far: number[];
  farther: number[];
  /** Low hills in front of his, for depth: never as high as his. */
  front: number[];
  /** Where on {@link near} the flag goes. */
  summitAt: number;
  /** The first month that hasn't happened, as a share of the width; or 1. */
  mistFrom: number;
}

export interface RidgeMonths {
  /** One small hill, not a range: say so, kindly. */
  sparse: boolean;
  bestMonth: string;
  bestMonthPosts: string;
  lede: string;
  /** The whole range in words, for a screen reader. */
  spoken: string;
  marks: MonthMark[];
  range: RidgeRange;
}

export interface RidgeWeek {
  /** The heading is `before`, his day in the orange, then `after`. */
  before: string;
  day: string;
  after: string;
  sub: string;
  bars: DayBar[];
}

/**
 * A month this busy fills the sky. A man whose best month is below it gets
 * hills to match: one post is a little hill, not a mountain.
 */
const FULL_HEIGHT_POSTS = 5;
/** The tallest a bar gets, leaving room above it to overshoot into. */
const BAR_CEILING = 0.86;

/** His twelve months as a range of hills, and what to say about them. */
export function readMonths(data: BreakdownView): RidgeMonths {
  const { months, totals, pax, isFirstYear, year, complete } = data;
  const top = Math.max(0, ...months.map((m) => m.posts));
  const best =
    months.find((m) => m.best) ?? months.find((m) => m.posts === top);
  const bestIndex = best?.index ?? 0;
  const scale = Math.max(top, FULL_HEIGHT_POSTS);
  const heights = months.map((m) => (m.future ? 0 : m.posts / scale));
  // the same man always gets the same rock
  const who = pax.displayName;

  const near = ridgeProfile(heights, seeded(who, 1), {
    shift: 0,
    notch: 0.1,
    crag: 0.13,
    grain: 2.4,
    ground: 0.045,
    summit: bestIndex,
  });
  // The ranges behind are scenery: kept below his own summit, so that a
  // man with one small hill still has the highest ground in the picture.
  const summit = top / scale;
  const far = ridgeProfile(
    smoothed(heights).map((h) => h * 0.84),
    seeded(who, 2),
    {
      shift: 0.55,
      notch: 0.12,
      crag: 0.16,
      grain: 1.5,
      ground: Math.min(0.11, summit * 0.4),
    },
  );
  const farther = ridgeProfile(
    smoothed(heights, 2).map((h) => h * 0.66),
    seeded(who, 5),
    {
      shift: -0.7,
      notch: 0.1,
      crag: 0.2,
      grain: 1.1,
      ground: Math.min(0.17, summit * 0.55),
    },
  );
  const front = ridgeProfile(
    smoothed(heights, 2).map((h) => h * 0.46),
    seeded(who, 6),
    { shift: 0.3, notch: 0, crag: 0.55, grain: 0.85, ground: 0.02 },
  ).map((h, i) => Math.min(h, (near[i] ?? 0) * 0.72));

  // the flag goes on the highest point over his best month
  const from = bestIndex * SAMPLES_PER_MONTH;
  let summitAt = from;
  for (let i = from; i <= from + SAMPLES_PER_MONTH; i++) {
    if ((near[i] ?? 0) > (near[summitAt] ?? 0)) summitAt = i;
  }
  const firstFuture = months.findIndex((m) => m.future);
  const mistFrom = firstFuture < 0 ? 1 : firstFuture / months.length;

  // A first year starts at his first post: the months before it aren't
  // flat ground, they're before the trailhead.
  const firstActive = months.findIndex((m) => m.posts > 0);
  // The month under way, with no post yet and days of it to go, isn't flat
  const begun = months.filter((m) => !m.future);
  const latest = begun[begun.length - 1];
  const open =
    latest?.posts === 0 &&
    Number(data.asOf.slice(8, 10)) <
      new Date(Date.UTC(year, latest.index + 1, 0)).getUTCDate()
      ? latest
      : null;
  const counted = begun.filter(
    (m) => m !== open && (!isFirstYear || m.index >= firstActive),
  );
  const climbing = counted.filter((m) => m.posts > 0).length;
  const flat = counted.length - climbing;
  const sparse = climbing <= 1 || totals.posts <= 3;
  let lede: string;
  if (sparse) {
    lede = "More ground to cover.";
  } else if (flat > 0) {
    lede = `${plural(climbing, "month")} of climbing, ${flat} on the flat.`;
  } else if (isFirstYear && firstActive > 0) {
    lede = "Not one flat month since you showed up.";
  } else {
    lede = complete
      ? "Not one flat month all year."
      : "Not one flat month so far.";
  }

  return {
    sparse,
    bestMonth: best?.name ?? "",
    bestMonthPosts: plural(best?.posts ?? 0, "post"),
    lede,
    spoken:
      `Your posts by month in ${year}, drawn as a ridgeline: ` +
      months
        .filter((m) => !m.future)
        .map((m) => `${m.name} ${m.posts}`)
        .join(", ") +
      ".",
    marks: months.map((m) => ({
      label: m.label,
      initial: m.label.charAt(0),
      best: m === best,
      flat: m.posts === 0 && !m.future && m !== open,
      future: m.future,
    })),
    range: { near, far, farther, front, summitAt, mistFrom },
  };
}

/** His week as seven bars, and which day is his. */
export function readWeek(data: BreakdownView): RidgeWeek {
  const { weekdays, totals, pax } = data;
  const top = Math.max(1, ...weekdays.map((d) => d.posts));
  const best =
    weekdays.find((d) => d.best) ??
    weekdays.find((d) => d.posts === top) ??
    weekdays[0];
  if (!best) return { before: "", day: "", after: "", sub: "", bars: [] };
  const tied = weekdays.filter((d) => d !== best && d.posts === best.posts);

  let before = "";
  let after: string;
  let sub: string;
  if (totals.posts === 1) {
    before = "A ";
    after = " man, so far";
    sub = `Your one post landed on a ${best.name}.`;
  } else if (tied.length) {
    after = ", in a dead heat";
    const others =
      tied.length > 3
        ? `${tied.length} other days`
        : tied
            .map((d) => d.label)
            .join(", ")
            .replace(/, ([^,]+)$/, " and $1");
    sub = `Tied with ${others}, ${best.share}% each.`;
  } else {
    before = "You're a ";
    after = " man";
    sub = `${best.share}% of your posts`;
  }

  const random = seeded(pax.displayName, 3);
  const jump = () => 0.14 + random() * 0.78;
  return {
    before,
    day: best.name,
    after,
    sub,
    bars: weekdays.map((d) => ({
      label: d.label,
      spoken: `${d.name}: ${plural(d.posts, "post")}`,
      posts: d.posts,
      best: d === best,
      fill: (d.posts / top) * BAR_CEILING,
      jumps: [jump(), jump(), jump(), jump()],
    })),
  };
}
