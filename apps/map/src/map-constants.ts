import type { z } from "zod";
import type { feedbackSchema } from "@acme/shared/app/constants";

export const SHORT_DAY_ORDER = ["Su", "M", "Tu", "W", "Th", "F", "Sa"] as const;
export const DEFAULT_ZOOM = 2.9;
export const CLOSE_ZOOM = 13;
export const COUNTRY_ZOOM = 5; // below 5 it is red
export const SELECTED_ITEM_DEBOUNCE_TIME_MS = 100;
export const MIN_TEXT_LENGTH_FOR_SEARCH_RESULTS = 3;
export type FeedbackSchema = z.infer<typeof feedbackSchema>;
export const START_END_TIME_DB_FORMAT = "HHmm";
export const START_END_TIME_DISPLAY_FORMAT = "h:mmA";
export const RERENDER_LOGS = false as boolean;

export const FeedbackType = [
  "bug",
  "feature request",
  "feedback",
  "other",
] as const;
export type FeedbackType = (typeof FeedbackType)[number];

type PlaceType = "street_address" | "geocode";

export interface PlaceResult {
  // Absent on query predictions.
  placePrediction?: {
    place: string; //"places/ChIJvfn0MnyAhYARNjY8LxCHdyY",
    placeId: string; //"ChIJvfn0MnyAhYARNjY8LxCHdyY",
    text: {
      text: string; //"687 Folsom Street, San Francisco, CA, USA",
      matches: {
        endOffset: number;
      }[];
    };
    structuredFormat: {
      mainText: {
        text: string; //"687 Folsom Street",
        matches: {
          endOffset: number;
        }[];
      };
      // Absent for some places, e.g. countries.
      secondaryText?: {
        text: string; //"San Francisco, CA, USA";
      };
    };
    types: PlaceType[];
  };
}

export interface PlaceDetails {
  id: string;
  location: {
    latitude: number;
    longitude: number;
  };
  displayName: {
    text: string;
    languageCode: string;
  };
}
