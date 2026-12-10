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
 * The failed query may sit partway through the message (a wrapper that
 * prefixed its own text); text before it is kept. Text without that shape
 * is returned unchanged.
 */
export function redactQueryParams(message: string): string {
  const query = message.indexOf(FAILED_QUERY_PREFIX);
  if (query < 0) return message;
  const start = message.indexOf(PARAMS_MARKER, query);
  return start < 0 ? message : message.slice(0, start) + REDACTED_PARAMS;
}

const FAILING_ROW = "Failing row contains ";
const KEY_PREFIX = "Key (";
const KEY_VALUES = ")=(";
// What Postgres writes after a key's values; kept because it names the table.
const KEY_SUFFIXES = [") already exists.", ") is not present in table "];

/**
 * Redact the values from a Postgres error `detail`. It echoes the row or key
 * that failed: `Failing row contains (12, null, bob@x.com).` for not-null and
 * check violations, `Key (email)=(bob@x.com) already exists.` for unique
 * violations, `Key (org_id)=(7) is not present in table "orgs".` for foreign
 * keys. Column, table and constraint names are kept; values become
 * `[redacted]`. A detail in any other shape is redacted whole, since there's
 * no telling what it repeats.
 */
export function redactDetail(detail: string): string {
  if (detail.startsWith(FAILING_ROW)) return `${FAILING_ROW}${REDACTED_VALUE}`;
  const values = detail.indexOf(KEY_VALUES);
  if (!detail.startsWith(KEY_PREFIX) || values < 0) return REDACTED_VALUE;
  const head = detail.slice(0, values + 2);
  // Postgres writes one suffix, at the end. A value can contain the other
  // suffix's text, so the match furthest to the right is the real one.
  let end = -1;
  for (const suffix of KEY_SUFFIXES) {
    const at = detail.lastIndexOf(suffix);
    if (at > end) end = at;
  }
  if (end > values) return `${head}${REDACTED_VALUE}${detail.slice(end + 1)}`;
  return `${head}${REDACTED_VALUE}`;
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

const SQLSTATE = /^[0-9A-Z]{5}$/;

/**
 * pino's test for what it serializes as an error, causes and aggregate
 * members included: anything with a string `message`, Error or not.
 */
interface ErrorLike {
  message: string;
  stack?: unknown;
  cause?: unknown;
  errors?: unknown;
  name?: unknown;
  code?: unknown;
  detail?: unknown;
}

const isErrorLike = (value: unknown): value is ErrorLike =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { message?: unknown }).message === "string";

// A record pino will copy field by field. Class instances (errors, dates)
// are not records: their own redaction, or leaving them untouched, is enough.
const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as object | null;
  return proto === Object.prototype || proto === null;
};

// A driver error: postgres.js names its errors PostgresError; other drivers
// are recognised by a SQLSTATE `code`.
const isDatabaseError = (error: ErrorLike): boolean =>
  error.name === "PostgresError" ||
  (typeof error.code === "string" && SQLSTATE.test(error.code));

/**
 * A copy of `error` that is safe to write to the log. In every error of its
 * `.cause` chain (a function `cause` is called first, and dropped if that
 * call throws; the copy gets its own `cause` so a prototype method is not
 * called again while the line is written), every member of an AggregateError's
 * `errors` (a non-array `errors` value too), and every other property that
 * holds an error, including one level into an array or plain object, Error
 * or merely error-like (`{ message, stack }`):
 *
 * - Drizzle's bound params are redacted from the message and stack, wherever
 *   the `Failed query: …` sits in the message, and the `params` field is
 *   dropped (also postgres.js's `parameters` and `args`);
 * - below a failed query, and in a driver error, quoted values Postgres
 *   echoes back are redacted (see `redactCauseMessage`) and so is the
 *   values part of `detail` (see `redactDetail`).
 *
 * The SQL text, error names and other fields (SQLSTATE `code`, constraint,
 * table and column names) are kept so the log stays useful. Returns `error`
 * itself when nothing needed redacting, and never mutates the original.
 * A cyclic cause, or one deeper than the bound, is dropped from the copy.
 */
export function redactDatabaseError<T>(error: T): T | Error {
  return isErrorLike(error)
    ? (redactChain(error, false, new Set(), 0) as T | Error)
    : error;
}

function redactChain(
  error: ErrorLike,
  belowQuery: boolean,
  seen: Set<unknown>,
  depth: number,
): ErrorLike {
  seen.add(error);

  const message = error.message;
  const inDatabase = belowQuery || isDatabaseError(error);
  const redact = inDatabase ? redactCauseMessage : redactQueryParams;
  const safeMessage = redact(message);
  const childBelowQuery = belowQuery || message.includes(FAILED_QUERY_PREFIX);

  // A cause or member already visited (a cycle) or past the depth bound is
  // dropped, not passed through: pino appends every cause's message and
  // stack, so a raw one would bring its params back into the log line.
  const redactLinked = (linked: unknown): unknown => {
    if (!isErrorLike(linked)) return linked;
    if (seen.has(linked) || depth + 1 >= MAX_CAUSE_DEPTH) return undefined;
    return redactChain(linked, childBelowQuery, seen, depth + 1);
  };

  // pino calls a function `cause` (the VError style) and logs the result.
  // Resolve it before redacting so the raw error never reaches the log.
  const causeWasFunction = typeof error.cause === "function";
  let cause: unknown = error.cause;
  if (causeWasFunction) {
    try {
      cause = (error.cause as () => unknown)();
    } catch {
      cause = undefined;
    }
  }
  const safeCause = redactLinked(cause);

  const members = Array.isArray(error.errors)
    ? (error.errors as unknown[])
    : undefined;
  const safeMembers = members
    ?.map(redactLinked)
    .filter((member) => member !== undefined);
  const membersChanged =
    members !== undefined &&
    (safeMembers?.length !== members.length ||
      safeMembers.some((member, index) => member !== members[index]));

  // pino copies any other enumerable property as it stands, including an
  // array or a plain object. An error one level inside one of those (or a
  // non-array `errors` value) has to be redacted too, or its params survive.
  // `errors` is skipped only when it is the aggregate-member array above.
  const isAggregateMembers = (key: string) =>
    key === "errors" && Array.isArray(error.errors);
  const redactNested = (value: unknown): unknown => {
    if (isErrorLike(value)) return redactLinked(value);
    if (Array.isArray(value)) {
      const next = value.map((item: unknown) =>
        isErrorLike(item) ? redactLinked(item) : item,
      );
      const changed = next.some((item, index) => item !== value[index]);
      return changed ? next : value;
    }
    if (!isPlainRecord(value)) return value;
    const entries = Object.entries(value).map(([childKey, child]) => {
      const safe = isErrorLike(child) ? redactLinked(child) : child;
      return [childKey, safe] as const;
    });
    const changed = entries.some(
      ([childKey, safe]) => safe !== value[childKey],
    );
    if (!changed) return value;
    const record = Object.create(
      Object.getPrototypeOf(value) as object | null,
    ) as Record<string, unknown>;
    for (const [childKey, safe] of entries) record[childKey] = safe;
    return record;
  };
  const safeLinked = new Map<string, unknown>();
  for (const key of Object.keys(error)) {
    if (key === "cause" || isAggregateMembers(key) || VALUE_FIELDS.has(key)) {
      continue;
    }
    const value: unknown = Reflect.get(error, key);
    const safe = redactNested(value);
    if (safe !== value) safeLinked.set(key, safe);
  }
  const linkedChanged = [...safeLinked].some(
    ([key, safe]) => safe !== Reflect.get(error, key),
  );

  const detail = error.detail;
  const safeDetail =
    inDatabase && typeof detail === "string" ? redactDetail(detail) : detail;

  const valueFields = Object.keys(error).filter((key) => VALUE_FIELDS.has(key));
  if (
    !causeWasFunction &&
    safeMessage === message &&
    safeCause === cause &&
    !membersChanged &&
    !linkedChanged &&
    safeDetail === detail &&
    valueFields.length === 0
  ) {
    return error;
  }

  // Keep the prototype so `instanceof` and pino's `type` (the constructor
  // name) still describe the original error.
  const copy = Object.create(
    Object.getPrototypeOf(error) as object | null,
  ) as ErrorLike;
  for (const key of Object.keys(error)) {
    if (key === "cause" || isAggregateMembers(key) || VALUE_FIELDS.has(key)) {
      continue;
    }
    Reflect.set(
      copy,
      key,
      safeLinked.has(key) ? safeLinked.get(key) : Reflect.get(error, key),
    );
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
    hidden(
      redactStack(
        typeof error.stack === "string" ? error.stack : undefined,
        message,
        redact,
      ),
    ),
  );
  // Own `cause` even when the function returned nothing or threw. Otherwise
  // the copy inherits the method and pino calls it again, outside this try.
  if (cause !== undefined || causeWasFunction) {
    Object.defineProperty(copy, "cause", hidden(safeCause));
  }
  if (safeMembers !== undefined) {
    Object.defineProperty(copy, "errors", hidden(safeMembers));
  }
  if (safeDetail !== detail) copy.detail = safeDetail;
  return copy;
}
