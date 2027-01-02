"use client";

import styles from "../banner.module.css";
import { useEffect, useReducer, useState, useRef, useCallback } from "react";
import { Badge } from "@acme/ui/badge";

import { captureException } from "@acme/observability/browser";

import type { DueRowsResponse, OrgOption, SortKey } from "../_lib/types";
import type { ReviewOrg } from "../_lib/comparison";
import type { ViewState } from "../_lib/url-state";
import {
  ApiError,
  loadComparison,
  fetchDueRows,
  fetchOrgOption,
} from "../_lib/api";
import {
  adminBaseUrl,
  adminHref,
  formatReviewDate,
  deadlineMessage,
  localDateString,
  orgOptionLabel,
  typeLabel,
} from "../_lib/display";
import { PAGE_SIZE } from "../_lib/types";
import { DEFAULT_VIEW, viewStateQuery } from "../_lib/url-state";
import { useViewState } from "../_lib/use-view-state";
import { ReviewDashboard } from "./review-dashboard";
import { OrgPicker } from "./org-picker";

const COLUMNS: { key: SortKey; label: string }[] = [
  { key: "name", label: "Name" },
  { key: "type", label: "Type" },
  { key: "owner", label: "Owning org" },
  { key: "lastReviewed", label: "Last reviewed" },
];

/** A finished request, tagged with the view it was for. */
type Loaded =
  | { query: string; status: "ok"; data: DueRowsResponse; stale?: boolean }
  // `rejected`: the API refused the request (a 4xx other than a rate limit),
  // so retrying won't help.
  | { query: string; status: "error"; rejected: boolean };

/** An org-name lookup for a shared `?org=` link. */
type OrgLookup =
  | { id: number; status: "found"; org: OrgOption }
  | { id: number; status: "missing" | "failed" };

function lookupLabel(lookup: OrgLookup): string {
  if (lookup.status === "found") return orgOptionLabel(lookup.org);
  if (lookup.status === "failed") return `Org ${lookup.id} (name unavailable)`;
  return `Org ${lookup.id} (not found or not public)`;
}

function pageCountOf(total: number): number {
  return Math.max(1, Math.ceil(total / PAGE_SIZE));
}

/** The annual list's view without its page or the comparison, neither of which changes the total. */
function filterKey(view: ViewState): string {
  return viewStateQuery({ ...view, comparison: undefined, page: 1 });
}

/** A successful answer, with the filter that produced its total. */
interface Answer {
  filter: string;
  data: DueRowsResponse;
  /** The viewer's local date when the answer arrived, for the deadline's tense. */
  today: string;
}

export function LastReviewedPage() {
  const dashboard = useRef<HTMLElement>(null);
  const hierarchyCache = useRef<ReviewOrg[] | null>(null);
  const loadStandings = useCallback(
    async (
      scope: number | null,
      aos: boolean,
      signal: AbortSignal,
      refresh: boolean,
    ) => {
      if (refresh) hierarchyCache.current = null;
      const result = await loadComparison(
        scope,
        aos,
        signal,
        hierarchyCache.current,
      );
      if (!signal.aborted) hierarchyCache.current = result.regions;
      return result;
    },
    [],
  );
  const [urlView, setView] = useViewState();
  // Until the URL is read (the prerender and first hydration), show the default
  // view but fetch nothing.
  const view = urlView ?? DEFAULT_VIEW;
  const query = urlView
    ? viewStateQuery({ ...urlView, comparison: undefined })
    : null;
  const [revision, refreshList] = useReducer((n: number) => n + 1, 0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // The deadline keeps the last good answer while another view loads or after
  // one fails. The page bar keeps it only while the filter is unchanged, since
  // another filter's total would count the wrong rows.
  const [lastAnswer, setLastAnswer] = useState<Answer | null>(null);
  const [picked, setPicked] = useState<OrgOption | null>(null);
  const [lookup, setLookup] = useState<OrgLookup | null>(null);

  useEffect(() => {
    if (urlView == null || query == null) return;
    const controller = new AbortController();
    fetchDueRows(urlView, controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        setLoaded({ query, status: "ok", data });
        // The date is read here, in the browser, never during render: the
        // static export prerenders in UTC on the build machine.
        setLastAnswer({
          filter: filterKey(urlView),
          data,
          today: localDateString(new Date()),
        });
      },
      (err: unknown) => {
        if (controller.signal.aborted) return;
        const status = err instanceof ApiError ? err.status : null;
        // A 429 asks the caller to wait, so it isn't reported or "rejected".
        if (status !== 429) captureException(err);
        const rejected =
          status != null && status >= 400 && status < 500 && status !== 429;
        setLoaded((previous) =>
          previous?.query === query && previous.status === "ok"
            ? { ...previous, stale: true }
            : { query, status: "error", rejected },
        );
      },
    );
    return () => controller.abort();
    // Comparison controls do not change which annual rows the API returns.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, revision]);

  const current = query != null && loaded?.query === query ? loaded : null;
  const data = current?.status === "ok" ? current.data : null;

  // A shared link can name a page past the end once rows get reviewed: move
  // to the last page, or the first when nothing is left.
  useEffect(() => {
    if (!urlView || !data) return;
    const last = pageCountOf(data.total);
    if (urlView.page > last) setView({ ...urlView, page: last });
  }, [data, urlView, setView]);

  const orgId = view.orgId;
  const needsLookup = orgId != null && picked?.id !== orgId;
  useEffect(() => {
    if (!needsLookup) return;
    const controller = new AbortController();
    // A lookup for an org the URL has moved past must not replace the
    // current org's answer.
    fetchOrgOption(orgId, controller.signal).then(
      (org) => {
        if (controller.signal.aborted) return;
        setLookup(
          org
            ? { id: orgId, status: "found", org }
            : { id: orgId, status: "missing" },
        );
      },
      (err: unknown) => {
        if (controller.signal.aborted) return;
        captureException(err);
        setLookup({ id: orgId, status: "failed" });
      },
    );
    return () => controller.abort();
  }, [orgId, needsLookup]);

  // null is the whole nation; undefined while the org's name loads.
  const selectedLabel =
    orgId == null
      ? null
      : picked?.id === orgId
        ? orgOptionLabel(picked)
        : lookup?.id === orgId
          ? lookupLabel(lookup)
          : undefined;

  const orgMissing =
    orgId != null &&
    picked?.id !== orgId &&
    lookup?.id === orgId &&
    lookup.status === "missing";

  const pageData =
    lastAnswer?.filter === filterKey(view) ? lastAnswer.data : null;
  const pageCount = pageData ? pageCountOf(pageData.total) : 1;

  function update(change: Partial<ViewState>) {
    setView({ ...view, page: 1, ...change });
  }

  function sortBy(key: SortKey) {
    const sortDir =
      view.sortBy === key && view.sortDir === "asc" ? "desc" : "asc";
    update({ sortBy: key, sortDir });
  }

  function pickOrg(org: OrgOption | null) {
    setPicked(org);
    // Clearing the org also resets "Include sub-orgs", which is disabled
    // without one, so the next org picked starts with it on.
    update({
      orgId: org?.id ?? null,
      includeDescendants: org ? view.includeDescendants : true,
      comparison: view.comparison && { december: view.comparison.december },
    });
  }

  const base = adminBaseUrl();

  return (
    <div className="space-y-4 sm:space-y-5">
      <div className={styles.banner}>
        {lastAnswer && (
          <p className="flex items-center gap-3 text-xs font-bold tracking-[.18em] uppercase before:h-1 before:w-9 before:bg-[#c8102e]">
            {lastAnswer.data.thresholdDate.slice(0, 4)} review cycle
          </p>
        )}
        <h1 className="text-[clamp(1.9rem,4vw,3.3rem)] leading-none font-extrabold tracking-tight uppercase">
          Annual Map Review
        </h1>
        <p className="font-semibold">
          Make sure every man can find his next workout.
        </p>
      </div>
      <p className="text-sm leading-relaxed sm:text-base">
        Track your region’s progress and see which AOs, locations, and workouts
        still need review.{" "}
        <a
          className="font-bold text-[#c8102e] underline underline-offset-2"
          href="https://help.f3nation.com/admin/annual-review/"
        >
          Learn how to update your region’s data
        </a>
        .
      </p>
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <OrgPicker selectedLabel={selectedLabel} onPick={pickOrg} />
        <label className="flex items-center gap-2 self-end py-2.5 text-sm">
          <input
            type="checkbox"
            checked={view.includeDescendants}
            disabled={view.orgId == null}
            onChange={(e) => update({ includeDescendants: e.target.checked })}
          />
          Include sub-orgs
        </label>
        <a
          href="#records"
          className="rounded-full bg-[#c8102e] px-5 py-3 text-xs font-bold tracking-wide text-white uppercase hover:bg-red-800 sm:ml-auto"
        >
          View records due <span aria-hidden="true">↓</span>
        </a>
      </div>
      {lastAnswer && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-l-4 border-red-200 border-l-[#c8102e] bg-white px-4 py-3 text-sm font-semibold text-[#c8102e]">
          <div className="flex items-center gap-3">
            <svg
              width="26"
              height="26"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <rect x="3" y="5" width="18" height="16" rx="3" />
              <path d="M7 3v4m10-4v4M3 10h18m-12 5 2 2 4-4" />
            </svg>
            <div className="flex flex-wrap items-center gap-x-4">
              <span>Review deadline</span>
              <time
                className="text-xl font-extrabold tracking-tight sm:border-l sm:border-red-200 sm:pl-4 sm:text-2xl"
                dateTime={lastAnswer.data.deactivationDate}
              >
                {formatReviewDate(lastAnswer.data.deactivationDate)}
              </time>
            </div>
          </div>
          <p className="lg:ml-auto">
            {deadlineMessage(
              lastAnswer.data.deactivationDate,
              lastAnswer.today,
            )}
          </p>
        </div>
      )}
      {urlView && (
        <section ref={dashboard} tabIndex={-1} aria-label="Review dashboard">
          <ReviewDashboard
            loadStandings={loadStandings}
            cycle={lastAnswer?.data}
            refreshList={refreshList}
            key={`${orgId}:${view.includeDescendants}`}
            view={view}
            onPick={(org) => {
              pickOrg(org);
              dashboard.current?.focus();
            }}
            onCompare={(comparison) => setView({ ...view, comparison })}
          />
        </section>
      )}
      <section
        id="records"
        tabIndex={-1}
        className="scroll-mt-3 space-y-3 rounded-xl border bg-white p-4 sm:p-6"
      >
        <h2 className="text-lg font-bold tracking-tight">
          Records due{" "}
          {pageData && (
            <span className="ml-1 text-red-700">
              {pageData.total.toLocaleString("en-US")}
            </span>
          )}
        </h2>
        {lastAnswer && (
          <p className="text-sm text-slate-600">
            These records need a review date of{" "}
            {formatReviewDate(lastAnswer.data.thresholdDate)} or later.
          </p>
        )}
        <div className="overflow-x-auto rounded-md sm:border">
          <table className="w-full text-left text-sm max-sm:block">
            <thead className="bg-slate-50 text-xs text-slate-600 uppercase max-sm:block sm:tracking-widest">
              <tr className="max-sm:flex max-sm:flex-wrap max-sm:justify-between">
                {COLUMNS.map(({ key, label }) => {
                  const active = view.sortBy === key;
                  return (
                    <th
                      key={key}
                      scope="col"
                      className="px-1 py-2 max-sm:text-[10px] sm:px-4"
                      aria-sort={
                        active
                          ? view.sortDir === "asc"
                            ? "ascending"
                            : "descending"
                          : "none"
                      }
                    >
                      <button
                        type="button"
                        className="uppercase hover:text-foreground"
                        onClick={() => sortBy(key)}
                      >
                        {label}
                      </button>
                      {active && (
                        <span aria-hidden="true">
                          {view.sortDir === "asc" ? " ▲" : " ▼"}
                        </span>
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="max-sm:block">
              {data?.rows.map((r) => (
                <tr
                  key={`${r.entityType}-${r.id}`}
                  className="border-t max-sm:grid max-sm:grid-cols-[1fr_auto] max-sm:items-center max-sm:gap-2 max-sm:py-3 max-sm:text-xs max-sm:text-slate-600 max-sm:**:wrap-anywhere"
                >
                  <th
                    scope="row"
                    className="text-sm font-normal sm:px-4 sm:py-2"
                  >
                    <a
                      href={adminHref(r, base)}
                      className="font-semibold text-[#c8102e] underline-offset-2 hover:underline"
                    >
                      {r.name}
                    </a>
                    {r.isPrivate && (
                      <Badge variant="outline" className="ml-2">
                        Private
                      </Badge>
                    )}
                  </th>
                  <td className="max-sm:justify-self-end max-sm:rounded-sm max-sm:bg-slate-100 max-sm:px-2 max-sm:py-0.5 max-sm:font-semibold sm:px-4 sm:py-2">
                    {typeLabel(r)}
                  </td>
                  <td className="sm:px-4 sm:py-2">{r.ownerOrgName ?? "—"}</td>
                  <td className="whitespace-nowrap max-sm:text-right sm:px-4 sm:py-2">
                    {formatReviewDate(r.lastAnnualReview)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!current && (
            <p className="px-4 py-6 text-muted-foreground">Loading…</p>
          )}
          {current?.status === "ok" && current.stale && (
            <p role="alert" className="px-4 py-6 text-destructive">
              List refresh failed. Showing the last available rows for this
              view.
            </p>
          )}
          {current?.status === "error" && (
            <p role="alert" className="px-4 py-6 text-destructive">
              {current.rejected
                ? "This view couldn't be loaded. Clear the filters or reload the page."
                : "Couldn't load the list. Try again later."}
            </p>
          )}
          {data?.total === 0 && (
            <p className="px-4 py-6 text-muted-foreground">
              {orgMissing
                ? "No public org has this id."
                : "Nothing here is due for review."}
            </p>
          )}
        </div>

        {pageData && (
          <nav
            aria-label="Pages"
            className="flex items-center justify-between gap-2 text-center text-xs sm:text-sm"
          >
            <button
              type="button"
              className="rounded-md border px-3 py-1 disabled:opacity-50"
              disabled={view.page <= 1}
              onClick={() => setView({ ...view, page: view.page - 1 })}
            >
              Previous
            </button>
            <span>
              Page {view.page} of {pageCount} · {pageData.total}{" "}
              {pageData.total === 1 ? "row" : "rows"}
            </span>
            <button
              type="button"
              className="rounded-md border px-3 py-1 disabled:opacity-50"
              disabled={view.page >= pageCount}
              onClick={() => setView({ ...view, page: view.page + 1 })}
            >
              Next
            </button>
          </nav>
        )}
      </section>
    </div>
  );
}
