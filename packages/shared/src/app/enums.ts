export const UserRole = [
  "user",
  "editor",
  "admin",
  "password_manager",
  "password_reader",
  "act_for_users",
  "strava_credentials",
] as const;
export type UserRole = (typeof UserRole)[number];

export const UserStatus = ["active", "inactive"] as const;
export type UserStatus = (typeof UserStatus)[number];

export const IsActiveStatus = ["active", "inactive"] as const;
export type IsActiveStatus = (typeof IsActiveStatus)[number];

export const UpdateRequestStatus = ["pending", "approved", "rejected"] as const;
export type UpdateRequestStatus = (typeof UpdateRequestStatus)[number];

/**
 * A self-service account merge request (docs/specs/account-merge.md). Only
 * `open` is active; expiry is written when an open request past `expires_at`
 * is next read, and a merge that fails leaves the request `open`.
 */
export const AccountMergeRequestStatus = [
  "open",
  "cancelled",
  "declined",
  "expired",
  "completed",
] as const;
export type AccountMergeRequestStatus =
  (typeof AccountMergeRequestStatus)[number];

/** Where one old email of a merge request stands in proving ownership. */
export const AccountMergeEmailStatus = [
  "awaiting_code",
  "verified",
  "declined",
  "override_hold",
] as const;
export type AccountMergeEmailStatus = (typeof AccountMergeEmailStatus)[number];

// Ordered leaf (ao) -> root (nation). Array order is load-bearing: rank
// (see org-hierarchy.ts) derives from index, and the index order must match
// the Postgres "org_type" enum's declared sort order (packages/db/drizzle
// schema.ts's `orgType = pgEnum("org_type", OrgType)` reads this array
// directly). Inserting a new org type requires a migration that recreates
// the Postgres enum in the new order, not just an edit here.
export const OrgType = [
  "ao",
  "region",
  "area",
  "territory",
  "sector",
  "nation",
] as const;
export type OrgType = (typeof OrgType)[number];

// Compile-time pin on OrgType's element order — fails typecheck if a future
// edit (e.g. an alphabetical re-sort) reorders the tuple. Uses a constrained
// generic rather than a conditional `? true : never`, which silently
// resolves to `never` on a mismatch instead of producing a compile error.
type AssertOrgTypeOrder<
  T extends readonly ["ao", "region", "area", "territory", "sector", "nation"],
> = T;
type _AssertOrgTypeOrder = AssertOrgTypeOrder<typeof OrgType>;

export const DayOfWeek = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const;
export type DayOfWeek = (typeof DayOfWeek)[number];

export const EventCadence = ["weekly", "monthly"] as const;
export type EventCadence = (typeof EventCadence)[number];

export const EventCategory = ["first_f", "second_f", "third_f"] as const;
export type EventCategory = (typeof EventCategory)[number];

// The capacity in which a user attends an event instance: a regular attendee
// (`pax`, the Slack bot's "HC"), the leader (`q`) or a co-leader (`co_q`). One
// value per attendance record (ADR 0007).
export const AttendanceType = ["pax", "q", "co_q"] as const;
export type AttendanceType = (typeof AttendanceType)[number];

// The request types that can actually be submitted, reviewed, and handled —
// every discriminated-union schema (packages/validators/src/request-schemas.ts)
// and handler (packages/api/src/lib/update-request-handlers.ts) is keyed by
// exactly this set. Use this (not RequestType) for any Record/switch that must
// stay exhaustive — RequestType also carries the legacy "edit" type below.
export const ActiveRequestType = [
  "create_ao_and_location_and_event", // creates a location, an ao, and an event
  "create_event", // at an existing ao
  "edit_event", // edits an event's own details (name, description, day, times, types)
  "edit_ao_and_location", // edits ao details (name, logo, website) and its location
  "move_ao_to_different_region",
  "move_ao_to_new_location",
  "move_ao_to_different_location",
  "move_event_to_different_ao",
  "move_event_to_new_location",
  "move_event_to_new_ao",
  "delete_event",
  "delete_ao", // deactivates an ao and its workouts (location rows are untouched)
] as const;
export type ActiveRequestType = (typeof ActiveRequestType)[number];

export const RequestType = [...ActiveRequestType, "edit"] as const;
export type RequestType = (typeof RequestType)[number];

export const isActiveRequestType = (
  requestType: RequestType,
): requestType is ActiveRequestType =>
  (ActiveRequestType as readonly string[]).includes(requestType);

export enum EventTypes {
  Bootcamp = "Bootcamp",
  Run = "Run",
  Ruck = "Ruck",
  QSource = "QSource",
  Swimming = "Swimming",
  Mobility = "Mobility",
  Bike = "Bike",
  Gear = "Gear",
  "Wild Card" = "Wild Card",
  Sports = "Sports",
  // Cycling // Bike
  // CORE // Bootcamp
  // Run with Pain Stations // Run
  // Speed/Strength Running // Run
  // Obstacle Training // Gear
  // Strength/Conditioning/Tabata/WIB // Bootcamp
  // Mobility/Stretch // Mobility
}

export const AchievementCadence = [
  "weekly",
  "monthly",
  "quarterly",
  "yearly",
  "lifetime",
] as const;
export type AchievementCadence = (typeof AchievementCadence)[number];

export const SeriesException = [
  "closed",
  "different-time",
  "miscellaneous",
] as const;
export type SeriesException = (typeof SeriesException)[number];

/**
 * The exception types users may choose when editing an instance. `miscellaneous`
 * stays in `SeriesException` — existing rows carry it and every consumer still
 * renders it — but it surfaces no meaningful change anywhere, so it is not
 * offered as a new choice.
 */
export const SelectableSeriesException = [
  "closed",
  "different-time",
] as const satisfies readonly SeriesException[];
export type SelectableSeriesException =
  (typeof SelectableSeriesException)[number];
