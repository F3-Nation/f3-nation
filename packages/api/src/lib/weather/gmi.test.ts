import { describe, expect, it } from "vitest";

import { airTemperatureF, gloomMiseryIndex } from "./gmi";

describe("gloomMiseryIndex", () => {
  it.each([
    [28, 5, 9],
    [31, 1, 2],
    [31.4, 3, 4],
    [31.6, 3, 3],
    [-4, 10, 46],
    [32, 5, 5],
    [32.4, 5, 5],
    [32.5, 5, null],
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

describe("airTemperatureF", () => {
  const captured = {
    status: "captured",
    source: "nws",
    observed_at: "2026-12-02T10:51:00Z",
    temperature_f: 28,
  } as const;

  it("is the captured air temperature, whatever it felt like", () => {
    expect(airTemperatureF({ ...captured, feels_like_f: 19.4 })).toBe(28);
  });

  it.each([
    [null],
    [{ status: "unavailable" }],
    [{ status: "pending" }],
    [{ status: "captured", temperature_f: "28" }],
    [{ status: "captured", feels_like_f: 19.4 }],
  ])("is null without a captured reading (%j)", (record) => {
    expect(airTemperatureF(record)).toBeNull();
  });
});
