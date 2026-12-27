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
    ["monthly", "2025-12-29", 2025, 12],
    ["quarterly", "2027-01-01", 2027, 1],
    ["yearly", "2025-12-29", 2025, 1],
    [null, "2027-01-01", 2027, -1],
    ["lifetime", "2025-05-13", -1, -1],
    ["lifetime", "2026-05-13", -1, -1],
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

  it.each([
    ["2025-12-28", 2025, 52],
    ["2025-12-29", 2026, 1],
    ["2026-01-04", 2026, 1],
    ["2026-01-05", 2026, 2],
    ["2026-12-31", 2026, 53],
    ["2027-01-01", 2026, 53],
    ["2027-01-04", 2027, 1],
  ])(
    "keeps a week that crosses New Year in one ISO year: %s is %i week %i",
    (earnedOn, awardYear, awardPeriod) => {
      expect(getAwardPeriod("weekly", earnedOn)).toEqual({
        awardYear,
        awardPeriod,
      });
    },
  );
});
