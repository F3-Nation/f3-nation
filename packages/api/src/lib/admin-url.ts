import { env } from "@acme/env";

import { logError, logWarn } from "../logger";

const ADMIN_URL_BY_CHANNEL: Partial<
  Record<typeof env.NEXT_PUBLIC_CHANNEL, string>
> = {
  prod: "https://admin.f3nation.com",
  staging: "https://staging.admin.f3nation.com",
};

/**
 * Channels with no admin deployment of their own: local dev, CI, and per-PR
 * preview environments (`branch`). A missing admin URL is expected there, so
 * it is a warning rather than an error — `logError` is bridged to PostHog, and
 * every preview E2E run would otherwise file an exception (#1718).
 */
const CHANNELS_WITHOUT_ADMIN: ReadonlySet<typeof env.NEXT_PUBLIC_CHANNEL> =
  new Set(["local", "ci", "branch"]);

/**
 * Absolute URL of the admin app's requests page, for links in emails.
 *
 * Prefers `NEXT_PUBLIC_ADMIN_URL`, then falls back to the known admin host for
 * the deployment channel. A relative link is useless in an email, so when no
 * absolute URL can be built this returns the bare path and logs an error, or
 * only a warning on channels that have no admin app to link to.
 */
export const getAdminRequestsUrl = (): string => {
  const channel = env.NEXT_PUBLIC_CHANNEL;
  const configured = env.NEXT_PUBLIC_ADMIN_URL?.trim().replace(/\/+$/, "");

  // URL.canParse alone accepts things like "localhost:3002" (scheme "localhost:").
  // A query or fragment would swallow the appended "/requests" path.
  const isAbsolute =
    !!configured &&
    /^https?:\/\//i.test(configured) &&
    !/[?#]/.test(configured) &&
    URL.canParse(configured);
  if (configured && !isAbsolute) {
    logWarn("api.admin_url.invalid_configured", { channel });
  }

  const baseUrl = isAbsolute ? configured : ADMIN_URL_BY_CHANNEL[channel];
  if (!baseUrl) {
    if (CHANNELS_WITHOUT_ADMIN.has(channel)) {
      logWarn("api.admin_url.unresolved", { channel });
    } else {
      logError("api.admin_url.unresolved", { channel });
    }
  }

  return `${baseUrl ?? ""}/requests`;
};
