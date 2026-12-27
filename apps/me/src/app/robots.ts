import type { MetadataRoute } from "next";

// Nothing here is meant for a search index, the signed-out `/<year>` invitation
// included: ask every crawler to stay off every path.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", disallow: "/" },
  };
}
