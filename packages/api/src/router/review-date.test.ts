import { afterEach, describe, expect, it, vi } from "vitest";

import {
  FUTURE_REVIEW_MESSAGE,
  validReviewDate,
  validLocalReviewDate,
} from "@acme/validators/review-date";

import { validateReviewInput } from "./review-date";

describe("Last annual review validation", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    [-720, "2025-12-31", "2026-01-01"],
    [330, "2026-01-01", "2026-01-02"],
    [840, "2026-01-02", "2026-01-03"],
  ] as const)(
    "validates dates for UTC offset %i",
    (offset, today, tomorrow) => {
      vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-01-01T10:00:00Z"));

      expect(
        validReviewDate({
          lastAnnualReview: today,
          reviewUtcOffsetMinutes: offset,
        }),
      ).toBe(true);

      expect(
        validReviewDate({
          lastAnnualReview: tomorrow,
          reviewUtcOffsetMinutes: offset,
        }),
      ).toBe(false);
    },
  );

  it("allows an omitted review date", () => {
    expect(validReviewDate({})).toBe(true);
  });

  it("rejects future dates before processing the API input", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-01-01T10:00:00Z"));

    expect(() =>
      validateReviewInput({
        lastAnnualReview: "2026-01-02",
        reviewUtcOffsetMinutes: 0,
      }),
    ).toThrow(FUTURE_REVIEW_MESSAGE);
  });

  it("removes timezone metadata from the database input", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-01-01T10:00:00Z"));

    expect(
      validateReviewInput({
        id: 1,
        lastAnnualReview: "2026-01-01",
        reviewUtcOffsetMinutes: 0,
      }),
    ).toEqual({
      id: 1,
      lastAnnualReview: "2026-01-01",
    });
  });

  it("accepts the editor's local today after midnight in India", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-01-01T20:00:00Z"));

    vi.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(-330);

    expect(validLocalReviewDate("2026-01-02")).toBe(true);
    expect(validLocalReviewDate("2026-01-03")).toBe(false);
  });

  it("rejects dates beyond the UTC+14 fallback boundary", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-01-01T10:00:00Z"));

    expect(validReviewDate({ lastAnnualReview: "2026-01-02" })).toBe(true);

    expect(validReviewDate({ lastAnnualReview: "2026-01-03" })).toBe(false);
  });
});
