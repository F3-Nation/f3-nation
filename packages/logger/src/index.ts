import { createRequire } from "node:module";
import type { Logger, LoggerOptions } from "pino";
import pino from "pino";
import type PinoPretty from "pino-pretty";

import { redactDatabaseError } from "./redact";

const isProduction = process.env.NODE_ENV === "production";

/**
 * Pino emits a numeric `level`; Google Cloud Logging keys off a string
 * `severity` field. This mapping is the entirety of the GCP-specific config —
 * it only matters in production (Cloud Run), so we skip it in development to let
 * pino-pretty colorize by pino's native level instead.
 */
const levelToSeverity: Record<string, string> = {
  trace: "DEBUG",
  debug: "DEBUG",
  info: "INFO",
  warn: "WARNING",
  error: "ERROR",
  fatal: "CRITICAL",
};

export type LogContext = Record<string, unknown>;

// Drizzle adds source SQL and bind values to database errors. When an audit
// failure occurs anywhere in the cause chain, replace the whole error with a
// fresh error containing only the message, SQLSTATE and source identifiers.
// Original stacks, causes and other driver fields are discarded.
function safeAuditError<T>(error: T): T | Error {
  let cause: unknown = error;
  const seen = new Set<unknown>();
  while (cause instanceof Error && !seen.has(cause)) {
    seen.add(cause);
    if (cause.message === "Audit history capture failed") {
      const code =
        "code" in cause &&
        typeof cause.code === "string" &&
        /^[0-9A-Z]{5}$/.test(cause.code)
          ? cause.code
          : undefined;
      const identifiers: Record<string, string> = {};
      for (const field of ["schema_name", "table_name"] as const) {
        const value: unknown = Reflect.get(cause, field);
        if (typeof value === "string") identifiers[field] = value;
      }
      return Object.assign(new Error("Audit history capture failed"), {
        code,
        ...identifiers,
      });
    }
    cause = cause.cause;
  }
  return error;
}

/**
 * Optional process-global error sink. Apps with an error tracker (PostHog)
 * register a reporter here at startup (see each app's instrumentation) so
 * that everything logged via `logError` anywhere in the process still reaches
 * the tracker — replacing the `console.error` path that error-tracking SDKs
 * used to catch before logs moved to pino/stdout.
 *
 * The reporter receives the full payload — the `event` name, structured `ctx`,
 * and the optional `err` — so it can preserve triage context and report
 * error-level logs that carry no `Error` object (e.g. config/validation
 * failures) just like `console.error` did.
 */
type ErrorReporter = (event: string, ctx: LogContext, err?: unknown) => void;

// Store on globalThis via Symbol.for so separately bundled Next.js server
// chunks (e.g. instrumentation vs App Router routes) share the same sink.
const ERROR_REPORTER_KEY = Symbol.for("@acme/logger.errorReporter");

function getErrorReporter(): ErrorReporter | undefined {
  return (globalThis as Record<symbol, unknown>)[ERROR_REPORTER_KEY] as
    ErrorReporter | undefined;
}

export function setErrorReporter(fn: ErrorReporter) {
  (globalThis as Record<symbol, unknown>)[ERROR_REPORTER_KEY] = fn;
}

export interface AppLogger {
  /**
   * Raw pino instance. Reach for this only when the helpers can't express what
   * you need — e.g. request-scoped children (`logger.child({ requestId })`).
   * For ordinary event logging prefer the `log*` helpers below: they take the
   * `event` identifier first (pino's native methods take the context object
   * first), so mixing the two styles is an easy footgun.
   */
  logger: Logger;
  logTrace: (event: string, ctx?: LogContext) => void;
  logDebug: (event: string, ctx?: LogContext) => void;
  logInfo: (event: string, ctx?: LogContext) => void;
  logWarn: (event: string, ctx?: LogContext) => void;
  logError: (event: string, ctx?: LogContext, err?: unknown) => void;
  logFatal: (event: string, ctx?: LogContext, err?: unknown) => void;
}

export function createLogger(
  service: string,
  options?: { level?: string },
): AppLogger {
  const level = options?.level ?? process.env.LOG_LEVEL ?? "info";

  const baseOptions: LoggerOptions = {
    level,
    base: { service },
    // Keep the existing `event` field name (the custom logger's dot-namespaced
    // identifier) as pino's message key rather than the default `msg`.
    messageKey: "event",
    serializers: {
      // Audit failures are replaced wholesale; every other database error
      // keeps its message, SQL and cause chain with the bound values redacted
      // (see redact.ts). The error reporter redacts its copy separately.
      err: (err: Error) =>
        pino.stdSerializers.err(redactDatabaseError(safeAuditError(err))),
    },
  };

  let logger: Logger;
  if (isProduction) {
    logger = pino({
      ...baseOptions,
      formatters: {
        level: (label) => ({ severity: levelToSeverity[label] ?? "DEFAULT" }),
      },
    });
  } else {
    // Lazy-require so pino-pretty / thread-stream never load in production.
    const require = createRequire(import.meta.url);
    const pretty = require("pino-pretty") as typeof PinoPretty;
    logger = pino(
      baseOptions,
      pretty({
        colorize: true,
        messageKey: "event",
        translateTime: "SYS:HH:MM:ss",
        ignore: "pid,hostname",
      }),
    );
  }

  // error and fatal share the same shape: attach the optional `err` and fan
  // out to whatever reporter has been registered. Deliberately not named
  // after a vendor — this package assumes no particular tracker; the apps
  // register @acme/observability's OTel reporter (see the README).
  // Delivery is BEST EFFORT, not guaranteed: the reporter is invoked
  // synchronously and never awaited, and a failure is swallowed below rather
  // than thrown into request flow — docs/LOGGING.md says the same.
  const reportable =
    (level: "error" | "fatal") =>
    (event: string, ctx: LogContext = {}, err?: unknown) => {
      err = safeAuditError(err);
      ctx = Object.fromEntries(
        Object.entries(ctx).map(([key, value]) => [key, safeAuditError(value)]),
      );
      logger[level]({ ...ctx, ...(err !== undefined ? { err } : {}) }, event);
      // Never let a failing reporter (e.g. the PostHog bridge) throw out of a
      // log call and break request flow. Report the failure via raw pino so we
      // don't re-enter the reporter.
      const errorReporter = getErrorReporter();
      if (errorReporter) {
        try {
          errorReporter(event, ctx, err);
        } catch (reporterErr) {
          logger.error(
            { err: reporterErr, event },
            "logger.error_reporter_failed",
          );
        }
      }
    };

  return {
    logger,
    logTrace: (event, ctx = {}) => logger.trace(ctx, event),
    logDebug: (event, ctx = {}) => logger.debug(ctx, event),
    logInfo: (event, ctx = {}) => logger.info(ctx, event),
    logWarn: (event, ctx = {}) => logger.warn(ctx, event),
    logError: reportable("error"),
    logFatal: reportable("fatal"),
  };
}
