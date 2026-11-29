import type { Instrumentation } from "next";

const VALID_CHANNELS = new Set([
  "local",
  "ci",
  "branch",
  "dev",
  "staging",
  "prod",
]);

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { registerObservability, registerLoggerErrorReporter } =
      await import("@acme/observability");
    const { env } = await import("~/env");
    const environment =
      env.F3_CHANNEL && VALID_CHANNELS.has(env.F3_CHANNEL)
        ? env.F3_CHANNEL
        : env.NODE_ENV;
    registerObservability({
      serviceName: "auth",
      environment,
      posthog: { apiKey: process.env.NEXT_PUBLIC_POSTHOG_KEY },
    });
    registerLoggerErrorReporter();
  }
}

// Log uncaught server-side request errors through the app logger (which also
// forwards them to the error tracker via the registered logger bridge). The
// digest matches the Reference shown on the error screen. Report the route
// template, never the resolved path, which can carry ids or tokens.
export const onRequestError: Instrumentation.onRequestError = async (
  err,
  request,
  context,
) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { logError } = await import("~/lib/logging");
  const { flushObservability } = await import("@acme/observability");
  const digest =
    err instanceof Error && "digest" in err ? String(err.digest) : undefined;
  logError(
    "auth.request.unhandled_error",
    {
      digest,
      route: context.routePath,
      routerKind: context.routerKind,
      method: request.method,
    },
    err,
  );
  // The logger bridge reports asynchronously; flush before Cloud Run can reap
  // a scale-to-zero instance.
  await flushObservability();
};
