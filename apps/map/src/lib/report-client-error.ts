import posthog from "posthog-js";

import { env } from "~/env";

export function reportClientError(
  ...args: Parameters<typeof posthog.captureException>
) {
  // Gate on the env flag (the same stable signal instrumentation-client.ts
  // uses to decide whether to init), not posthog.__loaded — that's an
  // internal SDK flag, not a documented readiness contract, and can be
  // false/undefined during early app startup, dropping early error reports.
  if (!env.NEXT_PUBLIC_POSTHOG_KEY) return;
  // Callers are error boundaries, the last stop for this error, so a throw
  // from reporting it must not escape. posthog-js catches its own errors in
  // captureException, so this guard is only a precaution. A blocked ingest
  // host does not throw here: events are sent later, in batches.
  try {
    posthog.captureException(...args);
  } catch (reportErr) {
    // console.error, not logError: @acme/logger is pino and does not run
    // in the browser, so there is no approved alternative here. Swallowing
    // instead would hide a throw that escapes posthog-js. A documented
    // exception to AGENTS.md's no-console rule — see
    // docs/OBSERVABILITY_PLAN.md §6.
    console.error("posthog.capture_exception_failed", reportErr);
  }
}
