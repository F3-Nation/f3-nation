// @ts-check

import { nextSecurityHeaders } from "@acme/security-headers";

/** @type {import('next').NextConfig} */
const config = {
  output: "standalone",
  reactStrictMode: true,
  poweredByHeader: false,
  headers: nextSecurityHeaders({ frame: "deny" }),
  transpilePackages: [
    "@acme/api",
    "@acme/db",
    "@acme/logger",
    "@acme/observability",
    "@acme/shared",
    "@acme/ui",
    "@acme/validators",
  ],
  // pino-pretty relies on worker threads (thread-stream); keep pino external so
  // Next.js does not try to bundle it.
  serverExternalPackages: ["pino", "pino-pretty", "thread-stream"],

  // Turbopack's standalone trace drops the dlopen'd libvips shared library from
  // @img/sharp-libvips-*; force the complete packages into the trace. A zero-match
  // glob is a silent no-op, so the Dockerfile asserts libvips landed in standalone.
  outputFileTracingIncludes: {
    "/*": ["../../node_modules/.pnpm/@img+sharp-libvips-*/**/*"],
  },
  typescript: { ignoreBuildErrors: true },
};

export default config;
