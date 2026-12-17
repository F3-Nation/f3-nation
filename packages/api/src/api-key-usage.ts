import { ORPCError } from "@orpc/server";

import { logInfo } from "./logger";

/**
 * One line per API-key call. Values stay out of the log: only the key id,
 * the procedure path, the names of the top-level input fields, and the
 * status. The middleware sees raw client input, before the route schema, so
 * a caller can send any keys, and a key can itself be personal data (an
 * email address used as a field name). Only names the route's input schema
 * declares are logged. Any other key adds to `parameterCount` and is never
 * named. A logging failure must not change the response.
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
  inputSchema,
  status,
}: {
  session: { apiKey?: { id: number } | null } | null;
  path: readonly string[];
  input: unknown;
  inputSchema: unknown;
  status: number;
}): void {
  const apiKeyId = session?.apiKey?.id;
  if (apiKeyId == null) return;

  try {
    const { parameterNames: names, parameterCount } = parameterNames(
      input,
      declaredFieldNames(inputSchema),
    );
    logInfo("api.auth.api_key_usage", {
      apiKeyId,
      procedure: path.join("."),
      parameterNames: names,
      parameterCount,
      status,
    });
  } catch {
    // Logging is best-effort. A broken stdout must not fail the request.
  }
}

export function parameterNames(
  input: unknown,
  declared: ReadonlySet<string>,
): {
  parameterNames: string[];
  parameterCount: number;
} {
  if (input == null || typeof input !== "object" || Array.isArray(input)) {
    return { parameterNames: [], parameterCount: 0 };
  }
  const keys = Object.keys(input);
  return {
    parameterNames: keys.filter((name) => declared.has(name)).sort(),
    parameterCount: keys.length,
  };
}

/** The parts of a Zod schema definition that lead to its top-level fields. */
interface SchemaDef {
  type?: unknown;
  shape?: unknown;
  innerType?: unknown;
  in?: unknown;
  out?: unknown;
  options?: unknown;
  left?: unknown;
  right?: unknown;
  getter?: unknown;
}

// A lazy schema can refer to itself, so the walk stops after this many wrappers.
const MAX_SCHEMA_DEPTH = 8;

const declaredNamesBySchema = new WeakMap<object, ReadonlySet<string>>();

/**
 * The top-level field names a Zod input schema declares, read through its
 * wrappers (optional, default, refine, transform, union, intersection, lazy).
 * A schema with no fixed fields, such as a record, or one this cannot read,
 * declares none, so none of its keys are logged.
 */
export function declaredFieldNames(schema: unknown): ReadonlySet<string> {
  if (schema == null || typeof schema !== "object") return new Set();
  let names = declaredNamesBySchema.get(schema);
  if (!names) {
    const found = new Set<string>();
    collectFieldNames(schema, found, 0);
    names = found;
    declaredNamesBySchema.set(schema, names);
  }
  return names;
}

function schemaDef(schema: unknown): SchemaDef | undefined {
  if (schema == null || typeof schema !== "object") return undefined;
  const def = (schema as { _zod?: { def?: unknown } })._zod?.def;
  return def != null && typeof def === "object" ? def : undefined;
}

function collectFieldNames(
  schema: unknown,
  into: Set<string>,
  depth: number,
): void {
  const def = schemaDef(schema);
  if (!def || depth > MAX_SCHEMA_DEPTH) return;
  const next = (inner: unknown) => collectFieldNames(inner, into, depth + 1);

  if (def.type === "object") {
    if (def.shape != null && typeof def.shape === "object") {
      for (const name of Object.keys(def.shape)) into.add(name);
    }
    return;
  }
  if (def.type === "pipe") {
    next(def.in);
    next(def.out);
    return;
  }
  if (def.type === "union") {
    if (Array.isArray(def.options)) def.options.forEach(next);
    return;
  }
  if (def.type === "intersection") {
    next(def.left);
    next(def.right);
    return;
  }
  if (def.type === "lazy") {
    if (typeof def.getter === "function") next((def.getter as () => unknown)());
    return;
  }
  // Optional, nullable, default, readonly and the like wrap one inner schema.
  next(def.innerType);
}

export function statusFromError(err: unknown): number {
  if (err instanceof ORPCError) return err.status;
  return 500;
}
