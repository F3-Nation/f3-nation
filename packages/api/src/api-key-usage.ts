import { ORPCError } from "@orpc/server";

import { logInfo } from "./logger";

/**
 * One line per API-key call. Values stay out of the log: only the key id,
 * the procedure path, the names of the top-level input fields, and the
 * status. A logging failure must not change the response.
 *
 * Volume for the last 7 days (Cloud Logging keeps these 30 days):
 *
 * gcloud logging read \
 *   'resource.type="cloud_run_revision" AND resource.labels.service_name="f3-api" AND jsonPayload.event="api.auth.api_key_usage"' \
 *   --project=f3-api-app --freshness=7d --format='value(jsonPayload.apiKeyId,jsonPayload.procedure,jsonPayload.status)'
 */
export function recordApiKeyUsage({
  session,
  path,
  input,
  status,
}: {
  session: { apiKey?: { id: number } | null } | null;
  path: readonly string[];
  input: unknown;
  status: number;
}): void {
  const apiKeyId = session?.apiKey?.id;
  if (apiKeyId == null) return;

  try {
    logInfo("api.auth.api_key_usage", {
      apiKeyId,
      procedure: path.join("."),
      parameterNames: parameterNames(input),
      status,
    });
  } catch {
    // Logging is best-effort. A broken stdout must not fail the request.
  }
}

export function parameterNames(input: unknown): string[] {
  if (input == null || typeof input !== "object" || Array.isArray(input)) {
    return [];
  }
  return Object.keys(input).sort();
}

export function statusFromError(err: unknown): number {
  if (err instanceof ORPCError) return err.status;
  return 500;
}
