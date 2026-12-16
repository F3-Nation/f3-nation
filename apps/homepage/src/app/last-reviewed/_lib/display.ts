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

/**
 * The page heading. It turns to the past tense once `today` (the viewer's
 * local date) is after the deactivation date.
 */
export function headingText(
  thresholdDate: string,
  deactivationDate: string,
  today: string,
): string {
  const tense = today > deactivationDate ? "were due" : "due";
  return `Not reviewed since ${formatReviewDate(thresholdDate)}: ${tense} for deactivation on ${formatReviewDate(deactivationDate)}`;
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
 * The admin list page where the row can be edited. An org of a type this page
 * doesn't know goes to the admin home page.
 */
export function adminHref(row: DueRow, base: string): string {
  if (row.entityType === "location")
    return `${base}${routes.admin.locations.__path}`;
  if (row.entityType === "event")
    return `${base}${routes.admin.workouts.__path}`;
  return `${base}/${orgDisplay(row)?.routeSegment ?? ""}`;
}
