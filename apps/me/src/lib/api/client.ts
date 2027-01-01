import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { createORPCClient, ORPCError } from "@orpc/client";
import { env } from "@/env";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { router } from "@acme/api";
import { Client, Header } from "@acme/shared/common/enums";
import { ACCESS_TOKEN_COOKIE_NAME } from "@/lib/auth/constants";
import { logError, logWarn } from "@/lib/logging";

function getApiTimeoutMs(): number {
  const raw = process.env.F3_API_TIMEOUT_MS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 10_000;
}

/**
 * Reads the body as text, failing as soon as `signal` aborts. Aborting the
 * request isn't enough on its own: Next's patched fetch returns a copied body
 * that the abort never reaches, so `response.text()` would wait for the socket
 * to close. Reading through our own reader also lets us cancel the body.
 */
async function readBody(
  response: Response,
  signal: AbortSignal,
): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let onAbort: () => void = () => undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason as Error);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  let text = "";
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), aborted]);
      if (done) return text + decoder.decode();
      text += decoder.decode(value, { stream: true });
    }
  } catch (err) {
    // Not awaited: cancelling one branch of a teed body settles only once the
    // other branch is cancelled too, which would hold back the timeout error.
    void reader.cancel(err).catch(() => undefined);
    throw err;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/** A typed oRPC client pointed at F3_API_BASE_URL, signed in if given a token. */
const createApiClient = (
  accessToken?: string,
  timeoutMs = getApiTimeoutMs(),
): RouterClient<typeof router> => {
  const link = new RPCLink({
    url: env.F3_API_BASE_URL,
    fetch: async (input, init) => {
      const controller = new AbortController();
      const startedAt = Date.now();
      const endpointPath = new URL(input.url).pathname;
      // A TimeoutError reason (not a bare abort) so the outage classifier can
      // tell our own timeout from the caller cancelling the request.
      const timeout = setTimeout(
        () =>
          controller.abort(
            new DOMException("API did not respond", "TimeoutError"),
          ),
        timeoutMs,
      );
      const upstreamSignal = (init as RequestInit | undefined)?.signal;
      const onAbort = () => controller.abort(upstreamSignal?.reason);

      if (upstreamSignal) {
        if (upstreamSignal.aborted) {
          onAbort();
        } else {
          upstreamSignal.addEventListener("abort", onAbort, { once: true });
        }
      }

      input.headers.set(Header.Client, Client.F3_ME);
      if (accessToken)
        input.headers.set(Header.Authorization, `Bearer ${accessToken}`);

      try {
        const response = await fetch(input, {
          ...init,
          signal: controller.signal,
        });

        if (!response.ok) {
          logWarn("me.api.upstream_http_error", {
            apiBaseUrl: env.F3_API_BASE_URL,
            endpointPath,
            status: response.status,
            statusText: response.statusText,
            durationMs: Date.now() - startedAt,
            requestId:
              response.headers.get("x-request-id") ??
              response.headers.get("x-cloud-trace-context") ??
              undefined,
          });
        }

        // Read the body here, before `finally` clears the timer, so an API that
        // sends headers and then stalls is still aborted by the timeout.
        const body = await readBody(response, controller.signal);

        // A 5xx that isn't a well-formed oRPC error (an HTML page from a proxy
        // or load balancer, or truncated JSON) would otherwise surface as a
        // body-parse error with its status lost, and be mistaken for a bug
        // rather than an outage.
        if (response.status >= 500) {
          try {
            JSON.parse(body);
          } catch {
            throw new ORPCError("SERVICE_UNAVAILABLE", {
              status: response.status,
            });
          }
        }

        return new Response(body, response);
      } catch (err) {
        // The guard's outage error was already logged as upstream_http_error.
        if (err instanceof ORPCError) throw err;
        logError(
          "me.api.upstream_request_failed",
          {
            apiBaseUrl: env.F3_API_BASE_URL,
            endpointPath,
            durationMs: Date.now() - startedAt,
            aborted: controller.signal.aborted,
          },
          err,
        );
        throw err;
      } finally {
        clearTimeout(timeout);
        upstreamSignal?.removeEventListener("abort", onAbort);
      }
    },
  });

  return createORPCClient<RouterClient<typeof router>>(link);
};

/**
 * Per-request cached client for the signed-in user, from the OAuth access token
 * in the cookies. The React cache() ensures at most one client is created per
 * server request.
 */
const getApiClient = cache(
  async (timeoutMs?: number): Promise<RouterClient<typeof router>> => {
    const cookieStore = await cookies();
    const accessToken = cookieStore.get(ACCESS_TOKEN_COOKIE_NAME)?.value;
    if (!accessToken) throw new Error("Missing access token");
    return createApiClient(accessToken, timeoutMs);
  },
);

interface ApiErrorLike {
  code?: string;
  status?: number;
}

function isApiErrorLike(err: unknown): err is ApiErrorLike {
  if (typeof err !== "object" || err === null) return false;
  const e = err as Record<string, unknown>;
  return (
    ("code" in e && typeof e.code === "string") ||
    ("status" in e && typeof e.status === "number")
  );
}

export function isNotFoundApiError(err: unknown): boolean {
  if (!isApiErrorLike(err)) return false;
  return err.code === "NOT_FOUND" || err.status === 404;
}

/** The API refuses the session, for example because its account was deleted. */
export function isUnauthorizedApiError(err: unknown): boolean {
  if (!isApiErrorLike(err)) return false;
  return err.code === "UNAUTHORIZED" || err.status === 401;
}

/**
 * A 404 the procedure itself answered with (the caller is not a user the API
 * knows), and not a 404 for a route this API does not have, as when the API
 * deployed is older than this app. The client builds that second kind from
 * the bare response, which it keeps in `data`.
 */
export function isProcedureNotFoundError(err: unknown): boolean {
  if (!isNotFoundApiError(err)) return false;
  if (!(err instanceof ORPCError)) return true;
  const data: unknown = err.data;
  return !(
    typeof data === "object" &&
    data !== null &&
    "status" in data &&
    "headers" in data
  );
}

/**
 * Get the authenticated user's full profile (user fields + roles + positions).
 */
export async function getMyProfile() {
  const client = await getApiClient();
  const result = await client.me.profile();
  return result.user;
}

/**
 * Update the authenticated user's profile.
 */
export async function updateMyProfile(
  body: Parameters<RouterClient<typeof router>["me"]["updateProfile"]>[0],
) {
  const client = await getApiClient();
  const result = await client.me.updateProfile(body);
  return result.user;
}

/**
 * List all regions (active and inactive) for the region dropdown.
 */
export async function getRegions() {
  const client = await getApiClient();
  const result = await client.me.regions();
  const invalidCount = result.orgs.filter(
    (region) => typeof region.isHomeRegionEligible !== "boolean",
  ).length;
  if (invalidCount > 0) {
    logWarn("me.regions.invalid_eligibility", {
      invalidCount,
      totalCount: result.orgs.length,
    });
    return result.orgs.map((region) => ({
      ...region,
      isHomeRegionEligible: region.isHomeRegionEligible === true,
    }));
  }
  return result.orgs;
}

/**
 * The authenticated user's year in review: what he did in `year`, from
 * recorded attendance.
 * @param through Tell the year as it stood at the end of this date
 *   (`YYYY-MM-DD`, in that year) instead of as it stands today
 */
export async function getMyBreakdown(year: number, through?: string) {
  const client = await getApiClient();
  const result = await client.me.breakdown(
    through === undefined ? { year } : { year, through },
  );
  return result.breakdown;
}

/**
 * Remove the authenticated user from a position assignment.
 */
export async function deleteMyPosition(orgId: number, positionId: number) {
  const client = await getApiClient();
  return client.me.deletePosition({ orgId, positionId });
}

/**
 * Remove the authenticated user from a role assignment.
 */
export async function deleteMyRole(orgId: number, roleId: number) {
  const client = await getApiClient();
  return client.me.deleteRole({ orgId, roleId });
}

/**
 * List users for the "Who Brought You?" dropdown.
 * Requires searchTerm (≥2 characters) to search all users, or userId to resolve a specific user.
 */
export async function getUsers(options: {
  userId?: number | null;
  searchTerm?: string;
}) {
  const client = await getApiClient();
  const result = await client.me.users({
    ...(options.userId != null ? { userId: options.userId } : {}),
    ...(options.searchTerm ? { searchTerm: options.searchTerm } : {}),
  });
  return result.users;
}

/**
 * These calls wait for Slack, and a merge also moves years of attendance. Giving
 * up early would show an error for a merge that then succeeds.
 */
const MERGE_TIMEOUT_MS = 60_000;

/** The authenticated user's latest account merge request, or null. */
export async function getMyMergeRequest() {
  const client = await getApiClient(MERGE_TIMEOUT_MS);
  return (await client.accountMerge.get()).request;
}

/** The authenticated user's own account merge endpoints. */
export async function getMergeClient() {
  return (await getApiClient(MERGE_TIMEOUT_MS)).accountMerge;
}

/** What a "This wasn't me" link is about. The token is the credential. */
export const getMergeDecline = (token: string) =>
  createApiClient().accountMerge.getDecline({ token });

/** Declines the account merge a "This wasn't me" link is about. */
export const declineMerge = (token: string) =>
  createApiClient().accountMerge.decline({ token });
