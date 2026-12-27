import type { DayOfWeek } from "@acme/shared/app/enums";

import type { RouterOutputs } from "~/orpc/types";
import type { MapEventStatusDetail } from "~/utils/event-status-map";

export type F3Marker = NonNullable<
  RouterOutputs["map"]["location"]["locationWorkout"]
>;

export type MapStatus =
  "closed" | "different-time" | "miscellaneous" | "event-instance" | null;
export interface SparseF3Marker {
  id: number;
  lat: number | null;
  lon: number | null;
  logo?: string | null;
  aoName: string | null;
  fullAddress: string | null;
  events: {
    id: number;
    name: string;
    dayOfWeek: DayOfWeek | null;
    startTime: string | null;
    eventTypes: { id: number; name: string }[];
    aoName: string | null;
    aoLogo: string | null;
    startDate: string | null;
    endDate: string | null;
    mapStatus: MapStatus;
    cadence?: string | null;
    regionName?: string | null;
    /** What decided `mapStatus` for a weekly workout, for its status tag. */
    statusDetail?: MapEventStatusDetail | null;
  }[];
}

// export type F3MapSearchResultItem =
//   RouterOutputs["location"]["getAllLocationMarkers"][number]["events"][number] & {
//     lat: number | null;
//     lon: number | null;
//     locationDescription: string | null;
//   };

export interface F3RegionMapSearchResult {
  key: string;
  header: string;
  type: "region";
  destination: {
    id: number;
    lat: number;
    lng: number;
    logo: string | null;
    locationId: number;
    placeId: null;
    item: null;
  };
}

export interface F3LocationMapSearchResult {
  key: string;
  header: string;
  type: "location";
  destination: {
    id: number;
    lat: number;
    lng: number;
    logo: string;
    item: {
      eventId: number | null;
      locationId: number;
    };
    placeId: null;
    regionName: string | null;
  };
}

export interface GeoMapSearchResult {
  key: string;
  header: string;
  type: "geo";
  description: string;
  destination: {
    id: string;
    lat: null;
    lng: null;
    item: null;
    placeId: string;
  };
}

export const isF3LocationMapSearchResult = (
  result:
    F3LocationMapSearchResult | GeoMapSearchResult | F3RegionMapSearchResult,
): result is F3LocationMapSearchResult => {
  return result.type === "location";
};

export const isGeoMapSearchResult = (
  result:
    F3LocationMapSearchResult | GeoMapSearchResult | F3RegionMapSearchResult,
): result is GeoMapSearchResult => {
  return result.type === "geo";
};

export const isF3RegionMapSearchResult = (
  result:
    F3LocationMapSearchResult | GeoMapSearchResult | F3RegionMapSearchResult,
): result is F3RegionMapSearchResult => {
  return result.type === "region";
};

type UpdateRequestByIdResponse = NonNullable<RouterOutputs["request"]["byId"]>;
export type UpdateRequestById = NonNullable<
  UpdateRequestByIdResponse["request"]
>;
