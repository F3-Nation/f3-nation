import { routes } from "@acme/shared/app/constants";
import { orgTypeDisplay } from "@acme/shared/app/org-hierarchy";

import type { DueRow, OrgOption } from "./types";

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "long",
  day: "numeric",
  timeZone: "UTC",
});

/** A `YYYY-MM-DD` calendar date written out, or "Never" for no date. */
export function formatReviewDate(date: string | null): string {
  if (date == null) return "Never";
  return DATE_FORMAT.format(new Date(`${date}T00:00:00Z`));
}

/** The viewer's local calendar date as `YYYY-MM-DD`. */
export function localDateString(now: Date): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function deadlineMessage(
  deactivationDate: string,
  today: string,
): string {
  return today > deactivationDate
    ? "The review deadline has passed. SectorQs make the final decision."
    : "Unreviewed items will be deactivated. SectorQs make the final decision.";
}

function orgDisplay(row: DueRow) {
  return row.orgType == null ? undefined : orgTypeDisplay[row.orgType];
}

/** The Type column: the org's type, or "Location" or "Event". */
export function typeLabel(row: DueRow): string {
  if (row.entityType === "location") return "Location";
  if (row.entityType === "event") return "Event";
  return orgDisplay(row)?.label ?? String(row.orgType);
}

/** An org's name with its type, e.g. "Boone (Region)". */
export function orgOptionLabel(org: OrgOption): string {
  const display = orgTypeDisplay[org.orgType] as
    (typeof orgTypeDisplay)[keyof typeof orgTypeDisplay] | undefined;
  return `${org.name} (${display?.label ?? org.orgType})`;
}

export function adminBaseUrl(): string {
  return process.env.NEXT_PUBLIC_LOCAL_DEV === "true"
    ? "http://localhost:3002"
    : "https://admin.f3nation.com";
}

/**
 * The row's admin list page, opened on the row itself: `id` opens its edit
 * modal and `search` filters the list to its name, so the editor lands on
 * the item to review rather than a list of every item of its type. The list
 * page already matches the type, which keeps an AO and an event of the same
 * name apart. An org of a type this page doesn't know goes to the admin home
 * page.
 */
export function adminHref(row: DueRow, base: string): string {
  const path =
    row.entityType === "location"
      ? routes.admin.locations.__path
      : row.entityType === "event"
        ? routes.admin.workouts.__path
        : orgListPath(row);
  if (path == null) return `${base}/`;
  const query = new URLSearchParams({ id: String(row.id) });
  const name = row.name.trim();
  if (name) query.set("search", name);
  return `${base}${path}?${query.toString()}`;
}

function orgListPath(row: DueRow): string | null {
  const segment = orgDisplay(row)?.routeSegment;
  return segment ? `/${segment}` : null;
}

export function completion(n: number, total: number) {
  return total ? `${(Math.floor((1000 * n) / total) / 10).toFixed(1)}%` : "—";
}
