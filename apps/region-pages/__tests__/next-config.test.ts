// @vitest-environment node
// Loads this app's real Next config and checks it meets the shared
// security-header baseline and allows images only from buckets we keep. Lives
// in the app so a config-only change reruns it.
// The app sends its own stricter policy (full CSP, longer HSTS); nothing embeds
// it, and its "near me" search needs `geolocation=(self)`.
import type { NextConfig } from "next";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

import type { NextConfigLike } from "@acme/security-headers/testing";
import { nextSecurityHeaderProblems } from "@acme/security-headers/testing";

async function loadConfig() {
  const path = fileURLToPath(new URL("../next.config.ts", import.meta.url));
  return ((await import(path)) as { default: NextConfig & NextConfigLike })
    .default;
}

it("meets the baseline security headers", async () => {
  expect(
    await nextSecurityHeaderProblems(await loadConfig(), {
      frame: "deny",
      geolocation: true,
    }),
  ).toEqual([]);
});

it("allows remote images only from the logo and public image buckets", async () => {
  const patterns = (await loadConfig()).images?.remotePatterns ?? [];

  expect(
    patterns.map((pattern) =>
      pattern instanceof URL
        ? pattern.href
        : `${pattern.protocol}://${pattern.hostname}${pattern.pathname}`,
    ),
  ).toEqual([
    "https://storage.googleapis.com/f3-logos/**",
    "https://storage.googleapis.com/f3-public-images/**",
    "https://storage.googleapis.com/f3-public-images-staging/**",
  ]);
});

// posthog-js sends error events to the ingest host and loads its
// exception-autocapture script and remote config from the assets host. If the
// enforced CSP blocks either, browser error reporting fails silently.
it("lets the PostHog error reporter load its scripts and send events", async () => {
  const routes = (await (await loadConfig()).headers?.()) ?? [];
  const csp = routes
    .flatMap((route) => route.headers)
    .find((header) => header.key === "Content-Security-Policy")?.value;
  const directive = (name: string) =>
    csp
      ?.split(";")
      .map((part) => part.trim().split(/\s+/))
      .find(([key]) => key === name)
      ?.slice(1) ?? [];

  expect(directive("connect-src")).toEqual(
    expect.arrayContaining([
      "https://us.i.posthog.com",
      "https://us-assets.i.posthog.com",
    ]),
  );
  expect(directive("script-src")).toContain("https://us-assets.i.posthog.com");
  // The ingest host only receives events; it never serves scripts.
  expect(directive("script-src")).not.toContain("https://us.i.posthog.com");
});
