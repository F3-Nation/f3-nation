import type { env as Env } from "./env";

/**
 * Node-only half of `register()` (see instrumentation.ts). Kept in its own
 * module so the Edge build never sees `process.exit`.
 *
 * Returns the validated env, or `undefined` after exiting. A startup failure
 * is reported to Cloud Logging only, not PostHog: error reporting is
 * configured from this env, which can't be trusted yet, and a revision that
 * fails to start also fails its deploy. The Cloud Monitoring backstop (#1884)
 * alerts on it.
 */
export async function validateEnvOrExit(): Promise<typeof Env | undefined> {
  try {
    const { env } = await import("./env");
    return env;
  } catch (err) {
    const { logFatal } = await import("./lib/logging");
    logFatal("region_pages.startup.invalid_env", {}, err);
    process.exit(1);
  }
}
