import { describe, expect, it, vi } from "vitest";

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
      { url: "https://apps.f3nation.com/last-reviewed/" },
      { url: "https://apps.f3nation.com/status/" },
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
        { url: "https://example.org/last-reviewed/" },
        { url: "https://example.org/status/" },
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
