import type { CaptureResult } from "posthog-js";

import { API_UNAVAILABLE_MESSAGE } from "~/orpc/api-unavailable";

/** One report per cause per minute is enough to see an outage. */
const REPORT_INTERVAL_MS = 60_000;

interface ExceptionEntry {
  type?: unknown;
  value?: unknown;
}

/**
 * A PostHog `before_send` hook that limits repeated "Could not reach the F3
 * Nation API" exceptions from one page, so one visitor's failing connection
 * doesn't look like an API outage in error tracking. Every request that can't
 * reach the API at all (failed connection, timeout, dropped download) throws
 * one of these.
 *
 * It drops them while the page is hidden (a backgrounded tab, especially on
 * mobile, can be suspended and its requests fail) or the browser reports
 * being offline, since those failures say nothing about the API, and
 * otherwise sends at most one per cause (`TypeError: Load failed`,
 * `TimeoutError`, ...) per minute. Each report it sends carries
 * `api_unavailable_suppressed`: how many repeats of that cause it dropped
 * since the last one. Over a page's lifetime, its reports plus this property
 * are a lower bound on the failures it counted: repeats after its last report
 * are never sent, and a report can carry repeats from an earlier outage. It
 * only sees exceptions something captures (autocapture, `reportClientError`,
 * `reportQueryError`); a query that only logs to the console never reaches
 * PostHog, with or without this filter. Other events pass through unchanged,
 * and nothing here changes what the user sees or how queries retry.
 */
export function createApiUnavailableReportFilter({
  // Monotonic, so a system-clock change can't stretch or shorten the minute.
  now = () => performance.now(),
}: { now?: () => number } = {}) {
  const lastSent = new Map<string, number>();
  // Repeats dropped by the rate limit, per cause, since the last report sent.
  // Hidden or offline drops aren't counted: they say nothing about the API.
  const suppressed = new Map<string, number>();

  return (event: CaptureResult | null): CaptureResult | null => {
    if (event?.event !== "$exception") return event;
    const list: unknown = event.properties.$exception_list;
    if (!Array.isArray(list)) return event;
    const [thrown, cause] = list as (ExceptionEntry | undefined)[];
    if (thrown?.value !== API_UNAVAILABLE_MESSAGE) return event;

    if (document.visibilityState === "hidden" || navigator.onLine === false)
      return null;

    const kind = cause ? `${String(cause.type)}: ${String(cause.value)}` : "";
    const at = now();
    const last = lastSent.get(kind);
    if (last !== undefined && at - last < REPORT_INTERVAL_MS) {
      suppressed.set(kind, (suppressed.get(kind) ?? 0) + 1);
      return null;
    }
    lastSent.set(kind, at);
    event.properties.api_unavailable_suppressed = suppressed.get(kind) ?? 0;
    suppressed.delete(kind);
    return event;
  };
}
