// What an exception report carries beyond the top-level error: the root
// cause, and redaction of query parameters.
//
// Why the root cause matters: every database query goes through Drizzle,
// which wraps any driver error in a DrizzleQueryError whose message is
// `Failed query: <sql>\nparams: <values>`. The real reason (ECONNREFUSED,
// `sorry, too many clients already`, the pool-wait timeout, …) survives only
// on `.cause`, so a report of the top-level error alone says nothing about
// why the query failed — and an alert matching connection-failure messages
// can never fire.
//
// The redaction helpers live in @acme/logger/redact. The stdout `err`
// serializer redacts the whole cause chain; this report carries only the
// top-level error (bound params redacted) and the root cause (params and
// echoed values redacted).

export {
  redactCauseMessage,
  redactQueryParams,
  redactStack,
} from "@acme/logger/redact";

/**
 * Root-cause attributes. There is no OTel semantic convention for an
 * exception's cause, so these extend the `exception.*` namespace.
 */
export const ATTR_EXCEPTION_CAUSE_TYPE = "exception.cause.type";
export const ATTR_EXCEPTION_CAUSE_MESSAGE = "exception.cause.message";
export const ATTR_EXCEPTION_CAUSE_STACKTRACE = "exception.cause.stacktrace";
/** The cause's machine-readable code (SQLSTATE such as `53300`, `ECONNREFUSED`). */
export const ATTR_EXCEPTION_CAUSE_CODE = "exception.cause.code";
/** Set when a stack was withheld because its redaction couldn't be verified. */
export const ATTR_EXCEPTION_STACKTRACE_DROPPED = "exception.stacktrace_dropped";
export const ATTR_EXCEPTION_CAUSE_STACKTRACE_DROPPED =
  "exception.cause.stacktrace_dropped";

// Deep enough for any real wrapper stack (Drizzle → postgres.js → Node is 2).
const MAX_CAUSE_DEPTH = 10;

/**
 * The innermost error in `error`'s `.cause` chain, or `undefined` when it
 * has no cause. A non-Error cause ends the walk and is wrapped so callers
 * always get a name and message; an AggregateError with an empty message
 * (Node's multi-address connect failure) descends into its first member.
 * Cycle- and depth-bounded.
 */
export function rootCause(error: Error): Error | undefined {
  const seen = new Set<unknown>([error]);
  let root: Error | undefined;
  try {
    let next: unknown = error.cause;
    for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth++) {
      if (next == null || seen.has(next)) break;
      seen.add(next);
      if (!(next instanceof Error)) {
        root = new Error(safeString(next));
        break;
      }
      root = next;
      next =
        next.cause ??
        (next instanceof AggregateError && !next.message
          ? (next.errors as unknown[])[0]
          : undefined);
    }
  } catch {
    // A throwing `cause` getter (or `errors`) must not cost us the report:
    // keep the deepest cause reached so far, or none.
  }
  return root;
}

function safeString(value: unknown): string {
  try {
    return String(value);
  } catch {
    return "[unstringifiable error value]";
  }
}
