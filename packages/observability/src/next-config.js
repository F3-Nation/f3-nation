// @ts-check
// Shared Next.js configuration wrapper for PostHog source map uploads.
//
// Plain JS (with JSDoc types) on purpose: `next.config.js` in apps/map,
// apps/admin and apps/auth is loaded by Node before any TypeScript tooling
// runs, so it cannot import a `.ts` workspace package.

import { withPostHogConfig } from "@posthog/nextjs-config";

const DEFAULT_POSTHOG_HOST = "https://us.posthog.com";

/**
 * @typedef {object} PostHogSourceMapOptions
 * @property {string} releaseName
 *   Stable PostHog release name for this app (e.g. `"f3-map"`).
 * @property {string} [host]
 *   PostHog API host for symbol-set uploads. Defaults to `"https://us.posthog.com"`.
 * @property {Record<string, string | undefined>} [env]
 *   Environment map to read build-time vars from. Defaults to `process.env`.
 */

/**
 * Wraps a Next.js config to upload client and server source maps to PostHog
 * when build-time credentials are present, and leaves keyless builds untouched.
 *
 * @template {Record<string, unknown>} T
 * @param {T} nextConfig
 * @param {PostHogSourceMapOptions} options
 * @returns {T}
 */
export function withPostHogSourceMaps(nextConfig, options) {
  const env = options.env ?? process.env;
  const personalApiKey = env.POSTHOG_PERSONAL_API_KEY?.trim();
  const projectId = env.POSTHOG_PROJECT_ID?.trim();

  if (!personalApiKey && !projectId) {
    return nextConfig;
  }

  if (!personalApiKey || !projectId) {
    const missing = personalApiKey
      ? "POSTHOG_PROJECT_ID"
      : "POSTHOG_PERSONAL_API_KEY";
    const present = personalApiKey
      ? "POSTHOG_PERSONAL_API_KEY"
      : "POSTHOG_PROJECT_ID";
    throw new Error(
      `PostHog source map upload is partially configured: ${present} is set, but ${missing} is missing.`,
    );
  }

  const releaseVersion = env.RELEASE_VERSION?.trim();

  return /** @type {T} */ (
    /** @type {unknown} */ (
      withPostHogConfig(/** @type {never} */ (nextConfig), {
        personalApiKey,
        projectId,
        host: options.host ?? DEFAULT_POSTHOG_HOST,
        sourcemaps: {
          enabled: true,
          releaseName: options.releaseName,
          ...(releaseVersion ? { releaseVersion } : {}),
          deleteAfterUpload: true,
          failOnError: true,
        },
      })
    )
  );
}
