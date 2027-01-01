import type { NextRequest } from "next/server";

/** The address people reach this Admin at, which can differ from the request's. */
export function getAdminOrigin(request: NextRequest): string {
  return (
    process.env.F3_ADMIN_BASE_URL ??
    `${request.headers.get("x-forwarded-proto") ?? request.nextUrl.protocol.replace(":", "")}://${request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? request.nextUrl.host}`
  ).replace(/\/+$/, "");
}
