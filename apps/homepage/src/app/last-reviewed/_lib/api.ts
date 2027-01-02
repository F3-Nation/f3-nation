import { captureException } from "@acme/observability/browser";
import { hierarchy } from "./comparison";
import type { ReviewOrg } from "./comparison";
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
      credentials: "omit",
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

// Offset pages can overlap or change size while records are being edited.
// Publish only a complete set of distinct IDs against one advertised count.
async function allPages<T extends { id: number }>(
  read: (page: number) => Promise<{ rows: T[]; total: number }>,
) {
  const items = new Map<number, T>();
  let expected: number | undefined;
  for (let page = 0; ; page++) {
    const { rows, total } = await read(page);
    expected ??= total;
    if (total !== expected || rows.length !== Math.min(100, total - items.size))
      throw new Error(
        `Incomplete page ${page}: expected ${Math.min(100, expected - items.size)} rows of ${expected}, received ${rows.length} of ${total}`,
      );
    for (const item of rows) {
      if (items.has(item.id))
        throw new Error(
          `Incomplete results: repeated ID ${item.id} on page ${page}`,
        );
      items.set(item.id, item);
    }
    if (items.size === total) return [...items.values()];
  }
}

export function fetchReviewOrgs(
  types: OrgType[],
  signal: AbortSignal,
  parents: number[] = [],
) {
  const params = new URLSearchParams({ pageSize: "100" });
  for (const type of types) params.append("orgTypes", type);
  for (const id of parents) params.append("parentOrgIds", String(id));
  return allPages(async (page) => {
    params.set("pageIndex", String(page));
    const { orgs, total } = await apiGet<{ orgs: ReviewOrg[]; total: number }>(
      "/org",
      params,
      signal,
    );
    return { rows: orgs, total };
  });
}

interface Workout {
  id: number;
  name: string;
  isPrivate: boolean;
  isActive: boolean;
  locationName: string | null;
  dayOfWeek: string | null;
  startTime: string | null;
}

export async function fetchWorkouts(id: number, signal: AbortSignal) {
  const events = await allPages(async (page) => {
    const params = new URLSearchParams({
      aoIds: String(id),
      pageSize: "100",
      pageIndex: String(page),
    });
    const { events, totalCount } = await apiGet<{
      events: Workout[];
      totalCount: number;
    }>("/event", params, signal);
    return { rows: events, total: totalCount };
  });
  return events.filter((event) => event.isActive && !event.isPrivate);
}

export class MissingOrganizationError extends Error {}

export async function loadComparison(
  scope: number | null,
  includeAos: boolean,
  signal: AbortSignal,
  cached: ReviewOrg[] | null = null,
) {
  const regions =
    cached ??
    (await fetchReviewOrgs(
      ["nation", "sector", "territory", "area", "region"],
      signal,
    ));
  const orgs = [...regions];
  const selected = orgs.find((org) => org.id === scope);
  if (scope !== null && !selected) {
    const { org } = await apiGet<{ org: ReviewOrg | null }>(
      `/org/id/${scope}`,
      new URLSearchParams(),
      signal,
    );
    if (org === null) throw new MissingOrganizationError();
    if (org.orgType !== "ao" || org.id !== scope)
      throw new Error(`Incomplete organization selection: ${scope}`);
    orgs.push(org);
    hierarchy(orgs, scope);
    const workouts = await fetchWorkouts(scope, signal).catch(
      (error: unknown) => {
        if (signal.aborted) throw error;
        if (!(error instanceof ApiError && error.status === 429))
          captureException(error);
        return null;
      },
    );
    return { regions, orgs, selected: org, workouts };
  }
  if (includeAos || selected?.orgType === "region") {
    if (scope === null) {
      orgs.push(...(await fetchReviewOrgs(["ao"], signal)));
    } else {
      const { scoped } = hierarchy(orgs, scope);
      const parents = scoped
        .filter((o) => o.orgType === "region")
        .map((o) => o.id);
      // Bound the query string even for a sector with many regions.
      for (let i = 0; i < parents.length; i += 50) {
        orgs.push(
          ...(await fetchReviewOrgs(["ao"], signal, parents.slice(i, i + 50))),
        );
      }
    }
  }
  hierarchy(orgs, scope);
  return { regions, orgs, selected };
}
