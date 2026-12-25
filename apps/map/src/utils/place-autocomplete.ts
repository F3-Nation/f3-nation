import posthog from "posthog-js";

import type { PlaceResult } from "@acme/shared/app/types";
import { MAX_PLACES_AUTOCOMPLETE_RADIUS } from "@acme/shared/app/constants";
import { zoomToRadius } from "@acme/shared/app/functions";

import { env } from "~/env";
import { getGoogleApiKey } from "./runtime-config";

// Cache for autocomplete results (key: input+center+zoom, value: results)
const autocompleteCache = new Map<
  string,
  { results: PlaceResult[]; timestamp: number }
>();
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

// Debounce utility - single timer per debounce context
// Use a simple timer variable since we want to debounce ALL autocomplete calls
let autocompleteDebounceTimer: NodeJS.Timeout | null = null;
// 300ms is the industry standard for autocomplete - balances UX and API cost savings
const DEBOUNCE_DELAY = 300; // 300ms debounce

// Without a limit, a lookup Google never answers keeps the search spinner on.
const LOOKUP_TIMEOUT_MS = 10_000;

// Rate limiting: max requests per minute
// Set to 100 to allow ~1.67 req/sec while still preventing abuse
// With 300ms debounce + 5min cache, normal usage rarely exceeds 20-30/min
const RATE_LIMIT = 100; // Max 100 requests per minute
const requestTimestamps: number[] = [];

function checkRateLimit(): boolean {
  const now = Date.now();
  const oneMinuteAgo = now - 60 * 1000;

  // Remove old timestamps
  while (requestTimestamps.length > 0 && requestTimestamps[0]! < oneMinuteAgo) {
    requestTimestamps.shift();
  }

  if (requestTimestamps.length >= RATE_LIMIT) {
    console.warn("[Places Autocomplete] Rate limit exceeded. Please wait.");
    return false;
  }

  requestTimestamps.push(now);
  return true;
}

// One report per cause per minute is enough to see an outage, and keeps a
// visitor who types through one from flooding error tracking.
const REPORT_INTERVAL_MS = 60_000;
const lastReported = new Map<string, number>();
// Failures not reported, per cause, since the last report captured: repeats
// dropped by the rate limit, and reports PostHog didn't capture.
const suppressed = new Map<string, number>();

/**
 * Sends a failed lookup to PostHog, since the visitor sees only cached places
 * or none. Timeouts get their own `event` property, so slow answers can be told
 * apart from errors. Each report carries `places_lookup_suppressed`: how many
 * failures of its cause went unreported since the last one. Failures while the
 * page is hidden or the browser is offline are neither sent nor counted,
 * because they say nothing about Google.
 */
function reportLookupFailure(error: unknown, timedOut: boolean) {
  if (!env.NEXT_PUBLIC_POSTHOG_KEY) return;
  if (document.visibilityState === "hidden" || !navigator.onLine) return;

  // A JSON parse error can quote the answer, which may hold an address, and
  // would make each bad answer look like a new cause.
  const reported =
    error instanceof SyntaxError
      ? new SyntaxError("Places Autocomplete API answer is not valid JSON")
      : error;
  const cause = String(reported);
  // Monotonic, so a system-clock change can't stretch or shorten the minute.
  const now = performance.now();
  if (now - (lastReported.get(cause) ?? -Infinity) < REPORT_INTERVAL_MS) {
    suppressed.set(cause, (suppressed.get(cause) ?? 0) + 1);
    return;
  }
  lastReported.set(cause, now);
  const dropped = suppressed.get(cause) ?? 0;

  let captured = false;
  try {
    captured =
      posthog.captureException(reported, {
        event: timedOut
          ? "map.places_lookup.timed_out"
          : "map.places_lookup.failed",
        places_lookup_suppressed: dropped,
      }) !== undefined;
  } catch {
    // Reporting must never stop the search from getting an answer.
  }
  // captureException returns undefined when PostHog captured nothing.
  if (captured) suppressed.delete(cause);
  else suppressed.set(cause, dropped + 1);
}

async function placesAutocomplete({
  input,
  center,
  zoom,
}: {
  input: string;
  center: { lat: number; lng: number };
  zoom: number;
}): Promise<PlaceResult[]> {
  // Check cache first
  const cacheKey = `${input.toLowerCase().trim()}_${center.lat}_${center.lng}_${zoom}`;
  const cached = autocompleteCache.get(cacheKey);

  const googleApiKey = getGoogleApiKey();
  if (!googleApiKey) {
    return cached?.results ?? [];
  }
  if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
    return cached.results;
  }

  // Check rate limit
  if (!checkRateLimit()) {
    // Return cached result even if expired, or empty array
    return cached?.results ?? [];
  }

  const radius = zoomToRadius(zoom);
  const locationBias =
    radius >= MAX_PLACES_AUTOCOMPLETE_RADIUS
      ? // Search in US
        // ? { circle: { center: { latitude: 39.5, longitude: -98.3 }, radius: 500000, }, }
        undefined // use default ipbias
      : {
          circle: {
            center: { latitude: center.lat, longitude: center.lng },
            radius,
          },
        };

  let timeout: AbortSignal | undefined;
  try {
    // Throws in a browser without AbortSignal.timeout; the search still has to
    // get an answer, or its spinner never stops.
    timeout = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
    const response = await fetch(
      `https://places.googleapis.com/v1/places:autocomplete`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": googleApiKey,
        },
        body: JSON.stringify({ input, locationBias }),
        signal: timeout,
      },
    );

    if (!response.ok) {
      throw new Error(`Places Autocomplete API error: ${response.status}`);
    }

    // The API omits `suggestions` when nothing matches.
    const results =
      ((await response.json()) as { suggestions?: PlaceResult[] })
        .suggestions ?? [];

    // Cache the results
    autocompleteCache.set(cacheKey, {
      results,
      timestamp: Date.now(),
    });

    // Clean up old cache entries (keep only last 100)
    if (autocompleteCache.size > 100) {
      const entries = Array.from(autocompleteCache.entries());
      entries
        .sort((a, b) => b[1].timestamp - a[1].timestamp)
        .slice(100)
        .forEach(([key]) => autocompleteCache.delete(key));
    }

    return results;
  } catch (error) {
    // The signal, not the error's name: Safari throws AbortError on a timeout.
    reportLookupFailure(error, timeout?.aborted ?? false);
    // Return cached result on error if available
    return cached?.results ?? [];
  }
}

/**
 * Debounced version of placesAutocomplete
 * Use this in components to reduce API calls
 *
 * Properly debounces by canceling previous timer when called again
 * Returns a cleanup function to cancel pending requests
 */
export function debouncedPlacesAutocomplete(
  input: string,
  center: { lat: number; lng: number },
  zoom: number,
  callback: (results: PlaceResult[]) => void,
): () => void {
  // Clear existing timer if any (this is the key to proper debouncing)
  if (autocompleteDebounceTimer) {
    clearTimeout(autocompleteDebounceTimer);
  }

  // Set new timer - this will be canceled if function is called again before delay
  autocompleteDebounceTimer = setTimeout(() => {
    autocompleteDebounceTimer = null;
    void placesAutocomplete({ input, center, zoom }).then(callback);
  }, DEBOUNCE_DELAY);

  // Return cleanup function
  return () => {
    if (autocompleteDebounceTimer) {
      clearTimeout(autocompleteDebounceTimer);
      autocompleteDebounceTimer = null;
    }
  };
}
