import type { CaptureResult } from "posthog-js";

import { API_UNAVAILABLE_MESSAGE } from "~/orpc/api-unavailable";

/** One report per cause per minute is enough to see an outage. */
const REPORT_INTERVAL_MS = 60_000;

interface ExceptionEntry {
  type?: unknown;
  value?: unknown;
}

/**
 * A PostHog `before_send` hook that thins out "Could not reach the F3 Nation
 * API" exceptions. Every failed request throws one, so a single phone losing
 * its connection sent hundreds in a minute, and each burst posted an "Issue
 * spiking" alert to #prod-alerts although the API was up.
 *
 * It drops these reports while the page is hidden (iOS cancels requests from
 * a backgrounded tab, issue #1480) or the browser reports being offline, and
 * otherwise sends at most one per cause (`TypeError: Load failed`,
 * `TimeoutError`, ...) per minute. A real outage still reaches PostHog from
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
