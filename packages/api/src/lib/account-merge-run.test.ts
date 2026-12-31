import { describe, expect, it } from "vitest";

import type { MergeSummary } from "./account-merge";
import { describeMoved } from "./account-merge-run";

const counts = { attended: 0, planned: 0, q: 0, coQ: 0 };
const nothing = { kept: [], moving: [], deleted: [] };
const moving = (...items: number[]) => ({
  ...nothing,
  // What stays or is deleted never counts as moved.
  kept: [{ userId: 1, label: "Kept", count: 50 }],
  deleted: [{ userId: 2, label: "Deleted", count: 60 }],
  moving: items.map((count) => ({ userId: 2, label: "Moving", count })),
});
const summary: MergeSummary = {
  keptAccount: { userId: 1, email: "new@example.test", f3Name: null },
  oldAccounts: [],
  attendance: {
    kept: { ...counts, attended: 9 },
    moving: counts,
    deleted: { ...counts, attended: 8 },
    upgraded: 0,
  },
  roles: nothing,
  positions: nothing,
  achievements: nothing,
  expansionRequests: nothing,
  apiKeys: nothing,
  slackIdentities: nothing,
  connections: moving(3),
};

describe("describeMoved", () => {
  it("counts what moves, and leaves out what doesn't", () => {
    expect(
      describeMoved({
        ...summary,
        attendance: {
          ...summary.attendance,
          moving: { attended: 12, planned: 1, q: 4, coQ: 2 },
        },
        roles: moving(1),
        positions: moving(1, 1),
        achievements: moving(3),
        expansionRequests: moving(1),
        slackIdentities: moving(1, 1),
        apiKeys: moving(),
      }),
    ).toEqual([
      "12 past workouts",
      "1 planned workout",
      "1 role",
      "2 positions",
      "3 achievements",
      "1 expansion request",
      "2 Slack profiles",
    ]);
  });

  it("is empty when nothing moves", () => {
    expect(describeMoved(summary)).toEqual([]);
  });
});
