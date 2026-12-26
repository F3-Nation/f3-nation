import { readFileSync } from "node:fs";
import { join } from "node:path";

// Use the deployment domain so crawl metadata follows the GitHub Pages site.
export const siteUrl = new URL(
  `https://${readFileSync(join(process.cwd(), "public/CNAME"), "utf8").trim()}`,
);
