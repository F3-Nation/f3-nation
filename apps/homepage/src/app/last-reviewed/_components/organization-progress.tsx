import { useState, useEffect, useRef } from "react";
import { orgTypeDisplay } from "@acme/shared/app/org-hierarchy";
import type { OrgOption } from "../_lib/types";
import { levels } from "../_lib/url-state";
import type { Comparison } from "../_lib/url-state";
import { captureException } from "@acme/observability/browser";
import { ApiError, MissingOrganizationError } from "../_lib/api";
import type { loadComparison } from "../_lib/api";
import { compareOrgs } from "../_lib/comparison";
import { completion, formatReviewDate } from "../_lib/display";

export interface ComparisonProps {
  loadStandings: (
    scope: number | null,
    aos: boolean,
    signal: AbortSignal,
    refresh: boolean,
  ) => Promise<Data>;
  scope: number | null;
  comparison: Comparison;
  threshold: string;
  onCompare: (value?: Comparison) => void;
  onPick: (org: OrgOption | null) => void;
}
type Data = Awaited<ReturnType<typeof loadComparison>>;
export function OrganizationProgress(props: ComparisonProps) {
  const { scope, comparison, loadStandings } = props;
  const needsAos = comparison.group === "ao";
  const [answer, setAnswer] = useState<{ needsAos: boolean; data: Data }>();
  const data = answer?.needsAos === needsAos ? answer.data : undefined;
  const [status, setStatus] = useState<
    "loading" | "ready" | "missing" | "failed" | "rejected"
  >("loading");
  const [request, setRequest] = useState({ needsAos, attempt: 0 });
  if (request.needsAos !== needsAos) {
    setRequest({ needsAos, attempt: 0 });
    setStatus("loading");
  }
  useEffect(() => {
    const controller = new AbortController();
    void loadStandings(
      scope,
      needsAos,
      controller.signal,
      request.attempt > 0,
    ).then(
      (result) => {
        if (controller.signal.aborted) return;

        setAnswer({ needsAos, data: result });
        setStatus("ready");
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof MissingOrganizationError) {
          setStatus("missing");
          return;
        }
        const status = error instanceof ApiError ? error.status : null;
        if (status !== 429) captureException(error);
        const rejected =
          status != null && status >= 400 && status < 500 && status !== 429;
        setStatus(rejected ? "rejected" : "failed");
      },
    );
    return () => controller.abort();
  }, [scope, needsAos, request, loadStandings]);
  function refresh() {
    setStatus("loading");
    setRequest({ needsAos, attempt: request.attempt + 1 });
  }
  if (status === "missing")
    return <p role="alert">Organization not found or not public.</p>;

  return (
    <>
      {(answer !== undefined || scope === null) && (
        <Standings
          {...props}
          data={data}
          type={answer?.data.selected?.orgType ?? "nation"}
        />
      )}
      {status === "rejected" ? (
        <p role="alert">
          The API rejected this comparison, so trying again won’t help.
          {data && " Showing the last available standings."}
        </p>
      ) : status === "loading" ? (
        <p role="status">{data ? "Refreshing…" : "Loading organizations…"}</p>
      ) : (
        <>
          {status === "failed" && (
            <p role="alert">
              {data
                ? "Refresh failed. Showing the last available standings."
                : "Could not load complete standings."}
            </p>
          )}
          <button
            className="mt-3 text-sm font-bold text-[#c8102e] underline"
            onClick={refresh}
          >
            {status === "failed" ? "Retry" : "Refresh standings"}
          </button>
        </>
      )}
    </>
  );
}

function Standings({
  data,
  type,
  scope,
  comparison,
  threshold,
  onCompare,
  onPick,
}: ComparisonProps & { data?: Data; type: OrgOption["orgType"] }) {
  const options = levels.slice(
    type === "nation" ? 0 : levels.indexOf(type) + 1,
  );
  const level =
    options.find((l) => l === comparison.group) ?? options[0] ?? "ao";
  const campaign = threshold === "2026-01-01";
  const december = campaign && comparison.december;
  const cutoff = december ? "2026-12-15" : threshold;
  const result = data && compareOrgs(data.orgs, scope, level, cutoff);
  const record = level === "ao" ? "AO" : "region";
  return (
    <div className="mt-4 space-y-4 text-sm tabular-nums">
      {result && (
        <>
          <nav
            aria-label="Organization path"
            className="flex flex-wrap gap-2 font-semibold"
          >
            {scope === null ? (
              "F3 Nation"
            ) : (
              <button
                className="text-[#c8102e] hover:underline"
                onClick={() => onPick(null)}
              >
                F3 Nation
              </button>
            )}
            {result.breadcrumbs.map((o) => (
              <span key={o.id}>
                {" "}
                /{" "}
                {o.id === scope ? (
                  o.name
                ) : (
                  <button
                    className="text-[#c8102e] hover:underline"
                    onClick={() => onPick(o)}
                  >
                    {o.name}
                  </button>
                )}
              </span>
            ))}
          </nav>
          <div className="flex flex-wrap items-center gap-4 border-y py-4">
            <strong className="text-4xl font-extrabold">
              {completion(result.qualifying, result.total)}
            </strong>
            <div>
              <p className="font-bold">
                {result.qualifying} of {result.total} {record}{" "}
                {result.total === 1 ? "record meets" : "records meet"} the
                cutoff
              </p>
              <p>
                {formatReviewDate(cutoff)} or later ·{" "}
                {result.total - result.qualifying} below cutoff
              </p>
            </div>
          </div>
        </>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {type !== "ao" && (
          <label>
            Group by{" "}
            <select
              className="rounded-md border p-2 font-bold"
              aria-label="Group by"
              value={level}
              onChange={(e) =>
                onCompare({
                  december,
                  group: options.find((l) => l === e.target.value),
                })
              }
            >
              {options.map((l) => (
                <option key={l} value={l}>
                  {orgTypeDisplay[l].pluralLabel}
                </option>
              ))}
            </select>
          </label>
        )}
        {campaign && (
          <select
            className="rounded-md border p-2"
            aria-label="Review cutoff"
            value={december ? "dec" : "annual"}
            onChange={(e) =>
              onCompare({ ...comparison, december: e.target.value === "dec" })
            }
          >
            <option value="annual">Annual requirement</option>
            <option value="dec">Since Dec 15, 2026</option>
          </select>
        )}
      </div>
      {result && (
        <>
          {result.skipped.total > 0 && (
            <p>
              {result.skipped.qualifying} of {result.skipped.total} region
              records outside this level meet the cutoff. They are included in
              the overall total.
            </p>
          )}
          {type === "ao" && data.selected ? (
            <div className="space-y-2">
              <h3 className="font-bold">{data.selected.name} · AO record</h3>
              <p>
                Last reviewed:{" "}
                {formatReviewDate(data.selected.lastAnnualReview)} ·{" "}
                {result.qualifying ? "Meets cutoff" : "Below cutoff"}
              </p>
              <h3 className="mt-4 font-bold">Active public workouts</h3>
              <p>
                Workouts and locations are for reference only. Region-owned
                locations do not count as AO reviews.
              </p>
              {data.workouts === null ? (
                <p role="status">Workouts could not be loaded.</p>
              ) : data.workouts?.length ? (
                <ul className="divide-y">
                  {data.workouts.map((w) => (
                    <li
                      key={w.id}
                      className="flex flex-wrap justify-between gap-2 py-3"
                    >
                      <strong>{w.name}</strong>
                      <span>
                        {w.dayOfWeek?.replace(/^./, (letter) =>
                          letter.toUpperCase(),
                        )}{" "}
                        {w.startTime?.replace(/^(..)(..)$/, "$1:$2")}
                      </span>
                      <span>{w.locationName ?? "No location listed"}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No active public workouts.</p>
              )}
            </div>
          ) : (
            <GroupList key={level} rows={result.rows} onPick={onPick} />
          )}
        </>
      )}
      <p className="text-xs text-neutral-600">
        Creation can set the review date. Meeting the cutoff does not mean every
        listing was checked.{" "}
        {december && "Records due still use the annual requirement."}
      </p>
    </div>
  );
}

function GroupList({
  rows,
  onPick,
}: {
  rows: ReturnType<typeof compareOrgs>["rows"];
  onPick: ComparisonProps["onPick"];
}) {
  const resultCount = useRef<HTMLParagraphElement>(null);
  const [requestedPage, setPage] = useState(0);
  const [search, setSearch] = useState("");
  const [order, setOrder] = useState("highest");
  const [incomplete, setIncomplete] = useState(false);
  if (!rows.length) return <p>No active organizations at this level.</p>;
  const term = search.trim().toLowerCase();
  const matches = rows
    .filter(
      (row) =>
        (!incomplete || row.qualifying < row.total) &&
        [row.name, row.parent].some((value) =>
          value?.toLowerCase().includes(term),
        ),
    )
    .sort((a, b) => {
      if (order !== "name") {
        if ((a.total === 0) !== (b.total === 0)) return a.total ? -1 : 1;
        const diff = a.qualifying * b.total - b.qualifying * a.total;
        if (diff) return order === "lowest" ? diff : -diff;
      }
      return a.name.localeCompare(b.name) || a.id - b.id;
    });
  const page = requestedPage * 25 < matches.length ? requestedPage : 0;
  const start = page * 25;
  const end = Math.min(start + 25, matches.length);
  function goToPage(next: number) {
    setPage(next);
    resultCount.current?.focus();
  }
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="search"
          className="min-w-0 flex-auto rounded-md border p-2 max-sm:w-full"
          aria-label="Find by name or parent"
          placeholder="Find by name or parent"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(0);
          }}
        />
        <select
          className="rounded-md border p-2"
          aria-label="Sort standings"
          value={order}
          onChange={(e) => {
            setOrder(e.target.value);
            setPage(0);
          }}
        >
          <option value="highest">Highest first</option>
          <option value="lowest">Lowest first</option>
          <option value="name">Name A–Z</option>
        </select>
        <label>
          <input
            type="checkbox"
            checked={incomplete}
            onChange={(e) => {
              setIncomplete(e.target.checked);
              setPage(0);
            }}
          />{" "}
          Incomplete only
        </label>
      </div>
      <p
        ref={resultCount}
        tabIndex={-1}
        role="status"
        className="text-xs font-semibold"
      >
        {matches.length
          ? `${start + 1}–${end} of ${matches.length}`
          : "No matching organizations."}
      </p>
      <ul aria-label="Organization standings" className="divide-y">
        {matches.slice(start, end).map((row) => (
          <li key={row.id}>
            <button
              onClick={() => onPick(row)}
              className="grid w-full grid-cols-[1fr_auto_auto] items-center gap-3 rounded-sm px-2 py-3 text-left wrap-anywhere hover:bg-neutral-100 sm:grid-cols-[2fr_2fr_7rem_5rem_auto]"
            >
              <span className="font-bold">
                {row.name}
                <span className="block text-xs font-medium text-neutral-600">
                  {row.parent}
                  {(row.orgType === "region" || row.orgType === "ao") && (
                    <>
                      {" "}
                      · Last reviewed: {formatReviewDate(
                        row.lastAnnualReview,
                      )}{" "}
                      · {row.qualifying ? "Meets cutoff" : "Below cutoff"}
                    </>
                  )}
                </span>
              </span>
              <span className="h-2 overflow-hidden rounded-full bg-neutral-200 max-sm:order-last max-sm:col-span-full">
                <span
                  className="block h-full bg-black"
                  style={{
                    width: row.total
                      ? completion(row.qualifying, row.total)
                      : 0,
                  }}
                />
              </span>
              <span className="text-right">
                {row.qualifying} of {row.total}
              </span>
              <strong className="max-w-20 text-right">
                {row.total
                  ? completion(row.qualifying, row.total)
                  : "No eligible records"}
              </strong>
              <span
                aria-hidden="true"
                className="text-xl text-[#c8102e] max-sm:hidden"
              >
                ›
              </span>
            </button>
          </li>
        ))}
      </ul>
      {matches.length > 25 && (
        <div className="flex justify-end gap-3">
          <button
            aria-label="Previous comparisons"
            className="rounded-sm border p-2 disabled:opacity-50"
            disabled={!page}
            onClick={() => goToPage(page - 1)}
          >
            Previous
          </button>
          <button
            aria-label="Next comparisons"
            className="rounded-sm border p-2 disabled:opacity-50"
            disabled={end === matches.length}
            onClick={() => goToPage(page + 1)}
          >
            Next
          </button>
        </div>
      )}
    </>
  );
}
