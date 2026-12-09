import "server-only";

import type { RouterClient } from "@orpc/server";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";

import type { router } from "@acme/api";
import { Client, Header } from "@acme/shared/common/enums";

import { env } from "@/env";
import { logError } from "@/lib/logging";

type ApiClient = RouterClient<typeof router>;
type RegionsResult = Awaited<ReturnType<ApiClient["regionPages"]["regions"]>>;

const API_TIMEOUT_MS = 15_000;

let client: ApiClient | undefined;

/**
 * Anonymous oRPC client for the public `regionPages.*` endpoints on apps/api.
 * Called only through the data caches in `src/lib/data.ts`, so requests reach
 * the API when a cache entry expires (region pages, the directory and the
 * sitemap share them), not on every page view.
 */
function getApiClient(): ApiClient {
  if (client) return client;
  const url = env.F3_API_BASE_URL;

  if (!url) {
    throw new Error("Missing required environment variable: F3_API_BASE_URL");
  }

  const link = new RPCLink({
    url,
    fetch: async (input, init) => {
      const startedAt = Date.now();
      const endpointPath = new URL(input.url).pathname;
      input.headers.set(Header.Client, Client.F3_REGION_PAGES);
      try {
        const response = await fetch(input, {
          ...init,
          signal: AbortSignal.timeout(API_TIMEOUT_MS),
        });
        if (!response.ok) {
          // Same reason as the catch below: a stale-cache refresh never
          // reaches onRequestError, so a 503 has to be an error here. The
          // response is still returned so oRPC can reject with the status.
          logError("region_pages.api.upstream_http_error", {
            endpointPath,
            status: response.status,
            durationMs: Date.now() - startedAt,
          });
        }
        return response;
      } catch (err) {
        // logError, not logWarn, even though the error is rethrown: on a
        // cache miss the rethrow reaches onRequestError and is reported twice
        // (grouped in PostHog), but when unstable_cache refreshes a stale
        // entry in the background (src/lib/data.ts), Next catches the error,
        // serves the stale data and only console.errors it. This log is then
        // the only report of an API outage.
        logError(
          "region_pages.api.upstream_request_failed",
          { endpointPath, durationMs: Date.now() - startedAt },
          err,
        );
        throw err;
      }
    },
  });

  client = createORPCClient<ApiClient>(link);
  return client;
}

export const fetchRegions = (): Promise<RegionsResult> =>
  getApiClient().regionPages.regions();

export const fetchRegion = (slug: string) =>
  getApiClient().regionPages.region({ slug });
