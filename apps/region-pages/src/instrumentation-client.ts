// Browser error reporting (PostHog error tracking only, no analytics). Runs
// when a page loads; a silent no-op without a key. See
// packages/observability/src/browser.ts.
// Reads process.env directly, not @/env, like the other apps: importing @/env
// validates its client schema in the browser, which would throw on every page
// once a required or refined NEXT_PUBLIC_* value is added. Next inlines this
// reference at build time.
import { initErrorReporting } from "@acme/observability/browser";

initErrorReporting({
  key: process.env.NEXT_PUBLIC_POSTHOG_KEY,
  app: "region-pages",
});
