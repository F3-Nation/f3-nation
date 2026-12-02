// Redaction of database values from error messages and stacks.
//
// Every query goes through Drizzle, which wraps a failed query in a
// DrizzleQueryError whose message is `Failed query: <sql>\nparams: <values>`
// and which also carries the values on an enumerable `params` field. Postgres
// repeats offending input in its own type and format errors too. Those values
// are user data (emails, names, phone numbers), so neither the stdout log
// (this package's `err` serializer) nor the error tracker
// (@acme/observability) may carry them. Both paths use the functions here so
// there is one implementation.

const PARAMS_MARKER = "\nparams: ";
const REDACTED_VALUE = "[redacted]";
const REDACTED_PARAMS = `${PARAMS_MARKER}${REDACTED_VALUE}`;
const FAILED_QUERY_PREFIX = "Failed query: ";

/**
 * Redact the bound values from a Drizzle `Failed query: …\nparams: …`
 * message. The SQL text is parameterized and safe to keep; the params are
 * raw user data (names, emails, free text) and must not leave the process.
 * Everything after the marker is dropped: params can contain anything,
 * including newlines, so there is no safe way to find where they end.
 * Text without that shape is returned unchanged.
 */
export function redactQueryParams(message: string): string {
  if (!message.startsWith(FAILED_QUERY_PREFIX)) return message;
  const start = message.indexOf(PARAMS_MARKER);
  return start < 0 ? message : message.slice(0, start) + REDACTED_PARAMS;
}

/**
 * Replace the quoted value that starts at `marker` with `[redacted]`.
 * Postgres does not escape a `"` inside the value it echoes back, so the
 * value is taken to run to the LAST `"` in the message (or to the end, if
 * there is no closing quote) rather than to the next one — a value like
 * `a"b@example.com` must not leak its tail. That can over-redact trailing
 * text, which is the safe direction. Linear-time `indexOf`/`lastIndexOf`,
 * no regex.
 */
const redactQuotedAfter = (text: string, marker: string): string => {
  const at = text.indexOf(marker);
  if (at < 0) return text;
  const open = at + marker.length;
  const close = text.lastIndexOf('"');
  return (
    text.slice(0, open) +
    REDACTED_VALUE +
    (close >= open ? text.slice(close) : '"')
  );
};

/**
 * Redact a root-cause message. On top of Drizzle's bound params, Postgres
 * repeats the offending input in its own type and format errors —
 * `invalid input syntax for type uuid: "…"`, `invalid input value for enum
 * …: "…"`, `value "…" is out of range for type integer` — so a quoted value
 * after `: ` or `value ` is replaced. Quoted identifiers elsewhere
 * (`relation "users" does not exist`) are kept: they're schema, not data.
 */
export function redactCauseMessage(message: string): string {
  return redactQuotedAfter(
    redactQuotedAfter(redactQueryParams(message), ': "'),
    'value "',
  );
}

/**
 * The stack with `message`'s params redacted, or `undefined` when that
 * can't be done safely. A stack's header embeds the message verbatim, so
 * the raw message is located exactly and swapped for the redacted one —
 * never by guessing where the params end (a bound value can itself contain
 * a line that looks like `    at …`). If the raw message isn't found in the
 * stack, the stack is dropped rather than risk sending the params.
 */
export function redactStack(
  stack: string | undefined,
  message: string,
  redact: (message: string) => string = redactQueryParams,
): string | undefined {
  if (!stack) return undefined;
  const redacted = redact(message);
  if (redacted === message) return stack;
  const at = stack.indexOf(message);
  if (at < 0) return undefined;
  return stack.slice(0, at) + redacted + stack.slice(at + message.length);
}

// Fields that hold a failed query's bound values: Drizzle's `params`, and
// postgres.js's `parameters`/`args` (enumerable only with its `debug` option).
const VALUE_FIELDS = new Set(["params", "parameters", "args"]);

// Deep enough for any real wrapper stack (oRPC → Drizzle → postgres.js is 2).
const MAX_CAUSE_DEPTH = 10;

const isPostgresError = (error: Error): boolean =>
  error.name === "PostgresError";

/**
 * A copy of `error` that is safe to write to the log: in every error of its
 * `.cause` chain, Drizzle's bound params are redacted from the message and
 * stack and dropped from the `params` field (also postgres.js's `parameters`
 * and `args`). Below a failed query, and in a `PostgresError`, quoted values
 * Postgres echoes back are redacted as well (see `redactCauseMessage`).
 *
 * The SQL text, error names and other fields (SQLSTATE `code`, constraint
 * names) are kept so the log stays useful. Returns `error` itself when
 * nothing in the chain needed redacting, and never mutates the original.
 * A cyclic cause, or one deeper than the bound, is dropped from the copy.
 */
export function redactDatabaseError<T>(error: T): T | Error {
  return error instanceof Error
    ? redactChain(error, false, new Set(), 0)
    : error;
}

function redactChain(
  error: Error,
  belowQuery: boolean,
  seen: Set<unknown>,
  depth: number,
): Error {
  seen.add(error);

  const message = typeof error.message === "string" ? error.message : "";
  const redact =
    belowQuery || isPostgresError(error)
      ? redactCauseMessage
      : redactQueryParams;
  const safeMessage = redact(message);
  const isQuery = message.startsWith(FAILED_QUERY_PREFIX);

  const cause: unknown = error.cause;
  // A cause already visited (a cycle) or past the depth bound is dropped,
  // not passed through: pino appends every cause's message and stack, so a
  // raw one would bring its params back into the log line.
  let safeCause = cause;
  if (cause instanceof Error) {
    safeCause =
      seen.has(cause) || depth + 1 >= MAX_CAUSE_DEPTH
        ? undefined
        : redactChain(cause, belowQuery || isQuery, seen, depth + 1);
  }

  const valueFields = Object.keys(error).filter((key) => VALUE_FIELDS.has(key));
  if (
    safeMessage === message &&
    safeCause === cause &&
    valueFields.length === 0
  ) {
    return error;
  }

  // Keep the prototype so `instanceof` and pino's `type` (the constructor
  // name) still describe the original error.
  const copy = Object.create(Object.getPrototypeOf(error) as object) as Error;
  for (const key of Object.keys(error)) {
    if (key === "cause" || VALUE_FIELDS.has(key)) continue;
    Reflect.set(copy, key, Reflect.get(error, key));
  }
  const hidden = (value: unknown) => ({
    value,
    enumerable: false,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(copy, "message", hidden(safeMessage));
  Object.defineProperty(
    copy,
    "stack",
    hidden(redactStack(error.stack, message, redact)),
  );
  if (cause !== undefined) {
    Object.defineProperty(copy, "cause", hidden(safeCause));
  }
  return copy;
}
