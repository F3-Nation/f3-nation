import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

import { API_PREFIX_V1 } from "@acme/shared/app/constants";
import { setProxiedClientIp } from "@acme/shared/common/client-ip";
import { Client, Header } from "@acme/shared/common/enums";

import { env } from "~/env";
import { getAdminOrigin } from "~/lib/admin-origin";
import { getAccessToken } from "~/lib/auth/server";
import { logWarn } from "~/lib/logging";

const PROXY_PREFIX = "/api/orpc";

function getApiBaseUrl(): string {
  const baseUrl = process.env.F3_API_BASE_URL;
  if (!baseUrl) throw new Error("F3_API_BASE_URL is required");

  const normalized = baseUrl.replace(/\/+$/, "");
  return normalized.endsWith(API_PREFIX_V1)
    ? normalized.slice(0, -API_PREFIX_V1.length)
    : normalized;
}

function getTargetUrl(request: NextRequest): URL {
  const sourceUrl = new URL(request.url);
  const proxiedPath = sourceUrl.pathname.slice(PROXY_PREFIX.length);
  const targetUrl = new URL(
    `${getApiBaseUrl()}${proxiedPath || API_PREFIX_V1}`,
  );
  targetUrl.search = sourceUrl.search;
  return targetUrl;
}

function getForwardedHeaders(
  request: NextRequest,
  accessToken: string,
): Headers {
  const headers = new Headers(request.headers);
  headers.delete("cookie");
  headers.delete("host");
  headers.delete("content-length");
  headers.set(Header.Client, Client.F3_ADMIN);
  headers.set(Header.Authorization, `Bearer ${accessToken}`);
  setProxiedClientIp(headers, request.headers, env.PROXY_CLIENT_IP_SECRET);
  return headers;
}

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Whether a write isn't shown to come from Admin's own pages, which includes
 * one that states no origin at all. This proxy acts with the signed-in person's
 * token, and a browser attaches their cookie to a form posted from a sibling
 * subdomain. Page script can't set either header.
 */
function isCrossSiteWrite(request: NextRequest): boolean {
  if (READ_METHODS.has(request.method.toUpperCase())) return false;
  const site = request.headers.get("sec-fetch-site");
  if (site) return site !== "same-origin";
  // Browsers that don't send Sec-Fetch-Site still send Origin on a write.
  return (
    request.headers.get("origin") !== new URL(getAdminOrigin(request)).origin
  );
}

async function proxyRequest(request: NextRequest) {
  if (isCrossSiteWrite(request)) {
    logWarn("admin.orpc_proxy.cross_site_refused", {
      method: request.method,
      secFetchSite: request.headers.get("sec-fetch-site"),
      hasOrigin: request.headers.has("origin"),
    });
    return NextResponse.json({ error: "cross_site_request" }, { status: 403 });
  }

  const accessToken = await getAccessToken();
  if (!accessToken) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const method = request.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD";
  const body = hasBody ? await request.arrayBuffer() : undefined;

  return fetch(getTargetUrl(request), {
    method,
    headers: getForwardedHeaders(request, accessToken),
    body,
  });
}

export const GET = proxyRequest;
export const POST = proxyRequest;
export const PUT = proxyRequest;
export const PATCH = proxyRequest;
export const DELETE = proxyRequest;
export const HEAD = proxyRequest;
export const OPTIONS = proxyRequest;
