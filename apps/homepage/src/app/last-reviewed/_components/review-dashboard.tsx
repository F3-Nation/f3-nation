import { useEffect, useState } from "react";

import { captureException } from "@acme/observability/browser";

import type {
  ReviewProgress,
  ReviewActivity,
  ReviewCycle,
} from "../_lib/types";
import { OrganizationProgress } from "./organization-progress";
import type { ComparisonProps } from "./organization-progress";
import type { ViewState } from "../_lib/url-state";
import { completion, formatReviewDate } from "../_lib/display";
import { ApiError, fetchProgress, fetchActivity } from "../_lib/api";

const card = "min-w-0 rounded-xl border bg-white p-4 sm:p-6";
const heading = "text-lg font-bold tracking-tight";
const caption = "text-sm text-slate-600";
const number = new Intl.NumberFormat("en-US");
const timestamp = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});
const labels = {
  region: "Regions",
  ao: "AOs",
  location: "Locations",
  event: "Workouts",
  other: "Area & Above",
} as const;

function percent(n: number, total: number) {
  return total ? `${((100 * n) / total).toFixed(1)}%` : "—";
}

function Progress({
  groups,
  asOf,
  filtered,
  byType,
}: ReviewProgress & { filtered: boolean; byType: boolean }) {
  const total = groups.reduce((sum, g) => sum + g.total, 0);
  const qualifying = groups.reduce((sum, g) => sum + g.qualifying, 0);
  const complete = completion(qualifying, total);
  return (
    <>
      <time className={caption} dateTime={asOf}>
        {timestamp.format(new Date(asOf))}
      </time>
      {byType && filtered && total === 0 ? null : byType ? (
        <ul
          className="my-4 space-y-2.5"
          aria-label="Meets requirement out of total active by type"
        >
          {Object.entries(labels).map(([type, label]) => {
            const group = groups.find((g) => g.type === type);
            const n = group?.qualifying ?? 0;
            const size = group?.total ?? 0;
            if (filtered && size === 0) return null;
            const ratio = completion(n, size);
            return (
              <li key={type}>
                <div className="flex flex-wrap justify-between gap-x-2 text-xs font-semibold sm:text-sm">
                  <span>{label}</span>
                  <span>
                    {number.format(n)} of {number.format(size)} ·{" "}
                    {number.format(size - n)} due · {ratio}
                  </span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-200">
                  <div
                    className="h-full bg-black"
                    style={{ width: size ? ratio : 0 }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="my-5 flex flex-wrap items-center justify-center gap-4 sm:gap-7">
          <div
            className="grid size-28 place-items-center rounded-full bg-slate-200 p-2.5 sm:size-44 sm:p-4"
            style={{
              backgroundImage: total
                ? `conic-gradient(black ${complete}, #c8102e 0)`
                : undefined,
            }}
          >
            <div className="grid size-full content-center rounded-full bg-white text-center">
              <strong className="text-xl font-extrabold tracking-tight sm:text-3xl">
                {complete}
              </strong>
              <span className="text-xs text-slate-600 sm:text-sm">
                Complete
              </span>
            </div>
          </div>
          <dl className="min-w-44 flex-1 divide-y text-xs sm:text-sm">
            {(
              [
                ["Meets requirement", qualifying],
                ["Due for review", total - qualifying],
                ["Total active", total],
              ] as const
            ).map(([label, count], i) => (
              <div
                key={label}
                className="flex items-center justify-between gap-2 py-2"
              >
                <dt>
                  {i < 2 && (
                    <span
                      className={`mr-1.5 inline-block size-2.5 rounded-xs ${i === 0 ? "bg-black" : "bg-[#c8102e]"}`}
                    />
                  )}
                  {label}
                </dt>
                <dd className="text-base font-extrabold sm:text-lg">
                  {number.format(count)}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      {total === 0 && (
        <p className={caption}>No active records in this scope.</p>
      )}
      <p className="text-xs text-slate-600 sm:text-sm">
        The stored review date includes creation-date credits. Meeting the
        requirement does not prove manual verification.
      </p>
    </>
  );
}

const day = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
});
const weekMs = 7 * 24 * 60 * 60 * 1000;

function Weekly({ weeks, asOf }: ReviewActivity) {
  const prior = weeks.slice(0, 6);
  const average = prior.every((n) => n !== null)
    ? prior.reduce((sum, n) => sum + n, 0) / 6
    : null;
  const max = Math.max(1, ...weeks.map((n) => n ?? 0));
  const latest = weeks[6];
  return (
    <>
      <p className={caption}>Seven-day periods ending on the dates shown</p>
      <p className="mt-4 text-sm text-slate-600">
        <strong className="mr-1 text-3xl font-extrabold text-slate-900">
          {latest == null ? "Unavailable" : number.format(latest)}
        </strong>{" "}
        most recent week
      </p>
      <div className="relative mt-8 mb-10 h-28 border-b bg-[linear-gradient(to_bottom,#eef1f6_1px,transparent_1px)] bg-size-[100%_33.333%] min-[380px]:mb-8">
        {average !== null && (
          <div
            aria-hidden="true"
            className="absolute w-full border-t border-dashed border-slate-500"
            style={{ bottom: percent(average, max) }}
          />
        )}
        <ol
          aria-label="Distinct records edited by week ending"
          className="absolute inset-0 flex items-end text-xs"
        >
          {weeks.map((n, i) => {
            const end = new Date(Date.parse(asOf) - (6 - i) * weekMs);
            return (
              <li
                key={end.toISOString()}
                className="relative flex h-full min-w-0 flex-1 flex-col items-center justify-end"
              >
                <strong className="mb-1 text-[10px] sm:text-xs">
                  {n === null ? (
                    <>
                      <span className="sr-only">Unavailable</span>
                      <span aria-hidden="true">—</span>
                    </>
                  ) : (
                    number.format(n)
                  )}
                </strong>
                <div
                  aria-hidden="true"
                  className={`w-3/5 max-w-10 shrink-0 rounded-t-md ${i === 6 ? "bg-[#c8102e]" : "bg-neutral-400"}`}
                  style={{ height: percent(n ?? 0, max) }}
                />
                <time
                  className="absolute top-full mt-1 text-center text-[10px] text-slate-600 min-[380px]:whitespace-nowrap sm:text-xs"
                  dateTime={end.toISOString()}
                >
                  {day.format(end)}
                </time>
              </li>
            );
          })}
        </ol>
      </div>
      <p className="text-xs text-slate-600 sm:text-sm">
        <span className="mr-2 inline-block w-5 border-t border-dashed border-slate-500 align-middle" />
        Prior six-week average:{" "}
        <strong>
          {average === null
            ? "Unavailable"
            : `${average.toFixed(1)} records per week`}
        </strong>
      </p>
      {weeks.includes(null) && (
        <p className={caption}>— = history unavailable</p>
      )}
    </>
  );
}

function Campaign({
  activity,
  thresholdDate,
}: {
  activity?: ReviewActivity | null;
  thresholdDate?: string;
}) {
  const campaign = activity?.campaign;
  return (
    <section
      className={`${card} relative lg:col-span-2`}
      aria-labelledby="changes"
    >
      <h2 id="changes" className={`${heading} pr-28`}>
        Changes during review
      </h2>
      {activity && (
        <p className={caption}>
          <time dateTime={activity.campaignStart}>
            {timestamp.format(new Date(activity.campaignStart))}
          </time>{" "}
          –{" "}
          <time dateTime={activity.asOf}>
            {timestamp.format(new Date(activity.asOf))}
          </time>
        </p>
      )}
      {campaign ? (
        <>
          <dl className="my-5 grid grid-cols-2 gap-y-5 sm:grid-cols-4">
            {(
              [
                ["Newly qualifying records", campaign.qualifying],
                ["Reviews with edits", campaign.withEdits],
                ["Email addresses added", campaign.emailAdded],
                ["Location or schedule edits", campaign.logistics],
              ] as const
            ).map(([label, n], i) => (
              <div
                key={label}
                className="flex flex-col-reverse justify-end gap-1 px-3 odd:border-r max-sm:odd:pl-0 sm:border-r sm:px-5 sm:first:pl-0 sm:last:border-none"
              >
                <dt className="text-xs text-slate-600 sm:text-sm">{label}</dt>
                <dd className="text-2xl font-extrabold tracking-tight sm:text-3xl">
                  {number.format(n)}
                  {i === 1 && (
                    <>
                      {" "}
                      <span className="inline-block rounded-md bg-neutral-100 px-1.5 py-1 align-middle text-xs text-neutral-900">
                        {percent(campaign.withEdits, campaign.qualifying)}
                      </span>
                    </>
                  )}
                </dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-slate-600 sm:text-sm">
            A record can have more than one edit. These counts overlap.
          </p>
        </>
      ) : (
        <p className={caption}>
          {activity === undefined
            ? "Loading changes…"
            : "Campaign history unavailable."}
        </p>
      )}
      <details className="group text-sm">
        <summary className="absolute top-4 right-4 cursor-pointer list-none py-1 text-xs font-semibold text-red-700 hover:underline sm:top-6 sm:right-6 sm:text-sm">
          How we count
          <span aria-hidden="true" className="ml-1 group-open:hidden">
            +
          </span>
          <span aria-hidden="true" className="ml-1 hidden group-open:inline">
            −
          </span>
        </summary>
        <div className="mt-4 space-y-2 rounded-lg bg-slate-50 p-4 text-slate-700">
          <p>
            <strong>Newly qualifying:</strong> Count each record once if it was
            active before an update moved its review date from missing or below
            the threshold
            {thresholdDate && ` (${formatReviewDate(thresholdDate)})`} to the
            threshold or later. New records count toward progress, not as review
            updates.
          </p>
          <p>
            <strong>Reviews with edits:</strong> The share of newly qualifying
            records where the same save changed other data, such as a name or
            description.
          </p>
          <p>
            <strong>Email addresses added:</strong> The qualifying save filled a
            blank email address.
          </p>
          <p>
            <strong>Location or schedule edits:</strong> The qualifying save
            changed latitude, longitude, street address, start time, location ID
            or day of week.
          </p>
          <p>
            <strong>Weekly activity:</strong> Each edited record counts once per
            week with or without a review. Activity follows the record’s current
            area. Timestamps, metadata (including Slackbot Q lineup timestamps),
            AO counts, active status, review dates and whitespace alone don’t
            count as edits. Edits are not necessarily corrections.
          </p>
        </div>
      </details>
    </section>
  );
}

interface Summary<T> {
  data: T | null;
  stale: boolean;
}

function matchesCycle(summary: ReviewCycle, cycle: ReviewCycle) {
  return (
    summary.thresholdDate === cycle.thresholdDate &&
    summary.deactivationDate === cycle.deactivationDate
  );
}

export function ReviewDashboard({
  loadStandings,
  view,
  onPick,
  onCompare,
  cycle,
  refreshList,
}: Pick<ComparisonProps, "onPick" | "onCompare" | "loadStandings"> & {
  view: ViewState;
  cycle?: ReviewCycle;
  refreshList: () => void;
}) {
  const { orgId, includeDescendants, comparison } = view;
  const [byType, setByType] = useState(false);
  const [progressState, setProgress] = useState<Summary<ReviewProgress>>();
  const [activityState, setActivity] = useState<Summary<ReviewActivity>>();
  const totals = progressState?.data;
  const history = activityState?.data;
  const reference = cycle ?? totals ?? history;
  const progress =
    totals && reference && !matchesCycle(totals, reference) ? null : totals;
  const activity =
    history && reference && !matchesCycle(history, reference) ? null : history;
  const mismatch = !!cycle && (progress !== totals || activity !== history);
  // Retry on fresh summary data, not on the list response: two API versions
  // can coexist during rollout and a mismatched retry must not loop.
  useEffect(() => {
    if (mismatch) refreshList();
  }, [mismatch, totals, history, refreshList]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const scope = { orgId, includeDescendants };
    async function load<T>(
      request: Promise<T>,
      show: React.Dispatch<React.SetStateAction<Summary<T> | undefined>>,
    ) {
      try {
        const data = await request;
        if (!signal.aborted) show({ data, stale: false });
      } catch (err) {
        if (signal.aborted) return;
        show((previous) => ({
          data: previous?.data ?? null,
          stale: !!previous?.data,
        }));
        if (!(err instanceof ApiError && err.status === 429))
          captureException(err);
      }
    }
    function refresh() {
      void load(fetchProgress(scope, signal), setProgress);
      void load(fetchActivity(scope, signal), setActivity);
    }
    refresh();
    const timer = setInterval(refresh, 300_000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [orgId, includeDescendants]);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section
        aria-labelledby="progress"
        className={comparison ? `${card} lg:col-span-2` : card}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="progress" className={heading}>
            Review progress
          </h2>
          <div className="flex flex-wrap rounded-lg bg-slate-100 p-1 text-xs font-semibold text-slate-600">
            {["Overview", "By type", "By organization"].map((mode, i) => (
              <button
                key={mode}
                type="button"
                aria-pressed={(comparison ? 2 : byType ? 1 : 0) === i}
                onClick={() => {
                  if (i === 2 && comparison) return;
                  setByType(i === 1);
                  onCompare(i === 2 ? { december: false } : undefined);
                }}
                className="rounded-md px-2 py-1.5 aria-pressed:bg-white aria-pressed:text-slate-950 aria-pressed:shadow-sm"
              >
                {mode}
              </button>
            ))}
          </div>
        </div>
        {!comparison && progress && progressState?.stale && (
          <p role="status">
            Progress refresh failed. Showing the last available figures.
          </p>
        )}
        {comparison && orgId != null && !includeDescendants ? (
          <p>Enable “Include sub-orgs” to compare organizations.</p>
        ) : comparison && reference ? (
          <OrganizationProgress
            loadStandings={loadStandings}
            key={String(comparison.group === "ao")}
            scope={orgId}
            comparison={comparison}
            threshold={reference.thresholdDate}
            onCompare={onCompare}
            onPick={onPick}
          />
        ) : progress ? (
          <Progress byType={byType} {...progress} filtered={orgId != null} />
        ) : (
          <>
            <p className={caption}>
              {progress === null
                ? "Progress unavailable."
                : "Loading progress…"}
            </p>
          </>
        )}
      </section>
      <section
        aria-labelledby="weekly"
        className={comparison ? `${card} lg:col-span-2` : card}
      >
        <h2 id="weekly" className={heading}>
          Records edited per week
        </h2>
        {activity && activityState?.stale && (
          <p role="status">
            Activity refresh failed. Weekly and campaign figures are from the
            last successful update.
          </p>
        )}
        {activity ? (
          <Weekly {...activity} />
        ) : (
          <p className={caption}>
            {activity === null
              ? "Weekly history unavailable."
              : "Loading activity…"}
          </p>
        )}
      </section>
      <Campaign activity={activity} thresholdDate={reference?.thresholdDate} />
    </div>
  );
}
