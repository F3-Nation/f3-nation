import type { ReactNode } from "react";
import { Avatar, AvatarFallback, AvatarImage } from "@acme/ui/avatar";
import type { Breakdown, SceneId } from "@/lib/breakdown/story";
import {
  bestMonth,
  favoriteWeekday,
  longDate,
  MONTH_INITIALS,
  paxName,
  percent,
  plural,
  versusLastYear,
  WEEKDAY_INITIALS,
} from "@/lib/breakdown/story";

const number = (value: number) => value.toLocaleString("en-US");

function Eyebrow({ children }: { children: ReactNode }) {
  return (
    <p className="text-xs font-semibold tracking-[0.3em] text-amber-400 uppercase">
      {children}
    </p>
  );
}

function Title({ children }: { children: ReactNode }) {
  return (
    <h2 className="mt-3 text-3xl leading-tight font-black tracking-tight uppercase">
      {children}
    </h2>
  );
}

function Big({ children }: { children: ReactNode }) {
  return (
    <p className="mt-6 text-8xl leading-none font-black tracking-tighter tabular-nums">
      {children}
    </p>
  );
}

function Lede({ children }: { children: ReactNode }) {
  return <p className="mt-6 text-lg text-[#f8f4ea]/75">{children}</p>;
}

function Stat({ value, label }: { value: ReactNode; label: string }) {
  return (
    <div>
      <dd className="text-3xl font-black tabular-nums">{value}</dd>
      <dt className="mt-1 text-xs tracking-widest text-[#f8f4ea]/60 uppercase">
        {label}
      </dt>
    </div>
  );
}

/** A row of columns, the tallest lit. Read out as a list, not as a picture. */
function Columns({
  values,
  labels,
  names,
}: {
  values: readonly number[];
  labels: readonly string[];
  names: (i: number) => string;
}) {
  const most = Math.max(1, ...values);
  const top = values.indexOf(Math.max(...values));
  return (
    <ol className="mt-10 flex h-44 items-end gap-1.5">
      {values.map((value, i) => (
        <li
          // Twelve months or seven weekdays: the position is the identity
          key={i}
          className="flex h-full flex-1 flex-col items-center justify-end gap-2"
        >
          <span className="sr-only">{`${names(i)}: ${value}`}</span>
          <span
            aria-hidden="true"
            className={`w-full rounded-t-sm ${
              i === top && value > 0 ? "bg-amber-400" : "bg-[#f8f4ea]/25"
            }`}
            style={{ height: `${Math.max(2, (value / most) * 100)}%` }}
          />
          <span aria-hidden="true" className="text-xs text-[#f8f4ea]/60">
            {labels[i]}
          </span>
        </li>
      ))}
    </ol>
  );
}

function Count({ breakdown }: { breakdown: Breakdown }) {
  const { totals, year, complete } = breakdown;
  const versus = versusLastYear(breakdown);
  return (
    <>
      <Eyebrow>{complete ? `Your ${year}` : `Your ${year}, so far`}</Eyebrow>
      <Title>You posted</Title>
      <Big>{number(totals.posts)}</Big>
      <p className="mt-2 text-2xl font-black uppercase">
        {totals.posts === 1 ? "time" : "times"}
      </p>
      <Lede>
        {`That's ${plural(totals.daysPosted, "morning")} you got out of bed and showed up.`}
        {versus ? ` ${versus}` : ""}
      </Lede>
    </>
  );
}

function Months({ breakdown }: { breakdown: Breakdown }) {
  const best = bestMonth(breakdown);
  return (
    <>
      <Eyebrow>Month by month</Eyebrow>
      <Title>{`${best.name} was your month`}</Title>
      <Lede>{`${plural(best.posts, "post")} in ${best.name}.`}</Lede>
      <Columns
        values={breakdown.months}
        labels={MONTH_INITIALS}
        names={(i) =>
          new Date(Date.UTC(2000, i, 1)).toLocaleDateString("en-US", {
            month: "long",
            timeZone: "UTC",
          })
        }
      />
    </>
  );
}

function Weekdays({ breakdown }: { breakdown: Breakdown }) {
  const favorite = favoriteWeekday(breakdown);
  return (
    <>
      <Eyebrow>Your week</Eyebrow>
      <Title>{`${favorite.name}s are yours`}</Title>
      <Lede>{`${plural(favorite.posts, `${favorite.name}`)} this year.`}</Lede>
      <Columns
        values={breakdown.weekdays}
        labels={WEEKDAY_INITIALS}
        names={(i) =>
          // January 2, 2000 was a Sunday
          new Date(Date.UTC(2000, 0, 2 + i)).toLocaleDateString("en-US", {
            weekday: "long",
            timeZone: "UTC",
          })
        }
      />
    </>
  );
}

function Streak({ breakdown }: { breakdown: Breakdown }) {
  const { streak } = breakdown;
  return (
    <>
      <Eyebrow>Consistency</Eyebrow>
      <Title>Your longest run</Title>
      <Big>{number(streak.longestWeeks)}</Big>
      <p className="mt-2 text-2xl font-black uppercase">weeks in a row</p>
      <Lede>
        {`At least one post every week, ${streak.longestWeeks} weeks running. Your biggest week had ${plural(streak.bestWeekPosts, "post")}.`}
      </Lede>
    </>
  );
}

function Places({ breakdown }: { breakdown: Breakdown }) {
  const { totals, places } = breakdown;
  const top = places.slice(0, 5);
  const most = Math.max(1, ...top.map((place) => place.posts));
  return (
    <>
      <Eyebrow>Where you went</Eyebrow>
      <Title>
        {totals.regions > 1
          ? `${plural(totals.aos, "AO")} in ${plural(totals.regions, "region")}`
          : plural(totals.aos, "AO")}
      </Title>
      <ol className="mt-8 space-y-4">
        {top.map((place) => (
          <li key={place.orgId}>
            <div className="flex items-baseline justify-between gap-3">
              <span className="truncate font-bold">
                {place.name || "An AO"}
              </span>
              <span className="text-[#f8f4ea]/75 tabular-nums">
                {number(place.posts)}
              </span>
            </div>
            <div
              aria-hidden="true"
              className="mt-1.5 h-1.5 rounded-full bg-[#f8f4ea]/15"
            >
              <div
                className="h-full rounded-full bg-amber-400"
                style={{ width: `${(place.posts / most) * 100}%` }}
              />
            </div>
          </li>
        ))}
      </ol>
      {places.length > top.length ? (
        <p className="mt-5 text-sm text-[#f8f4ea]/60">
          {`and ${number(totals.aos - top.length)} more`}
        </p>
      ) : null}
    </>
  );
}

function Home({ breakdown }: { breakdown: Breakdown }) {
  const { home, totals } = breakdown;
  if (!home) return null;
  return (
    <>
      <Eyebrow>Home base</Eyebrow>
      <Title>Where you post most</Title>
      <p className="mt-8 text-5xl leading-none font-black break-words text-amber-400 uppercase">
        {home.name || "Your AO"}
      </p>
      {home.regionName ? (
        <p className="mt-3 text-sm tracking-widest text-[#f8f4ea]/60 uppercase">
          {home.regionName}
        </p>
      ) : null}
      <Lede>
        {`${plural(home.posts, "post")} there: ${percent(home.posts, totals.posts)}% of your year.`}
        {home.led > 0 ? ` You led ${plural(home.led, "time")}.` : ""}
      </Lede>
    </>
  );
}

function Crew({ breakdown }: { breakdown: Breakdown }) {
  const { crew, totals } = breakdown;
  return (
    <>
      <Eyebrow>Your crew</Eyebrow>
      <Title>{`You posted with ${plural(totals.paxMet, "man", "men")}`}</Title>
      <Lede>The ones you saw most:</Lede>
      <ol className="mt-5 space-y-3">
        {crew.slice(0, 5).map((mate) => {
          const name = paxName(mate.f3Name);
          return (
            <li key={mate.userId} className="flex items-center gap-3">
              <Avatar className="h-10 w-10">
                {mate.avatarUrl ? (
                  <AvatarImage src={mate.avatarUrl} alt="" />
                ) : null}
                <AvatarFallback className="bg-[#f8f4ea]/15 text-sm font-bold text-[#f8f4ea] dark:bg-[#f8f4ea]/15">
                  {name.charAt(0).toUpperCase()}
                </AvatarFallback>
              </Avatar>
              <span className="min-w-0 flex-1 truncate font-bold">{name}</span>
              <span className="text-[#f8f4ea]/75 tabular-nums">
                {plural(mate.together, "time")}
              </span>
            </li>
          );
        })}
      </ol>
    </>
  );
}

function Led({ breakdown }: { breakdown: Breakdown }) {
  const { leading, totals } = breakdown;
  return (
    <>
      <Eyebrow>Out front</Eyebrow>
      <Title>You led</Title>
      <Big>{number(leading.count)}</Big>
      <p className="mt-2 text-2xl font-black uppercase">
        {leading.count === 1 ? "time" : "times"}
      </p>
      <Lede>
        {leading.firstThisYear && leading.firstEverDate
          ? `Your first Q was ${longDate(leading.firstEverDate)}. `
          : ""}
        {totals.coQs > 0
          ? `${plural(totals.qs, "Q")} and ${plural(totals.coQs, "co-Q")}.`
          : ""}
        {leading.biggestPaxCount
          ? ` Your biggest crowd: ${plural(leading.biggestPaxCount, "PAX", "PAX")}.`
          : ""}
      </Lede>
    </>
  );
}

function Finale({ breakdown }: { breakdown: Breakdown }) {
  const { totals, lifetime, leading, year, user } = breakdown;
  return (
    <>
      <Eyebrow>{`${year} in the books`}</Eyebrow>
      <Title>{paxName(user.f3Name)}</Title>
      <dl className="mt-8 grid grid-cols-2 gap-x-6 gap-y-7">
        <Stat value={number(totals.posts)} label="Posts" />
        <Stat value={number(leading.count)} label="Times led" />
        <Stat value={number(totals.aos)} label="AOs" />
        <Stat value={number(totals.paxMet)} label="PAX beside you" />
      </dl>
      <Lede>
        {lifetime.isFirstYear
          ? "Your first year on record. Welcome."
          : `${plural(lifetime.postsThroughYear, "post")} all-time, ${plural(lifetime.yearsIn, "year")} in.`}
        {lifetime.firstPostDate
          ? ` Your first post on record: ${longDate(lifetime.firstPostDate)}${
              lifetime.firstPostAoName ? ` at ${lifetime.firstPostAoName}` : ""
            }.`
          : ""}
      </Lede>
    </>
  );
}

const SCENES: Record<SceneId, (props: { breakdown: Breakdown }) => ReactNode> =
  {
    count: Count,
    months: Months,
    weekdays: Weekdays,
    streak: Streak,
    places: Places,
    home: Home,
    crew: Crew,
    led: Led,
    finale: Finale,
  };

export function BreakdownScene({
  scene,
  breakdown,
}: {
  scene: SceneId;
  breakdown: Breakdown;
}) {
  const Scene = SCENES[scene];
  return <Scene breakdown={breakdown} />;
}
