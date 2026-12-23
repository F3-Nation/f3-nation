import { describe, expect, it } from "vitest";

import { getAwardPeriod } from "./achievement-period";

describe("getAwardPeriod", () => {
  it.each([
    ["weekly", "2026-05-13", 2026, 20],
    ["monthly", "2026-05-13", 2026, 5],
    ["monthly", "2026-12-31", 2026, 12],
    ["quarterly", "2026-03-31", 2026, 1],
    ["quarterly", "2026-04-01", 2026, 2],
    ["quarterly", "2026-12-31", 2026, 4],
    ["yearly", "2026-05-13", 2026, 1],
    ["lifetime", "2026-05-13", 2026, 1],
    [null, "2026-05-13", 2026, -1],
  ] as const)(
    "puts a %s award earned on %s in year %i, period %i",
    (cadence, earnedOn, awardYear, awardPeriod) => {
      expect(getAwardPeriod(cadence, earnedOn)).toEqual({
        awardYear,
        awardPeriod,
      });
    },
  );

  it("keeps the calendar year for early January days in the previous ISO year's last week", () => {
    expect(getAwardPeriod("weekly", "2027-01-01")).toEqual({
      awardYear: 2027,
      awardPeriod: 53,
    });
  });

  it("keeps the calendar year for late December days in the next ISO year's first week", () => {
    expect(getAwardPeriod("weekly", "2025-12-29")).toEqual({
      awardYear: 2025,
      awardPeriod: 1,
    });
  });
});
