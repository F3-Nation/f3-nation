// This file configures the initialization of PostHog on the client (error
// tracking + product analytics). It runs whenever a user loads a page in
// their browser. Everything is a silent no-op when no key is configured.
// https://posthog.com/docs/libraries/next-js

import posthog from "posthog-js";

import { env } from "~/env";
import { createApiUnavailableReportFilter } from "~/lib/api-unavailable-reports";
import { withoutHoverText } from "~/lib/hover-text-scrubber";

// map has no client-exposed channel env var (the channel lives server-side as
// F3_CHANNEL), so derive it from the hostname — the same approach the removed
// Sentry config used — mapped onto the F3_CHANNEL vocabulary.
function environmentFromHostname(hostname: string): string {
  if (hostname === "map.f3nation.com") return "prod";
  if (hostname.includes("staging")) return "staging";
  if (hostname === "localhost" || hostname === "127.0.0.1") return "local";
  return "dev";
}

if (env.NEXT_PUBLIC_POSTHOG_KEY) {
  const filterApiUnavailable = createApiUnavailableReportFilter();
  posthog.init(env.NEXT_PUBLIC_POSTHOG_KEY, {
    api_host: "https://paduebce.f3nation.com",
    // The proxy doesn't serve the PostHog app, which the toolbar signs in to.
    ui_host: "https://us.posthog.com",
    // This host shares .f3nation.com with the login cookies. sendBeacon would
    // send them to PostHog's proxy; fetch does not.
    disable_beacon: true,

    // PostHog's current recommended Next.js setup. Without this, capture_pageview
    // falls back to its legacy default (true), which only fires a pageview on
    // the initial page load — for the map's heavily-navigated in-app routing,
    // every subsequent client-side transition would produce no pageview event
    // at all. The defaults preset switches capture_pageview to "history_change",
    // which correctly fires on client-side navigations too.
    defaults: "2026-08-30",
    // The preset otherwise sends a person event on every localhost page load.
    internal_or_test_user_hostname: null,

    // Error tracking: autocapture unhandled exceptions / unhandled promise
    // rejections as $exception events.
    capture_exceptions: true,
    // One phone losing its connection can throw hundreds of "Could not reach
    // the F3 Nation API" errors a minute; send at most one per cause per
    // minute, and none while the page is hidden or offline.
    // Click events also lose their hover text, which can hold an address.
    before_send: (event) => filterApiUnavailable(withoutHoverText(event)),

    // Privacy: never send raw on-page text with autocaptured events.
    mask_all_text: true,

    // Session recording is opt-in via env flag — previews/sandbox must never
    // record. When enabled, inputs stay masked (the update-request form
    // carries names and emails). `mask_all_text` above only governs
    // autocapture — replay has its own separate masking config, so
    // maskTextSelector is required too or rendered page text would be
    // stored unmasked in the recording (this app's old Sentry replay config
    // had maskAllText: true; this restores that same coverage under PostHog).
    disable_session_recording:
      env.NEXT_PUBLIC_POSTHOG_SESSION_RECORDING !== "true",
    session_recording: {
      maskAllInputs: true,
      maskTextSelector: "*",
      // Hover text repeats on-page text, and maskTextSelector skips attributes.
      maskAttributeFn: (name, value) => (name === "title" ? "*" : value),
    },
  });

  // Tag every client-side event (incl. autocaptured $exception) with the
  // deployment channel, mirroring the server pipeline's canonical
  // `environment` property — without it, errors from prod and previews are
  // indistinguishable in PostHog (the removed Sentry config tagged this too).
  posthog.register({
    // `app` splits the shared project per app; admin/auth/me/homepage set it
    // too (packages/observability/src/browser.ts).
    app: "map",
    environment: environmentFromHostname(window.location.hostname),
  });
}
