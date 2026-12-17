import type { OrgType } from "@acme/shared/app/enums";

export const SORT_KEYS = ["name", "type", "owner", "lastReviewed"] as const;
export type SortKey = (typeof SORT_KEYS)[number];
export type SortDir = "asc" | "desc";

/** Rows per page, as the API's `limit`. */
export const PAGE_SIZE = 100;

/** One row of `GET /v1/last-reviewed`. */
export interface DueRow {
  entityType: "org" | "location" | "event";
  id: number;
  name: string;
  orgType: OrgType | null;
  ownerOrgId: number | null;
  ownerOrgName: string | null;
  lastAnnualReview: string | null;
  inInactiveBranch: boolean;
  isPrivate: boolean;
}

export interface DueRowsResponse {
  rows: DueRow[];
  total: number;
  thresholdDate: string;
  deactivationDate: string;
}

/** An org the picker can choose. */
export interface OrgOption {
  id: number;
  name: string;
  orgType: OrgType;
}
