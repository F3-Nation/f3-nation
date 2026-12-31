import { env } from "@acme/env";

import { logError, logWarn } from "../logger";

const ADMIN_URL_BY_CHANNEL: Partial<
  Record<typeof env.NEXT_PUBLIC_CHANNEL, string>
> = {
  prod: "https://admin.f3nation.com",
  staging: "https://staging.admin.f3nation.com",
};

/**
 * Channels where a missing admin URL is not worth an error report: local dev
 * and CI, where the URL is optional, and per-PR previews (`branch`), which
 * deploy no admin app. `logError` is bridged to PostHog, so an error here would
 * file an exception on every preview E2E run.
 */
const CHANNELS_WITHOUT_ADMIN: ReadonlySet<typeof env.NEXT_PUBLIC_CHANNEL> =
  new Set(["local", "ci", "branch"]);

/**
 * Base URL of the admin app, with no trailing slash.
 *
 * Prefers `NEXT_PUBLIC_ADMIN_URL`, then falls back to the known admin host for
 * the deployment channel. When there is neither, this returns undefined and
 * logs an error, or only a warning when no admin URL is configured on a channel
 * in `CHANNELS_WITHOUT_ADMIN`.
 */
const getAdminBaseUrl = (): string | undefined => {
  const channel = env.NEXT_PUBLIC_CHANNEL;
  const configured = env.NEXT_PUBLIC_ADMIN_URL?.trim().replace(/\/+$/, "");

  // URL.canParse alone accepts things like "localhost:3002" (scheme "localhost:").
  // A query or fragment would swallow the path a caller appends.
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
  return baseUrl;
};

/**
 * URL of the admin app's requests page, for links in emails. A relative link
 * is useless in an email, so the bare path is only a last resort for when the
 * admin host is unknown.
 */
export const getAdminRequestsUrl = (): string =>
  `${getAdminBaseUrl() ?? ""}/requests`;

/** URL of a person's page in the admin app, or undefined when the admin host is unknown. */
export const getAdminUserUrl = (userId: number): string | undefined => {
  const baseUrl = getAdminBaseUrl();
  return baseUrl && `${baseUrl}/users/${userId}`;
};
