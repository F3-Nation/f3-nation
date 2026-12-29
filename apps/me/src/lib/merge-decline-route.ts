import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { ORPCError } from "@orpc/client";
import { z } from "zod";
import { isProcedureNotFoundError } from "@/lib/api/client";
import { logError, logWarn } from "@/lib/logging";

const bodySchema = z.object({ token: z.string().min(1).max(200) });

/**
 * Route handler that passes a decline link's token to the API and keeps the
 * outcomes the page tells apart: 404 for an unknown link, 409 for a request
 * that is no longer open, 429 when the API is asked too often.
 */
export const mergeDeclineRoute =
  (call: (token: string) => Promise<unknown>) =>
  async (request: NextRequest) => {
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
      if (err instanceof ORPCError && err.code === "TOO_MANY_REQUESTS") {
        logWarn("me.account_merge.decline_rate_limited", {});
        return NextResponse.json({ error: "too_many" }, { status: 429 });
      }
      logError("me.account_merge.decline_failed", {}, err);
      return NextResponse.json({ error: "unavailable" }, { status: 503 });
    }
  };
