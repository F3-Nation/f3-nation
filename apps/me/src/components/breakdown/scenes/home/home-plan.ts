import type { BreakdownView } from "@/lib/breakdown/view";
import { formatDate, plural } from "../../motion";

export interface RaceRow {
  key: string;
  name: string;
  color: string;
  /** Posts there through the end of each week. */
  cumulative: number[];
  total: number;
}

interface HomeStat {
  value: string;
  label: string;
}

/** Everything the scene shows that doesn't move: worked out once. */
export interface HomePlan {
  /** The AOs in the race, the one that wins first. */
  rows: RaceRow[];
  /** One AO: a bar charging up, not a race. */
  solo: boolean;
  /** Two or three AOs: room for bigger rows. */
  few: boolean;
  /** Posts as cells in the one bar, when there are few enough to count. */
  cells: number;
  /** The winner gets a crown: not for one AO, or a dead heat. */
  crowned: boolean;
  kind: "home" | "solo" | "tie";
  /** The headline steps down a size or two for a long AO name. */
  titleSize: "" | "long" | "xl";
  caption: string;
  chartLabel: string;
  lede: string;
  stats: HomeStat[];
  region: string;
  first: string;
  /** The winner's total: the length of a full bar. */
  top: number;
  /** A man with a handful of posts doesn't need five seconds of calendar. */
  quick: boolean;
}

/** A second-place this close to the leader made it a race. */
const CLOSE = 0.85;
/** A share of his posts this big is loyalty. */
const LOYAL = 80;

const count = (n: number): string => n.toLocaleString("en-US");

export function planHome(data: BreakdownView): HomePlan {
  const home = data.home;
  const weeks = data.aoRace.weekStarts.length;
  const postsAt = new Map(data.aos.map((ao) => [ao.key, ao.posts]));

  let rows: RaceRow[] = data.aoRace.series.map((series) => ({
    key: series.key,
    name: series.name,
    color: series.color,
    cumulative: series.cumulative,
    // The AO's own count, so a bar never ends on a different number from
    // the one printed under it
    total: postsAt.get(series.key) ?? series.cumulative[weeks - 1] ?? 0,
  }));
  if (!rows.length) {
    // never expected, but a scene with nothing in it helps nobody
    rows = [
      {
        key: home.key,
        name: home.name,
        color: home.color,
        cumulative: [],
        total: home.posts,
      },
    ];
  }

  const top = Math.max(1, rows[0]?.total ?? 1);
  const solo = rows.length === 1;
  const posts = data.totals.posts;
  const second = data.aos[1];
  const tie = !!second && second.posts === home.posts;
  const kind = solo ? "solo" : tie ? "tie" : "home";

  const headline = `${home.name} is home.`.length;
  const titleSize =
    kind === "tie"
      ? "long"
      : kind === "solo" || headline <= 17
        ? ""
        : headline <= 24
          ? "long"
          : "xl";

  let caption: string;
  let chartLabel: string;
  let lede: string;
  if (solo) {
    caption = `Your ${data.year}, post by post.`;
    chartLabel = `Your posts at ${home.name} through ${data.year}`;
    lede =
      posts === 1
        ? `One post, and it was at ${home.name}. The flag's planted, and the PAX there know your name.`
        : posts <= 3
          ? `All ${posts} of your posts, at ${home.name}. The flag's planted, and the PAX there know your name.`
          : `All ${count(posts)} of your posts, at ${home.name}. You know where you belong.`;
  } else {
    caption =
      data.totals.aos > rows.length
        ? `Your top ${rows.length} of ${data.totals.aos} AOs, post by post.`
        : "Your AOs, post by post.";
    chartLabel = `Your top AOs by posts through ${data.year}`;
    if (tie) {
      // a year still going hasn't finished anything
      lede = data.complete
        ? `${home.name} and ${second.name} finished dead even at ${plural(home.posts, "post")}. ${home.name} gets the flag, for now.`
        : `${home.name} and ${second.name} are dead even at ${plural(home.posts, "post")}. ${home.name} gets the flag, for now.`;
    } else if (home.share >= LOYAL) {
      lede = "You know where you belong.";
    } else if (second && second.posts >= home.posts * CLOSE) {
      const by = plural(home.posts - second.posts, "post");
      lede = data.complete
        ? `${second.name} made it a race. ${home.name} held on by ${by}.`
        : `${second.name} is making it a race. ${home.name} is ahead by ${by}.`;
    } else if (posts <= 3) {
      lede = `${home.posts} of your ${posts} posts. That's how a home starts.`;
    } else {
      lede = `${plural(data.totals.aos, "AO")} this year, and one you kept coming back to.`;
    }
  }

  // The bar already says how many for a man with a post or three
  const stats: HomeStat[] = [];
  const brief = solo && posts <= 3 && !home.qs;
  if (!brief) {
    stats.push({
      value: count(home.posts),
      label: home.posts === 1 ? "post there" : "posts there",
    });
    if (!solo) {
      stats.push({ value: `${home.share}%`, label: "of your posts" });
    }
    if (home.qs) {
      stats.push({
        value: count(home.qs),
        label: home.qs === 1 ? "Q there" : "Qs there",
      });
    }
  }

  const date = home.firstDate ? formatDate(home.firstDate) : "";
  const first = !date
    ? ""
    : home.posts === 1
      ? `Posted ${date}`
      : data.isFirstYear
        ? `First post there ${date}`
        : `First ${data.year} post there ${date}`;

  return {
    rows,
    solo,
    few: !solo && rows.length <= 3,
    cells: solo && top <= 12 ? top : 0,
    crowned: kind === "home",
    kind,
    titleSize,
    caption,
    chartLabel,
    lede,
    stats,
    region: home.regionLabel ?? "",
    first,
    top,
    quick: solo || posts <= 3,
  };
}
