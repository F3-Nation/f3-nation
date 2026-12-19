// @vitest-environment node

/**
 * Any observer of the location lookup that inherits the app-wide
 * `throwOnError` takes the whole map down when the lookup fails, even if every
 * other observer opts out, since they share one cache entry. Observers must go
 * through `useLocationWorkout`, which opts out and reports the failure; this
 * pins that no component subscribes to the query on its own.
 */

import { readdirSync, readFileSync } from "fs";
import { join, relative } from "path";
import { fileURLToPath } from "url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../../src", import.meta.url));

// Not subscriptions, so they can't throw into an error boundary: the hook
// itself, a one-off prefetch through the query client, and the imperative
// fetches behind the request modal and a group marker click.
const ALLOWED = new Set([
  "utils/hooks/use-location-workout.ts",
  "app/_components/map/desktop-selected-item.tsx",
  "utils/open-request-modal.ts",
  "utils/actions/group-marker-click.ts",
]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("locationWorkout observers", () => {
  it("subscribe through useLocationWorkout", () => {
    const direct = sourceFiles(SRC)
      .map((path) => relative(SRC, path))
      .filter((path) => !ALLOWED.has(path))
      .filter((path) =>
        readFileSync(join(SRC, path), "utf8").includes(
          "locationWorkout.queryOptions(",
        ),
      );

    expect(direct).toEqual([]);
  });
});
