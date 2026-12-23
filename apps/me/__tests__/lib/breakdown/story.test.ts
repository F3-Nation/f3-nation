import { describe, expect, it } from "vitest";

import {
  breakdownCardFor,
  breakdownYearFromPath,
  defaultBreakdownYear,
  sameDayLastYear,
} from "@/lib/breakdown/story";

const at = (iso: string) => new Date(`${iso}T12:00:00Z`);

describe("defaultBreakdownYear", () => {
  it("is this year once December is here", () => {
    expect(defaultBreakdownYear(at("2026-12-01"))).toBe(2026);
    expect(defaultBreakdownYear(at("2026-12-31"))).toBe(2026);
  });

  it("is last year from January through November", () => {
    expect(defaultBreakdownYear(at("2027-01-01"))).toBe(2026);
    expect(defaultBreakdownYear(at("2027-11-30"))).toBe(2026);
  });
});

describe("breakdownYearFromPath", () => {
  const now = at("2026-06-15");

  it("takes a year from the first year through this one", () => {
    expect(breakdownYearFromPath("2011", now)).toBe(2011);
    expect(breakdownYearFromPath("2024", now)).toBe(2024);
    expect(breakdownYearFromPath("2026", now)).toBe(2026);
  });

  it.each(["", "abc", "20255", "2025.5", "-2025", " 2025", "2010", "2027"])(
    "refuses %j",
    (segment) => {
      expect(breakdownYearFromPath(segment, now)).toBeNull();
    },
  );
});

describe("sameDayLastYear", () => {
  it("is the same month and day a year back", () => {
    expect(sameDayLastYear("2026-12-23")).toBe("2025-12-23");
    expect(sameDayLastYear("2026-01-01")).toBe("2025-01-01");
  });

  it("falls back a day from a leap day", () => {
    expect(sameDayLastYear("2024-02-29")).toBe("2023-02-28");
  });
});

describe("breakdownCardFor", () => {
  it("is a year's own card where one was drawn", () => {
    expect(breakdownCardFor(2026)).toBe("/breakdown-card-2026.png");
  });

  it("is the card with no year on it otherwise", () => {
    expect(breakdownCardFor(2025)).toBe("/breakdown-card.png");
    expect(breakdownCardFor(2027)).toBe("/breakdown-card.png");
  });
});
