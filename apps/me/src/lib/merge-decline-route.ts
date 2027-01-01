import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { ORPCError } from "@orpc/client";
import { MemoryRatelimiter } from "@orpc/experimental-ratelimit/memory";
import { z } from "zod";
import { getTrustedClientIp } from "@acme/shared/common/client-ip";
import { isProcedureNotFoundError } from "@/lib/api/client";
import { logError, logWarn } from "@/lib/logging";

const bodySchema = z.object({ token: z.string().min(1).max(200) });

/**
 * These routes need no sign-in, and the API counts every call this app makes
 * against one shared limit. Limiting each visitor here keeps one of them from
 * using up what signed-in users need. Each server instance counts on its own.
 */
const visitorLimiter = new MemoryRatelimiter({
  maxRequests: 20,
  window: 60_000,
});

const tooMany = () => {
  logWarn("me.account_merge.decline_rate_limited", {});
  return NextResponse.json({ error: "too_many" }, { status: 429 });
};

/**
 * Route handler that passes a decline link's token to the API and keeps the
 * outcomes the page tells apart: 404 for an unknown link, 409 for a request
 * that is no longer open, 429 when the visitor or this app asks too often.
 */
export const mergeDeclineRoute =
  (call: (token: string) => Promise<unknown>) =>
  async (request: NextRequest) => {
    const visitor = getTrustedClientIp(request.headers) ?? "anonymous";
    if (!(await visitorLimiter.limit(visitor)).success) return tooMany();
    const body = bodySchema.safeParse(await request.json().catch(() => null));
    if (!body.success)
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    try {
      return NextResponse.json(await call(body.data.token));
    } catch (err) {
      if (isProcedureNotFoundError(err))
        return NextResponse.json({ error: "not_found" }, { status: 404 });
      if (err instanceof ORPCError && err.code === "CONFLICT")
        return NextResponse.json({ error: "closed" }, { status: 409 });
      if (err instanceof ORPCError && err.code === "TOO_MANY_REQUESTS")
        return tooMany();
      logError("me.account_merge.decline_failed", {}, err);
      return NextResponse.json({ error: "unavailable" }, { status: 503 });
    }
  };
