import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { ORPCError } from "@orpc/client";
import { getMergeClient } from "@/lib/api/client";
import { getSessionUser } from "@/lib/auth/server";
import { logError } from "@/lib/logging";
import type { MergeAction, MergeActionResult } from "@/lib/merge-request";
import { mergeActionSchema } from "@/lib/merge-request";

const answer = (body: MergeActionResult, status = 200) =>
  NextResponse.json(body, { status });

const run = async (input: MergeAction): Promise<MergeActionResult> => {
  const api = await getMergeClient();
  switch (input.action) {
    case "read":
      return api.get();
    case "create":
      return api.create({ oldEmails: input.oldEmails });
    case "sendCode":
      return api.sendCode(input);
    case "verifyCode":
      return api.verifyCode(input);
    case "refreshSlack":
      return api.refreshSlack(input);
    case "cancel":
      return api.cancel(input);
    case "merge":
      return api.merge(input);
  }
};

/** Runs one step of the signed-in user's own account merge. */
export async function POST(request: NextRequest) {
  // The API trusts the access token this route adds from the cookie, so another
  // *.f3nation.com page must not be able to reach it. A browser sends that page's
  // JSON only after a preflight, which this app doesn't answer.
  const type = request.headers.get("content-type")?.split(";")[0]?.trim();
  if (type?.toLowerCase() !== "application/json")
    return answer({ error: "invalid" }, 415);

  const session = await getSessionUser();
  if (!session) return answer({ error: "unauthorized" }, 401);

  const input = mergeActionSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!input.success) return answer({ error: "invalid" }, 400);

  try {
    return answer(await run(input.data));
  } catch (err) {
    if (err instanceof ORPCError) {
      const data = err.data as { reason?: unknown; emails?: unknown } | null;
      // The API gives a reason with each refusal it wrote a message for.
      if (err.status < 500 && typeof data?.reason === "string")
        return answer(
          {
            error: "refused",
            message: err.message,
            ...(Array.isArray(data.emails) && {
              emails: data.emails.map(String),
            }),
          },
          err.status,
        );
      if (err.code === "UNAUTHORIZED")
        return answer({ error: "unauthorized" }, 401);
      if (err.code === "BAD_REQUEST") return answer({ error: "invalid" }, 400);
      // Another tab replaced the request this page shows.
      if (err.code === "NOT_FOUND")
        return answer(
          {
            error: "refused",
            message: "This request no longer exists. Reload the page.",
          },
          404,
        );
      if (err.code === "TOO_MANY_REQUESTS")
        return answer(
          { error: "refused", message: "Too many tries. Wait a minute." },
          429,
        );
    }
    logError(
      "me.account_merge.action_failed",
      { sessionUserId: session.userId, action: input.data.action },
      err,
    );
    return answer({ error: "unavailable" }, 503);
  }
}
