import posthog from "posthog-js";

import { env } from "~/env";

/**
 * Queries whose failure is already reported. A retry of a failed query produces
 * a fresh `Error` each time, so the error object can't be the dedupe key: a
 * banner that retries on a timer would report every failed attempt. The key
 * names the query instead, and is released by `clearQueryErrorReport` when the
 * query succeeds, so a later outage is reported again.
 */
const reportedQueries = new Set<string>();

/**
 * Captures the error of a query that opts out of the app-wide `throwOnError`
 * (see `~/orpc/query-client`). Skipping the throw also skips `global-error.tsx`,
 * which is where the exception would otherwise be captured, so the caller
 * reports it here. Call it from an effect, with a stable `event` name so triage
 * queries carry over.
 *
 * Reports once per query until `clearQueryErrorReport` is called for it. Every
 * caller of a query shares one cache entry, so they all pass the same
 * `queryKey`. It defaults to `event`, which is enough when the event name
 * belongs to a single query; pass the query's own key when one event name
 * covers queries with different inputs.
 *
 * A missing error is not a recovery: a refetch of a query that never had data
 * resets it to pending and clears its error until it settles, so only a success
 * releases the key.
 */
export function reportQueryError(
  error: Error | null | undefined,
  event: string,
  queryKey: string = event,
): void {
  if (!error || reportedQueries.has(queryKey)) return;
  // Gate on the env flag — the same stable signal instrumentation-client.ts
  // uses to decide whether to init posthog-js at all.
  if (!env.NEXT_PUBLIC_POSTHOG_KEY) return;
  // A query that opts out of the throw exists so its failure can't take down
  // the map. A throw from captureException itself — ingest host blocked by an
  // ad-blocker or privacy list — would do exactly that, from inside an
  // effect, turning a degraded decoration into a broken page. Same reasoning
  // and same shape as global-error.tsx's guard.
  try {
    // PostHog takes flat properties rather than Sentry's `tags` bag.
    const captured = posthog.captureException(error, { event });
    // Only a capture accepted by posthog-js uses up the report: if
    // captureException throws or returns undefined (for example under
    // client-side rate limiting), the next failed retry gets to try again.
    if (captured !== undefined) {
      reportedQueries.add(queryKey);
    }
  } catch {
    // Swallowed deliberately, and without a console.error: unlike the
    // reporter's own failure paths (docs/OBSERVABILITY_PLAN.md §6), this is
    // ordinary app code with a working logger available — but it runs in the
    // browser where @acme/logger (pino) does not. Dropping one decoration's
    // error report is the right trade against breaking the map.
  }
}

/**
 * Marks a query as recovered, so its next failure is reported. Call it from an
 * effect when the query succeeds, with the same `queryKey` passed to
 * `reportQueryError`.
 */
export function clearQueryErrorReport(queryKey: string): void {
  reportedQueries.delete(queryKey);
}
