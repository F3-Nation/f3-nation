import type { OrgType } from "@acme/shared/app/enums";

export type { OrgType };

export interface Point {
  lat: number;
  lng: number;
}

export interface Org {
  id: number;
  parentId: number | null;
  name: string;
  orgType: OrgType;
}

/**
 * A position an org can hold (from the leadership endpoint). `orgType` null
 * means any level; `orgId` null means every org at that level can hold it.
 */
export interface PositionDef {
  id: number;
  name: string;
  orgType: OrgType | null;
  orgId: number | null;
}

// Shape of one item returned by GET /v1/org-chart
export interface OrgChartItem {
  orgId: number;
  name: string | null;
  orgType: OrgType;
  /** Parent chain from immediate parent to root: [id, name, orgType] */
  hierarchy: [number, string | null, OrgType][];
  activeLocations: {
    locationId: number;
    latitude: number;
    longitude: number;
    eventCount: number;
    aoCount: number;
  }[];
}

export interface OrgDetail {
  id: number;
  name: string | null;
  orgType: OrgType;
  /** The parent org (an AO's region); missing from APIs older than it. */
  parentId?: number | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  twitter: string | null;
  facebook: string | null;
  instagram: string | null;
  positions: OrgLeaderEntry[];
  roles: OrgLeaderEntry[];
}

export interface OrgLeaderEntry {
  positionId?: number;
  roleId?: number;
  title: string;
  userId: number;
  f3Name: string | null;
  avatarUrl: string | null;
}

export interface OrgMetrics {
  events: number;
  aos: number;
  locations: number;
}

export interface LocationAo {
  id: number;
  name: string | null;
  email: string | null;
  website: string | null;
  twitter: string | null;
  facebook: string | null;
  instagram: string | null;
  logoUrl: string | null;
  eventCount: number;
  positions: OrgLeaderEntry[];
}

export interface LocationDetail {
  locationId: number;
  locationName: string | null;
  latitude: number | null;
  longitude: number | null;
  aos: LocationAo[];
}

// One AO search hit: enough to navigate to its region and open its location.
export interface AoSearchResult {
  id: number;
  name: string | null;
  regionId: number;
  regionName: string | null;
  locationId: number;
  latitude: number;
  longitude: number;
  eventCount: number;
}

// One item from GET /v1/org-chart/leadership: a person holding a position or
// role at a non-AO org.
export interface LeaderEntry {
  orgId: number;
  kind: "position" | "role";
  id: number;
  title: string;
  userId: number;
  f3Name: string | null;
  avatarUrl: string | null;
  /** The person's home region name, shown after their name. */
  homeRegionName: string | null;
}
