import { OrgType } from "@acme/shared/app/enums";

import type {
  DueRowsResponse,
  OrgOption,
  ReviewProgress,
  ReviewActivity,
} from "./types";
import type { ViewState } from "./url-state";
import { PAGE_SIZE } from "./types";

const ORG_SEARCH_LIMIT = 20;
const TIMEOUT_MS = 10_000;
const CLIENT = "https://apps.f3nation.com";

function getApiBase(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL;
  if (configured) return configured.replace(/\/$/, "");
  if (process.env.NEXT_PUBLIC_LOCAL_DEV === "true")
    return "http://localhost:3001";
  return "https://api.f3nation.com";
}

/** An API response that wasn't 2xx; `status` lets callers tell 404 apart. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    path: string,
  ) {
    super(`API ${status}: ${path}`);
  }
}

// Every read here is public, so no credential is sent.
async function apiGet<T>(
  path: string,
  params: URLSearchParams,
  signal?: AbortSignal,
): Promise<T> {
  const query = params.toString();
  const url = `${getApiBase()}/v1${path}${query ? `?${query}` : ""}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const onAbort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { client: CLIENT },
    });
    if (!res.ok) throw new ApiError(res.status, path);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", onAbort);
  }
}

type Scope = Pick<ViewState, "orgId" | "includeDescendants">;

function scopeParams(view: Scope) {
  const params = new URLSearchParams();
  if (view.orgId != null) params.set("orgId", String(view.orgId));
  params.set("includeDescendants", String(view.includeDescendants));
  return params;
}

export function fetchProgress(scope: Scope, signal: AbortSignal) {
  return apiGet<ReviewProgress>(
    "/last-reviewed/progress",
    scopeParams(scope),
    signal,
  );
}

export function fetchActivity(scope: Scope, signal: AbortSignal) {
  return apiGet<ReviewActivity>(
    "/last-reviewed/activity",
    scopeParams(scope),
    signal,
  );
}

/** One page of rows due for review, for the view in the URL. */
export function fetchDueRows(
  view: ViewState,
  signal?: AbortSignal,
): Promise<DueRowsResponse> {
  const params = scopeParams(view);
  params.set("sortBy", view.sortBy);
  params.set("sortDir", view.sortDir);
  params.set("limit", String(PAGE_SIZE));
  params.set("offset", String((view.page - 1) * PAGE_SIZE));
  return apiGet<DueRowsResponse>("/last-reviewed", params, signal);
}

/**
 * Orgs of every type whose name or description matches `term`, sorted by
 * name. Signed-out reads of the org list return only active orgs in active
 * branches.
 */
export async function searchOrgs(
  term: string,
  signal?: AbortSignal,
): Promise<{ orgs: OrgOption[]; total: number }> {
  const params = new URLSearchParams({ searchTerm: term });
  for (const type of OrgType) params.append("orgTypes", type);
  params.set("pageSize", String(ORG_SEARCH_LIMIT));
  // Without a sort the API returns the newest orgs first, which can push an
  // older region past the first page of matches.
  params.set("sorting", JSON.stringify([{ id: "name", desc: false }]));
  const data = await apiGet<{ orgs: OrgOption[]; total: number }>(
    "/org",
    params,
    signal,
  );
  return {
    orgs: data.orgs.map(({ id, name, orgType }) => ({ id, name, orgType })),
    total: data.total,
  };
}

/**
 * The org a shared link names, or null when the API returns no public org
 * for that id: it answers an unknown or hidden id with `org: null`.
 */
export async function fetchOrgOption(
  id: number,
  signal?: AbortSignal,
): Promise<OrgOption | null> {
  const data = await apiGet<{ org: OrgOption | null }>(
    `/org/id/${id}`,
    new URLSearchParams(),
    signal,
  );
  if (!data.org) return null;
  const { name, orgType } = data.org;
  return { id: data.org.id, name, orgType };
}
