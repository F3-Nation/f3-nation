import { readFileSync } from "node:fs";
import { join } from "node:path";

// Read the release version at build time so the static export identifies its homepage@ tag.
const pkg = JSON.parse(
  readFileSync(join(process.cwd(), "package.json"), "utf8"),
) as { version: string };

export const appVersion = pkg.version;
