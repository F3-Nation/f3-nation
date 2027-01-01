import type { BetterAuthOptions } from "better-auth";

import { createLogger } from "@acme/logger";

export const {
  logTrace,
  logDebug,
  logInfo,
  logWarn,
  logError,
  logFatal,
  logger,
} = createLogger("f3-identity");

/**
 * Routes Better Auth's logger to @acme/logger. Only the message goes out:
 * Better Auth's extra arguments can hold request data (emails, tokens), so
 * they are dropped, except an Error, which goes to the error serializer.
 */
export const betterAuthLogger: NonNullable<BetterAuthOptions["logger"]> = {
  log(level, message, ...args) {
    const err = args.find((arg) => arg instanceof Error);
    const ctx = { message };
    if (level === "error") logError("auth.better_auth.error", ctx, err);
    else if (level === "warn")
      logWarn("auth.better_auth.warn", err ? { ...ctx, err } : ctx);
    else if (level === "info") logInfo("auth.better_auth.info", ctx);
    else logDebug("auth.better_auth.debug", ctx);
  },
};
