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
 * doesn't look like an API outage in error tracking. Every failed request
 * throws one of these.
 *
 * It drops them while the page is hidden (browsers cancel requests from a
 * backgrounded tab) or the browser reports being offline, since those
 * failures say nothing about the API, and otherwise sends at most one per
 * cause (`TypeError: Load failed`, `TimeoutError`, ...) per minute. A real outage still reaches PostHog from
 * every affected visitor. Other events pass through unchanged, and nothing
 * here changes what the user sees or how queries retry.
 */
export function createApiUnavailableReportFilter({
  now = Date.now,
}: { now?: () => number } = {}) {
  const lastSent = new Map<string, number>();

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
    if (last !== undefined && at - last < REPORT_INTERVAL_MS) return null;
    lastSent.set(kind, at);
    return event;
  };
}
