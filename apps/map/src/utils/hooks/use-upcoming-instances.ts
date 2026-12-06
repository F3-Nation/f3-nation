"use client";

import { useEffect } from "react";
import { orpc, useQuery } from "~/orpc/react";
import {
  clearQueryErrorReport,
  reportQueryError,
} from "~/utils/report-query-error";

const UPCOMING_INSTANCES_FAILED = "map.upcoming_instances.fetch_failed";

/**
 * The next 30 days of schedule exceptions — closures, time changes, one-off
 * relocations — shared by every surface that flags them.
 *
 * Opts out of the app-wide `throwOnError` (see `~/orpc/query-client`) so a
 * failure decorating the map can't replace it with the global error page. Two
 * consequences: a failed fetch looks just like "nothing has changed", so
 * callers must surface `isUnavailable`; and since skipping the throw also
 * skips `global-error.tsx`, the exception capture happens here.
 */
export function useUpcomingInstances({ enabled }: { enabled?: boolean } = {}) {
  const { data, isError, isSuccess, error } = useQuery(
    orpc.map.location.upcomingInstances.queryOptions({
      input: undefined,
      throwOnError: false,
      enabled,
    }),
  );

  useEffect(() => {
    reportQueryError(error, UPCOMING_INSTANCES_FAILED);
  }, [error]);

  useEffect(() => {
    if (isSuccess) clearQueryErrorReport(UPCOMING_INSTANCES_FAILED);
  }, [isSuccess]);

  return { instances: data, isUnavailable: isError };
}
