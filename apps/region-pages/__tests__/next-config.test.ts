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
