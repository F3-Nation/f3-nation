/**
 * For each review cycle, set both calendar dates (`YYYY-MM-DD`) and the
 * campaignStart instant (UTC) together.
 *
 * - `thresholdDate`: an active org, location or event is due for review when
 *   it has no review date or one earlier than this date.
 * - `deactivationDate`: the date rows still due for review are to be
 *   deactivated.
 */
export const thresholdDate = "2026-01-01";
export const deactivationDate = "2027-03-01";

/** Inclusive UTC launch instant for counting changes during this review cycle. */
export const campaignStart = "2026-12-19T04:39:19Z";
