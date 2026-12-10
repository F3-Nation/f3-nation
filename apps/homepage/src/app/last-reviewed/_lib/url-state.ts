import type { SortDir, SortKey } from "./types";
import { PAGE_SIZE, SORT_KEYS } from "./types";

/** What the page shows, kept in the URL so a view can be shared. */
export interface ViewState {
  orgId: number | null;
  includeDescendants: boolean;
  hideInactiveBranches: boolean;
  sortBy: SortKey;
  sortDir: SortDir;
  /** 1-based page number. */
  page: number;
}

export const DEFAULT_VIEW: ViewState = {
  orgId: null,
  includeDescendants: true,
  hideInactiveBranches: false,
  sortBy: "lastReviewed",
  sortDir: "asc",
  page: 1,
};

// The API's org id column is a Postgres integer.
const MAX_ORG_ID = 2147483647;
// The highest page whose offset, (page - 1) * PAGE_SIZE, is a safe integer
// the API accepts.
export const MAX_PAGE = Math.floor(Number.MAX_SAFE_INTEGER / PAGE_SIZE) + 1;

function positiveInt(value: string | null, max: number): number | null {
  if (value == null || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return n >= 1 && n <= max ? n : null;
}

function flag(value: string | null): boolean | null {
  if (value === "1") return true;
  if (value === "0") return false;
  return null;
}

/** The view a query string describes; a missing or bad value is its default. */
export function parseViewState(search: string): ViewState {
  const params = new URLSearchParams(search);
  const sort = params.get("sort");
  const dir = params.get("dir");
  return {
    orgId: positiveInt(params.get("org"), MAX_ORG_ID),
    includeDescendants:
      flag(params.get("subs")) ?? DEFAULT_VIEW.includeDescendants,
    hideInactiveBranches:
      flag(params.get("hideInactive")) ?? DEFAULT_VIEW.hideInactiveBranches,
    sortBy: SORT_KEYS.find((key) => key === sort) ?? DEFAULT_VIEW.sortBy,
    sortDir: dir === "asc" || dir === "desc" ? dir : DEFAULT_VIEW.sortDir,
    page: positiveInt(params.get("page"), MAX_PAGE) ?? 1,
  };
}

/** The query string for a view, leaving out values at their default. */
export function viewStateQuery(state: ViewState): string {
  const params = new URLSearchParams();
  if (state.orgId != null) params.set("org", String(state.orgId));
  if (!state.includeDescendants) params.set("subs", "0");
  if (state.hideInactiveBranches) params.set("hideInactive", "1");
  if (state.sortBy !== DEFAULT_VIEW.sortBy) params.set("sort", state.sortBy);
  if (state.sortDir !== DEFAULT_VIEW.sortDir) params.set("dir", state.sortDir);
  if (state.page !== DEFAULT_VIEW.page) params.set("page", String(state.page));
  const query = params.toString();
  return query ? `?${query}` : "";
}
