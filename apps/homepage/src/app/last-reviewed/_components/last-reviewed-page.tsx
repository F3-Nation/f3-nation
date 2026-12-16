"use client";

import { useEffect, useState } from "react";
import { Badge } from "@acme/ui/badge";

import { captureException } from "@acme/observability/browser";

import type { DueRowsResponse, OrgOption, SortKey } from "../_lib/types";
import type { ViewState } from "../_lib/url-state";
import { ApiError, fetchDueRows, fetchOrgOption } from "../_lib/api";
import {
  adminBaseUrl,
  adminHref,
  formatReviewDate,
  headingText,
  localDateString,
  orgOptionLabel,
  typeLabel,
} from "../_lib/display";
import { PAGE_SIZE } from "../_lib/types";
import { DEFAULT_VIEW, viewStateQuery } from "../_lib/url-state";
import { useViewState } from "../_lib/use-view-state";
import { OrgPicker } from "./org-picker";

const COLUMNS: { key: SortKey; label: string }[] = [
  { key: "name", label: "Name" },
  { key: "type", label: "Type" },
  { key: "owner", label: "Owning org" },
  { key: "lastReviewed", label: "Last reviewed" },
];

/** A finished request, tagged with the view it was for. */
type Loaded =
  | { query: string; status: "ok"; data: DueRowsResponse }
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

/** Everything in a view but its page: the rows a total counts. */
function filterKey(view: ViewState): string {
  return viewStateQuery({ ...view, page: 1 });
}

/** A successful answer, with the filter that produced its total. */
interface Answer {
  filter: string;
  data: DueRowsResponse;
  /** The viewer's local date when the answer arrived, for the heading's tense. */
  today: string;
}

export function LastReviewedPage() {
  const [urlView, setView] = useViewState();
  // Until the URL is read (the prerender and first hydration), show the default
  // view but fetch nothing.
  const view = urlView ?? DEFAULT_VIEW;
  const query = urlView ? viewStateQuery(urlView) : null;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // The heading keeps the last good answer while another view loads or after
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
        setLoaded({ query, status: "error", rejected });
      },
    );
    return () => controller.abort();
    // `query` changes exactly when `urlView` does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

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
    update(
      org
        ? { orgId: org.id }
        : { orgId: null, includeDescendants: DEFAULT_VIEW.includeDescendants },
    );
  }

  const base = adminBaseUrl();

  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-extrabold tracking-tight text-foreground">
        {lastAnswer
          ? headingText(
              lastAnswer.data.thresholdDate,
              lastAnswer.data.deactivationDate,
              lastAnswer.today,
            )
          : "Rows due for annual review"}
      </h1>

      <div className="flex flex-wrap items-end gap-6">
        <OrgPicker selectedLabel={selectedLabel} onPick={pickOrg} />
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={view.includeDescendants}
            disabled={view.orgId == null}
            onChange={(e) => update({ includeDescendants: e.target.checked })}
          />
          Include sub-orgs
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={view.hideInactiveBranches}
            onChange={(e) => update({ hideInactiveBranches: e.target.checked })}
          />
          Hide inactive branches
        </label>
      </div>

      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-left text-sm">
          <thead className="text-xs tracking-widest text-muted-foreground uppercase">
            <tr>
              {COLUMNS.map(({ key, label }) => {
                const active = view.sortBy === key;
                return (
                  <th
                    key={key}
                    scope="col"
                    className="px-4 py-2"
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
          <tbody>
            {data?.rows.map((r) => (
              <tr key={`${r.entityType}-${r.id}`} className="border-t">
                <th scope="row" className="px-4 py-2 font-normal">
                  <a
                    href={adminHref(r, base)}
                    className="text-primary underline-offset-2 hover:underline"
                  >
                    {r.name}
                  </a>
                  {r.isPrivate && (
                    <Badge variant="outline" className="ml-2">
                      Private
                    </Badge>
                  )}
                  {r.inInactiveBranch && (
                    <Badge variant="secondary" className="ml-2">
                      Inactive branch
                    </Badge>
                  )}
                </th>
                <td className="px-4 py-2">{typeLabel(r)}</td>
                <td className="px-4 py-2">{r.ownerOrgName ?? "—"}</td>
                <td className="px-4 py-2 whitespace-nowrap">
                  {formatReviewDate(r.lastAnnualReview)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!current && (
          <p className="px-4 py-6 text-muted-foreground">Loading…</p>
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
          className="flex items-center justify-between gap-4 text-sm"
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
    </div>
  );
}
