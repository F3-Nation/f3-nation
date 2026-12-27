"use client";

import { useEffect } from "react";

import { isApiUnavailableError } from "@acme/shared/common/api-availability";

import type { RouterOutputs } from "~/orpc/types";
import { orpc, useQuery } from "~/orpc/react";
import { reportQueryError } from "~/utils/report-query-error";

/**
 * The location lookup behind the details panel, the hover card, the mobile
 * card, the edit buttons and the shared-link landing. Every observer of this
 * query goes through here, because any one of them throwing would take the
 * whole map down.
 *
 * Opts out of the app-wide `throwOnError` (see `~/orpc/query-client`) so a
 * failed lookup, such as a 429, can't throw into the error boundary
 * (`app/error.tsx`, or `global-error.tsx` for the modal) and replace the map.
 * Callers handle a failure with their own fallback. Skipping the throw also
 * skips the boundary's exception capture, so the failure is reported here,
 * once per error object however many observers share it.
 *
 * Reports only what the app-wide rule would have thrown: not a failed refresh
 * behind data that is still on screen, and not an API outage, which
 * `<ApiOutageBanner />` already explains and retries.
 */
export function useLocationWorkout({
  locationId,
  enabled,
}: {
  locationId: number;
  enabled: boolean;
}) {
  const query = useQuery(
    orpc.map.location.locationWorkout.queryOptions({
      input: { locationId },
      enabled,
      throwOnError: false,
    }),
  );

  const { error } = query;
  const hasData = query.data !== undefined;
  useEffect(() => {
    if (hasData || isApiUnavailableError(error)) return;
    reportQueryError(error, "map.location_workout.fetch_failed");
  }, [error, hasData]);

  return query;
}

type Location = NonNullable<
  RouterOutputs["map"]["location"]["locationWorkout"]["location"]
>;
type EditTarget = NonNullable<Location["datedSeries"]>[number];

export function editableSeries(
  location:
    { events: EditTarget[]; datedSeries?: EditTarget[] } | null | undefined,
) {
  return location
    ? [...location.events, ...(location.datedSeries ?? [])]
    : undefined;
}
