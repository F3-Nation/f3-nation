import type { Instrumentation } from "next";

/**
 * Validate config when the server boots, not on the first request. Cloud Run's
 * default startup probe only checks that the port is open, so a revision with a
 * missing or malformed env var would otherwise go live and serve 500s. Exiting
 * fails the revision instead, and the previous one keeps serving.
 *
 * Then start server error reporting (PostHog error tracking through
 * @acme/observability). Without a key, reporting is a silent no-op.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { validateEnvOrExit } = await import("./instrumentation-node");
  const env = await validateEnvOrExit();
  if (!env) return;
  const { registerObservability, registerLoggerErrorReporter } =
    await import("@acme/observability");
  registerObservability({
    serviceName: "region-pages",
    environment: env.F3_CHANNEL,
    posthog: { apiKey: env.NEXT_PUBLIC_POSTHOG_KEY },
  });
  registerLoggerErrorReporter();
}

// Log uncaught server-side request errors through the app logger, which also
// forwards them to the error tracker through the logger bridge registered
// above. The digest matches the one Next sends to the error page. Report the
// route template, never the resolved path, which can carry ids or tokens.
export const onRequestError: Instrumentation.onRequestError = async (
  err,
  request,
  context,
) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { logError } = await import("./lib/logging");
  const { flushObservability } = await import("@acme/observability");
  const digest =
    err instanceof Error && "digest" in err ? String(err.digest) : undefined;
  logError(
    "region_pages.request.unhandled_error",
    {
      digest,
      route: context.routePath,
      routerKind: context.routerKind,
      method: request.method,
    },
    err,
  );
  // The logger bridge reports asynchronously; flushing (bounded) gives the
  // report its best chance to leave the instance. Next doesn't hold the
  // response open for this hook, and ISR revalidation errors fire after the
  // response is sent, so delivery before Cloud Run idles the instance is
  // likely, not guaranteed.
  await flushObservability();
};
