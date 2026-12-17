import { describe, expect, it } from "vitest";

import type { MapStatus } from "~/utils/types";
import { getDominantEventStatus } from "~/utils/map-status-colors";

describe("getDominantEventStatus", () => {
  it("picks the most urgent status, not the first one found", () => {
    // Tue has a different time, Thu is closed: the folded row says Closed,
    // like the pin and the nearby row.
    const statuses = new Map<number, MapStatus>([
      [1, "different-time"],
      [2, "closed"],
    ]);
    expect(getDominantEventStatus([1, 2], statuses)).toBe("closed");
  });

  it("is null when none of the events has a status", () => {
    expect(getDominantEventStatus([1, 2], new Map())).toBeNull();
  });
});
