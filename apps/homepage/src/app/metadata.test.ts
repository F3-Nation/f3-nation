import { describe, expect, it } from "vitest";

import robots, { dynamic as robotsRendering } from "./robots";
import sitemap, { dynamic as sitemapRendering } from "./sitemap";

describe("crawl metadata", () => {
  it("allows crawling and points crawlers to the public sitemap", () => {
    expect(robots()).toEqual({
      rules: { userAgent: "*", allow: "/" },
      sitemap: "https://apps.f3nation.com/sitemap.xml",
    });
  });

  it("lists the homepage and org directory with canonical trailing slashes", () => {
    expect(sitemap()).toEqual([
      { url: "https://apps.f3nation.com/" },
      { url: "https://apps.f3nation.com/org/" },
    ]);
  });

  it("prerenders both routes for the static export", () => {
    expect(robotsRendering).toBe("force-static");
    expect(sitemapRendering).toBe("force-static");
  });
});
