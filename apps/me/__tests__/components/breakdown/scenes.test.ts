import { describe, expect, it } from "vitest";

import { SCENES, scenesFor } from "@/components/breakdown/scenes";
import { viewFixture, yearFixture } from "../../lib/breakdown/year-fixture";
import { buildBreakdownView } from "@/lib/breakdown/view";

const ids = (data: Parameters<typeof scenesFor>[0]) =>
  scenesFor(data).map((scene) => scene.id);

describe("scenesFor", () => {
  it("tells a full year in every scene, in order", () => {
    expect(ids(viewFixture())).toEqual([
      "count",
      "ring",
      "ridgeline",
      "roam",
      "home",
      "orbit",
      "bestie",
      "led",
      "trophies",
      "versus",
      "finale",
    ]);
    expect(SCENES.every((scene) => scene.label.length > 0)).toBe(true);
  });

  it("leaves out the men he posted with when there are fewer than three", () => {
    expect(ids(viewFixture({ crew: 2 }))).not.toContain("orbit");
    expect(ids(viewFixture({ crew: 3 }))).toContain("orbit");
  });

  it("leaves out the map with fewer than two AOs to put on it", () => {
    expect(ids(viewFixture({ aos: 1 }))).not.toContain("roam");
    // Two AOs, both with coordinates
    expect(ids(viewFixture({ aos: 2 }))).toContain("roam");
  });

  it("leaves out the bestie when no one man stands clear", () => {
    const tied = yearFixture();
    tied.crew[1]!.together = tied.crew[0]!.together;

    expect(ids(buildBreakdownView(tied))).not.toContain("bestie");
    expect(ids(viewFixture({ crew: 0 }))).not.toContain("bestie");
    expect(ids(viewFixture({ crew: 1 }))).toContain("bestie");
  });

  it("keeps every other scene for the thinnest year", () => {
    const thin = viewFixture({
      throughDate: "2025-01-02",
      crew: 0,
      leadEvery: 0,
      aos: 1,
      postsBefore: 0,
    });

    expect(thin.totals.posts).toBe(1);
    expect(ids(thin)).toEqual([
      "count",
      "ring",
      "ridgeline",
      "home",
      "led",
      "trophies",
      "versus",
      "finale",
    ]);
  });
});
