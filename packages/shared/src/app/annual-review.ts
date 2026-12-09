/**
 * Dates for the annual review cycle, as `YYYY-MM-DD`. Each review cycle, a PR
 * moves both dates forward.
 *
 * - `thresholdDate`: an active org, location or event is due for review when
 *   it has no review date or one earlier than this date.
 * - `deactivationDate`: the date rows still due for review are to be
 *   deactivated.
 */
export const thresholdDate = "2026-01-01";
export const deactivationDate = "2027-03-01";
