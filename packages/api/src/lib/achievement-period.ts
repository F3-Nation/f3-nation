import dayjs from "dayjs";
import isoWeek from "dayjs/plugin/isoWeek";

import type { AchievementCadence } from "@acme/shared/app/enums";

dayjs.extend(isoWeek);

/** Stored as the period of an award whose achievement has no cadence. */
const NO_PERIOD = -1;

const periodOf = (
  cadence: AchievementCadence | null,
  earnedOn: string,
): number => {
  const date = dayjs(earnedOn);
  switch (cadence) {
    case "weekly":
      return date.isoWeek();
    case "monthly":
      return date.month() + 1;
    case "quarterly":
      return Math.floor(date.month() / 3) + 1;
    case "yearly":
    case "lifetime":
      return 1;
    case null:
      return NO_PERIOD;
  }
};

/**
 * The year and period a hand-given award counts toward, from the date it was
 * earned (YYYY-MM-DD). The year is always the calendar year, even when a weekly
 * award's ISO week belongs to the neighboring year: 2025-12-29 is 2025 week 1.
 * Both values are part of the award's key, so changing how they are computed
 * would let a user be given an award they already hold for the same period. A
 * lifetime award is keyed to its calendar year, so it can be given again in
 * another year.
 */
export const getAwardPeriod = (
  cadence: AchievementCadence | null,
  earnedOn: string,
): { awardYear: number; awardPeriod: number } => ({
  awardYear: dayjs(earnedOn).year(),
  awardPeriod: periodOf(cadence, earnedOn),
});
