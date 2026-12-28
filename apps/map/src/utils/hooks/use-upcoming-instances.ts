"use client";

import { useEffect } from "react";
import { orpc, useQuery } from "~/orpc/react";
import {
  clearQueryErrorReport,
  reportQueryError,
} from "~/utils/report-query-error";

const UPCOMING_INSTANCES_FAILED = "map.upcoming_instances.fetch_failed";

const STALE_LIST_MS = 24 * 60 * 60 * 1000;

/**
 * The next date of each non-weekly series, plus the next 30 days of
 * one-offs and weekly schedule changes.
 *
 * Opts out of the app-wide `throwOnError` (see `~/orpc/query-client`) so a
 * failure decorating the map can't replace it with the global error page. Two
 * consequences: a failed fetch looks just like "nothing has changed", so
 * callers must surface `isUnavailable`; and since skipping the throw also
 * skips `global-error.tsx`, the exception capture happens here.
 *
 * A failed first load is reported. A failed refresh, whatever started it,
 * keeps the earlier list in `instances`, so the map lost little, and is
 * reported only if it fails after that list is more than a day old
 * (`STALE_LIST_MS`): a list that old can no longer pass for a recently loaded
 * schedule.
 *
 * Either way the failure is reported once per outage, not once per retry: the
 * report is released only when the query succeeds again.
 */
export function useUpcomingInstances({ enabled }: { enabled?: boolean } = {}) {
  const { data, dataUpdatedAt, isError, isSuccess, error, errorUpdateCount } =
    useQuery(
      orpc.map.location.upcomingInstances.queryOptions({
        input: undefined,
        throwOnError: false,
        enabled,
      }),
    );

  // An empty list is data too: it was loaded, and is still on screen.
  const hasData = data !== undefined;
  useEffect(() => {
    // Checked when the error arrives: each failed fetch is a new `error`.
    if (hasData && Date.now() - dataUpdatedAt <= STALE_LIST_MS) return;
    reportQueryError(error, UPCOMING_INSTANCES_FAILED);
  }, [error, hasData, dataUpdatedAt]);

  useEffect(() => {
    if (isSuccess) clearQueryErrorReport(UPCOMING_INSTANCES_FAILED);
  }, [isSuccess]);

  // Refetching a list that never loaded clears `isError` until the answer
  // arrives. The workout panel shows <ScheduleChangesNotice /> only while this
  // is unavailable, and the notice calls this hook, so its mount can refetch.
  // If that hid the notice, each failure would mount it again and refetch in an
  // endless loop. So a failed list stays unavailable until it loads.
  const isUnavailable = isError || (!hasData && errorUpdateCount > 0);

  return { instances: data, isUnavailable };
}
