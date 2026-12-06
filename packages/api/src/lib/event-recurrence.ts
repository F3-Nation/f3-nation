import type { EventCadence } from "@acme/shared/app/enums";

/**
 * When the caller gives no cadence it is weekly, every week: the same
 * default createEventInstancesForSeries uses. Legacy rows can still be
 * NULL until the backfill in #1768.
 */
export function defaultRecurrence(row: {
  recurrencePattern: EventCadence | null | undefined;
  recurrenceInterval: number | null | undefined;
}): { recurrencePattern: EventCadence; recurrenceInterval: number } {
  return {
    recurrencePattern: row.recurrencePattern ?? "weekly",
    recurrenceInterval: row.recurrenceInterval ?? 1,
  };
}
