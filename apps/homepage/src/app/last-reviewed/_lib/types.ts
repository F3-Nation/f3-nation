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
  isPrivate: boolean;
}

export interface ReviewCycle {
  thresholdDate: string;
  deactivationDate: string;
}

export interface DueRowsResponse extends ReviewCycle {
  rows: DueRow[];
  total: number;
}

/** An org the picker can choose. */
export interface OrgOption {
  id: number;
  name: string;
  orgType: OrgType;
}

export interface ReviewProgress extends ReviewCycle {
  asOf: string;
  groups: {
    type: "region" | "ao" | "location" | "event" | "other";
    total: number;
    qualifying: number;
  }[];
}

export interface ReviewActivity extends ReviewCycle {
  asOf: string;
  campaignStart: string;
  campaign: {
    qualifying: number;
    withEdits: number;
    emailAdded: number;
    logistics: number;
  } | null;
  /** Oldest first. A missing period is not a measured zero. */
  weeks: (number | null)[];
}
