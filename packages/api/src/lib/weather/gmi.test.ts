import { describe, expect, it } from "vitest";

import { feelsLikeF, gloomMiseryIndex } from "./gmi";

describe("gloomMiseryIndex", () => {
  it.each([
    [28, 5, 9],
    [31, 1, 2],
    [31.4, 3, 4],
    [31.6, 3, null],
    [-4, 10, 46],
    [32, 5, null],
    [33, 5, null],
    [null, 5, null],
  ])(
    "at %s°F with %s PAX is %s",
    (
      temperatureF: number | null,
      paxCount: number,
      expected: number | null,
    ) => {
      expect(gloomMiseryIndex(temperatureF, paxCount)).toBe(expected);
    },
  );
});

describe("feelsLikeF", () => {
  const captured = {
    status: "captured",
    source: "nws",
    observed_at: "2026-12-02T10:51:00Z",
    temperature_f: 28,
  } as const;

  it("is the captured feels-like temperature", () => {
    expect(feelsLikeF({ ...captured, feels_like_f: 19.4 })).toBe(19.4);
  });

  it("falls back to the air temperature", () => {
    expect(feelsLikeF(captured)).toBe(28);
  });

  it.each([
    [null],
    [{ status: "unavailable" }],
    [{ status: "pending" }],
    [{ status: "captured", temperature_f: "28" }],
  ])("is null without a captured reading (%j)", (record) => {
    expect(feelsLikeF(record)).toBeNull();
  });
});
