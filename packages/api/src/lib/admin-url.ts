import { env } from "@acme/env";

import { logError, logWarn } from "../logger";

const ADMIN_URL_BY_CHANNEL: Partial<
  Record<typeof env.NEXT_PUBLIC_CHANNEL, string>
> = {
  prod: "https://admin.f3nation.com",
  staging: "https://staging.admin.f3nation.com",
};

/**
 * Channels that warn, instead of erroring, when no admin URL is configured.
 * Local dev runs apps/admin and only lacks a configured URL. CI and per-PR
 * previews (`branch`) have no admin deployment. `logError` is bridged to
 * PostHog, so a missing URL on these channels must not be an error.
 */
const CHANNELS_WITHOUT_ADMIN: ReadonlySet<typeof env.NEXT_PUBLIC_CHANNEL> =
  new Set(["local", "ci", "branch"]);

/**
 * Absolute URL of the admin app's requests page, for links in emails.
 *
 * Prefers `NEXT_PUBLIC_ADMIN_URL`, then falls back to the known admin host for
 * the deployment channel. A relative link is useless in an email, so when no
 * absolute URL can be built this returns the bare path and logs an error, or
 * only a warning when no admin URL is configured on local, CI, or preview.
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
