/**
 * The message of the error `~/orpc/client` throws when the browser couldn't
 * reach the API at all: a failed connection, a timeout or a dropped download.
 * `~/lib/api-unavailable-reports` matches on it to throttle those reports.
 */
export const API_UNAVAILABLE_MESSAGE = "Could not reach the F3 Nation API";
