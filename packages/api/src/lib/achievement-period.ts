import dayjs from "dayjs";
import isoWeek from "dayjs/plugin/isoWeek";

import type { AchievementCadence } from "@acme/shared/app/enums";

dayjs.extend(isoWeek);

/**
 * Stored as the period of an award whose achievement has no cadence, and as
 * both the year and the period of a lifetime award.
 */
const NO_PERIOD = -1;

const yearOf = (
  cadence: AchievementCadence | null,
  earnedOn: string,
): number => {
  const date = dayjs(earnedOn);
  if (cadence === "lifetime") return NO_PERIOD;
  return cadence === "weekly" ? date.isoWeekYear() : date.year();
};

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
      return 1;
    case "lifetime":
    case null:
      return NO_PERIOD;
  }
};

/**
 * The year and period an award counts toward, from a date inside the period
 * (YYYY-MM-DD). A weekly award uses the ISO year with the ISO week, so a week
 * that crosses New Year is one period: 2025-12-29 and 2026-01-04 are both 2026
 * week 1. A lifetime award has one key whatever the date, so a user can hold it
 * once. Both values are part of the award's key, so changing how they are
 * computed would let a user be given an award they already hold for the same
 * period. `apps/slackbot/scripts/award_achievements.py` computes the same key
 * for automatic awards: change both together, or an award given one way stops
 * blocking the other.
 * `apps/analytics/analytics/achievements.py` counts over the same periods, so a
 * change to where one starts or ends must be made there too.
 */
export const getAwardPeriod = (
  cadence: AchievementCadence | null,
  earnedOn: string,
): { awardYear: number; awardPeriod: number } => ({
  awardYear: yearOf(cadence, earnedOn),
  awardPeriod: periodOf(cadence, earnedOn),
});
