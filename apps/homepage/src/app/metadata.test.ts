import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { appVersion } from "@/lib/app-version";
import robots, { dynamic as robotsRendering } from "./robots";
import sitemap, { dynamic as sitemapRendering } from "./sitemap";

describe("crawl metadata", () => {
  it("allows crawling and points crawlers to the public sitemap", () => {
    expect(robots()).toEqual({
      rules: { userAgent: "*", allow: "/" },
      sitemap: "https://apps.f3nation.com/sitemap.xml",
    });
  });

  it("lists the public pages with canonical trailing slashes", () => {
    expect(sitemap()).toEqual([
      { url: "https://apps.f3nation.com/" },
      { url: "https://apps.f3nation.com/org/" },
    ]);
  });

  it("builds every URL from the domain in public/CNAME", async () => {
    vi.resetModules();
    vi.doMock("node:fs", () => ({ readFileSync: () => "example.org\n" }));
    try {
      const { default: robotsFromCname } = await import("./robots");
      const { default: sitemapFromCname } = await import("./sitemap");
      expect(robotsFromCname().sitemap).toBe("https://example.org/sitemap.xml");
      expect(sitemapFromCname()).toEqual([
        { url: "https://example.org/" },
        { url: "https://example.org/org/" },
      ]);
    } finally {
      vi.doUnmock("node:fs");
      vi.resetModules();
    }
  });
  it("prerenders both routes for the static export", () => {
    expect(robotsRendering).toBe("force-static");
    expect(sitemapRendering).toBe("force-static");
  });
});

describe("release version metadata", () => {
  it("reads appVersion from package.json", () => {
    const pkg = JSON.parse(
      readFileSync(join(process.cwd(), "package.json"), "utf8"),
    ) as { version: string };
    expect(appVersion).toBe(pkg.version);
  });

  it("exposes the release version in root layout metadata", async () => {
    vi.resetModules();
    vi.doMock("next/font/google", () => ({
      Inter: () => ({ className: "inter" }),
    }));
    vi.doMock("node:fs", () => ({
      readFileSync: () => JSON.stringify({ version: "9.8.7" }),
    }));
    try {
      const { metadata } = await import("./layout");
      expect(metadata.other).toMatchObject({ version: "9.8.7" });
    } finally {
      vi.doUnmock("node:fs");
      vi.doUnmock("next/font/google");
      vi.resetModules();
    }
  });
});
