"use client";

import { useEffect } from "react";
import { orpc, useQuery } from "~/orpc/react";
import { reportQueryError } from "~/utils/report-query-error";

/**
 * The next 30 days of schedule exceptions — closures, time changes, one-off
 * relocations — shared by every surface that flags them.
 *
 * Opts out of the app-wide `throwOnError` (see `~/orpc/query-client`) so a
 * failure decorating the map can't replace it with the global error page. Two
 * consequences: a failed fetch looks just like "nothing has changed", so
 * callers must surface `isUnavailable`; and since skipping the throw also
 * skips `global-error.tsx`, the exception capture happens here.
 *
 * Only a failed first load is reported. A failed refresh keeps the earlier
 * list in `instances`, so the map lost nothing, and is not reported. That
 * covers every refresh trigger: window focus, reconnect, and the outage
 * banner's 30-second retries (`~/app/_components/api-outage-banner`). In
 * PostHog nearly all failed refreshes came from desktop tabs idle for 30
 * minutes or more, with no clicks afterwards: most likely a computer waking
 * before its network is back (#1720).
 */
export function useUpcomingInstances({ enabled }: { enabled?: boolean } = {}) {
  const { data, isError, error } = useQuery(
    orpc.map.location.upcomingInstances.queryOptions({
      input: undefined,
      throwOnError: false,
      enabled,
    }),
  );

  // An empty list is data too: it was loaded, and is still on screen.
  const hasData = data !== undefined;
  useEffect(() => {
    if (hasData) return;
    reportQueryError(error, "map.upcoming_instances.fetch_failed");
  }, [error, hasData]);

  return { instances: data, isUnavailable: isError };
}
