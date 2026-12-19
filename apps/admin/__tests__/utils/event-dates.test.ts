import { afterEach, describe, expect, it, vi } from "vitest";

import { formatDateOrEmpty, todayLocalIsoDate } from "~/utils/event-dates";

describe("formatDateOrEmpty", () => {
  it("formats a date string using locale formatting", () => {
    // Built from calendar parts, not `new Date("2026-01-15")` — the latter is
    // UTC midnight and renders as the 14th west of UTC, which is the shift this
    // asserts against.
    expect(formatDateOrEmpty("2026-01-15")).toBe(
      new Date(2026, 0, 15).toLocaleDateString(),
    );
  });

  it("returns an empty string for null or undefined", () => {
    expect(formatDateOrEmpty(null)).toBe("");
    expect(formatDateOrEmpty(undefined)).toBe("");
  });

  it("falls back to Date parsing when the string isn't full calendar parts", () => {
    // "2026" splits on "-" into a single part, so month/day are NaN and the
    // year && month && day guard is false — this exercises that fallback arm.
    expect(formatDateOrEmpty("2026")).toBe(
      new Date("2026").toLocaleDateString(),
    );
  });
});

describe("formatDateOrEmpty with a year below 100", () => {
  it("keeps the stored year", () => {
    const expected = new Date(2000, 2, 5);
    expected.setFullYear(99);
    expect(formatDateOrEmpty("0099-03-05")).toBe(expected.toLocaleDateString());
    expect(formatDateOrEmpty("0099-03-05")).not.toBe(
      new Date(1999, 2, 5).toLocaleDateString(),
    );
  });
});

describe("todayLocalIsoDate", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses the viewer's calendar date when UTC has already moved to tomorrow", () => {
    vi.stubEnv("TZ", "America/Los_Angeles");
    const lateEvening = new Date(2026, 5, 1, 23, 30);
    // Proves the clock really is behind UTC here.
    expect(lateEvening.toISOString().slice(0, 10)).toBe("2026-06-02");
    expect(todayLocalIsoDate(lateEvening)).toBe("2026-06-01");
  });

  it("zero-pads the month and day", () => {
    expect(todayLocalIsoDate(new Date(2026, 0, 5, 12))).toBe("2026-01-05");
  });
});
