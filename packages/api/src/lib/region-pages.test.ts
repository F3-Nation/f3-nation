import { describe, expect, it } from "vitest";

import type { RegionPageWorkout, RegionPageWorkoutRow } from "./region-pages";
import {
  dedupeWorkouts,
  formatClockTime,
  formatTimeRange,
  httpUrlOrNull,
  normalizeEmail,
  normalizeFacebookUrl,
  normalizeInstagramUrl,
  normalizeTwitterUrl,
  regionSlug,
  summarizeRegionArea,
  toRegionPageRegion,
  toRegionPageWorkout,
  uniqueBySlug,
} from "./region-pages";

const row = (
  overrides: Partial<RegionPageWorkoutRow> = {},
): RegionPageWorkoutRow => ({
  id: 10,
  regionId: 1,
  name: "The Foundry",
  startDate: "2026-01-02",
  endDate: null,
  dayOfWeek: "friday",
  recurrencePattern: "weekly",
  recurrenceInterval: 1,
  indexWithinInterval: 1,
  startTime: "0515",
  endTime: "0600",
  description: "Meet in the lot",
  latitude: 35.2,
  longitude: -106.6,
  addressStreet: "2006 Grande Blvd SE",
  addressStreet2: null,
  addressCity: "Rio Rancho",
  addressState: "NM",
  addressZip: "87124",
  addressCountry: "US",
  eventTypeNames: ["Bootcamp"],
  ...overrides,
});

const workout = (
  overrides: Partial<RegionPageWorkout> = {},
): RegionPageWorkout => {
  const base = toRegionPageWorkout(row());
  if (!base) throw new Error("fixture row must be valid");
  return { ...base, ...overrides };
};

describe("regionSlug", () => {
  it("kebab-cases the region name", () => {
    expect(regionSlug("Albany, GA")).toBe("albany-ga");
    expect(regionSlug("ARCO")).toBe("arco");
    expect(regionSlug("Albuquerque")).toBe("albuquerque");
  });
});

describe("uniqueBySlug", () => {
  it("keeps the lowest-id region when names share a slug", () => {
    const result = uniqueBySlug([
      { id: 1, name: "Albany, GA" },
      { id: 2, name: "Albany GA" },
      { id: 3, name: "Boone" },
    ]);
    expect(result.map((r) => r.id)).toEqual([1, 3]);
  });
});

describe("social and contact normalization", () => {
  it("keeps only emails with an @", () => {
    expect(normalizeEmail(" pax@f3.com ")).toBe("pax@f3.com");
    expect(normalizeEmail("not-an-email")).toBeNull();
    expect(normalizeEmail(null)).toBeNull();
  });

  it.each([
    ["@F3ABQ", "https://x.com/F3ABQ"],
    ["F3ABQ", "https://x.com/F3ABQ"],
    ["https://twitter.com/F3ABQ", "https://x.com/F3ABQ"],
    ["https://www.x.com/@F3ABQ?s=21", "https://x.com/F3ABQ"],
    ["https://example.com/F3ABQ", null],
  ])("twitter %s -> %s", (input, expected) => {
    expect(normalizeTwitterUrl(input)).toBe(expected);
  });

  it.each([
    ["https://www.facebook.com/f3abq/", "https://facebook.com/f3abq"],
    [
      "https://facebook.com/profile.php?id=123",
      "https://facebook.com/profile.php?id=123",
    ],
    [
      "https://www.facebook.com/groups/f3abq/",
      "https://facebook.com/groups/f3abq",
    ],
    ["f3abq", null],
    ["facebook.com/f3abq", "https://facebook.com/f3abq"],
    ["https://evil.example/facebook.com/profile.php?id=123", null],
    ["https://facebook.com/profile.php?id=abc", null],
  ])("facebook %s -> %s", (input, expected) => {
    expect(normalizeFacebookUrl(input)).toBe(expected);
  });

  it.each([
    ["https://instagram.com/f3abq/", "https://instagram.com/f3abq"],
    ["@f3abq", "https://instagram.com/f3abq"],
    ["not a handle!", null],
  ])("instagram %s -> %s", (input, expected) => {
    expect(normalizeInstagramUrl(input)).toBe(expected);
  });
});

describe("httpUrlOrNull", () => {
  it.each([
    ["https://f3abq.com/", "https://f3abq.com/"],
    [" http://f3abq.com ", "http://f3abq.com"],
    ["javascript:alert(1)", null],
    ["data:text/html,hi", null],
    ["f3abq.com", null],
    [null, null],
  ])("%s -> %s", (input, expected) => {
    expect(httpUrlOrNull(input)).toBe(expected);
  });

  it("drops a javascript: URL dressed up as a Facebook profile", () => {
    expect(
      normalizeFacebookUrl("javascript:alert(1)//facebook.com/profile.php"),
    ).toBeNull();
  });
});

describe("time formatting", () => {
  it.each([
    ["0515", "5:15 AM"],
    ["05:15", "5:15 AM"],
    ["1200", "12:00 PM"],
    ["0000", "12:00 AM"],
    ["1830", "6:30 PM"],
    ["2460", "2460"],
    ["TBD", "TBD"],
  ])("formatClockTime(%s) = %s", (input, expected) => {
    expect(formatClockTime(input)).toBe(expected);
  });

  it("formats ranges and single times", () => {
    expect(formatTimeRange("0515", "0600")).toBe("5:15 AM - 6:00 AM");
    expect(formatTimeRange("0515", null)).toBe("5:15 AM");
    expect(formatTimeRange(null, "0600")).toBe("6:00 AM");
    expect(formatTimeRange(null, null)).toBe("");
  });
});

describe("toRegionPageWorkout", () => {
  it("shapes a query row as a workout", () => {
    expect(
      toRegionPageWorkout(row({ eventTypeNames: ["Run", "Ruck"] })),
    ).toEqual({
      id: "10",
      regionId: "1",
      name: "The Foundry",
      time: "5:15 AM - 6:00 AM",
      type: "Run",
      types: ["Run", "Ruck"],
      group: "friday",
      cadence: null,
      notes: "Meet in the lot",
      latitude: 35.2,
      longitude: -106.6,
      location: "2006 Grande Blvd SE, Rio Rancho, NM, 87124, US",
      city: "Rio Rancho",
      state: "NM",
      zip: "87124",
      country: "US",
    });
  });

  it("labels a workout that doesn't run every week", () => {
    expect(
      toRegionPageWorkout(
        row({ recurrencePattern: "monthly", indexWithinInterval: 3 }),
      )?.cadence,
    ).toBe("Monthly · 3rd Friday");
  });

  it("skips rows without an event type or day of week", () => {
    expect(toRegionPageWorkout(row({ eventTypeNames: [] }))).toBeNull();
    expect(toRegionPageWorkout(row({ eventTypeNames: null }))).toBeNull();
    expect(toRegionPageWorkout(row({ dayOfWeek: null }))).toBeNull();
  });
});

describe("dedupeWorkouts", () => {
  it("keeps the highest event id per schedule identity, sorted by name", () => {
    const older = row({ id: 5 });
    const newer = row({ id: 9 });
    const otherDay = row({ id: 3, dayOfWeek: "monday" });
    const alpha = row({ id: 1, name: "Alpha" });

    const result = dedupeWorkouts([newer, older, otherDay, alpha]);

    expect(result.map((w) => w.id)).toEqual(["1", "3", "9"]);
  });

  it("keeps same-named workouts at different times or places", () => {
    const result = dedupeWorkouts([
      row({ id: 1 }),
      row({ id: 2, startTime: "0600", endTime: "0700" }),
      row({ id: 3, addressStreet: "Somewhere else" }),
    ]);
    expect(result).toHaveLength(3);
  });

  it("leaves out rows that can't be shaped", () => {
    expect(dedupeWorkouts([row({ eventTypeNames: null })])).toEqual([]);
  });
});

describe("dedupeWorkouts by cadence", () => {
  it("keeps workouts that run on different weeks of the month", () => {
    const monthly = { recurrencePattern: "monthly" } as const;
    const result = dedupeWorkouts([
      row({ ...monthly, id: 1, indexWithinInterval: 1 }),
      row({ ...monthly, id: 2, indexWithinInterval: 3 }),
      row({ id: 3 }),
    ]);
    expect(result.map((w) => w.id)).toEqual(["1", "2", "3"]);
  });

  it.each<
    [string, Partial<RegionPageWorkoutRow>, Partial<RegionPageWorkoutRow>]
  >([
    [
      "weekly, whatever its week index",
      { indexWithinInterval: 1 },
      { indexWithinInterval: 0 },
    ],
    [
      "weekly, stored or left unset",
      { recurrencePattern: "weekly", recurrenceInterval: 1 },
      { recurrencePattern: null, recurrenceInterval: null },
    ],
    [
      "monthly, with the first week stored or left unset",
      { recurrencePattern: "monthly", indexWithinInterval: 1 },
      { recurrencePattern: "monthly", indexWithinInterval: null },
    ],
  ])("collapses one schedule stored two ways: %s", (_name, a, b) => {
    const result = dedupeWorkouts([row({ ...a, id: 1 }), row({ ...b, id: 2 })]);
    expect(result.map((w) => w.id)).toEqual(["2"]);
  });

  const everyOtherWeek = {
    recurrencePattern: "weekly",
    recurrenceInterval: 2,
  } as const;
  const everyOtherMonth = {
    recurrencePattern: "monthly",
    recurrenceInterval: 2,
  } as const;

  it.each<[string, Partial<RegionPageWorkoutRow>, string[], string | null]>([
    ["opposite weeks", everyOtherWeek, ["2026-01-02", "2026-01-09"], null],
    [
      "opposite weeks, one of them entered twice",
      everyOtherWeek,
      ["2026-01-02", "2026-01-02", "2026-01-09"],
      null,
    ],
    [
      "the same weeks",
      everyOtherWeek,
      ["2026-01-02", "2026-01-16"],
      "Every 2 weeks",
    ],
    [
      "two weeks of every three",
      { ...everyOtherWeek, recurrenceInterval: 3 },
      ["2026-01-02", "2026-01-09"],
      "Every 3 weeks",
    ],
    [
      "all three weeks of every three",
      { ...everyOtherWeek, recurrenceInterval: 3 },
      ["2026-01-02", "2026-01-09", "2026-01-16"],
      null,
    ],
    [
      "alternate months",
      everyOtherMonth,
      ["2026-01-01", "2026-02-01"],
      "Monthly · 1st Friday",
    ],
    [
      "the same months",
      everyOtherMonth,
      ["2026-01-01", "2026-03-01"],
      "Every 2 months · 1st Friday",
    ],
    [
      // Both run on the 5th Fridays of October 2026 and April 2027.
      "the same fifth weekdays, from starts in different months",
      { ...everyOtherMonth, indexWithinInterval: 5 },
      ["2026-02-01", "2026-08-01"],
      "5th Friday · every 2 months that have one",
    ],
  ])(
    "lists copies of a series on %s once, with a label true of them together",
    (_name, series, startDates, cadence) => {
      const result = dedupeWorkouts(
        startDates.map((startDate, i) =>
          row({ ...series, id: i + 1, startDate }),
        ),
      );
      expect(result.map((w) => [w.id, w.cadence])).toEqual([
        [String(startDates.length), cadence],
      ]);
    },
  );

  it.each([
    ["one ends", "2027-01-01", null, "Every 2 weeks"],
    ["the newest ends", null, "2027-01-01", "Every 2 weeks"],
    [
      "they end on different dates",
      "2027-01-01",
      "2027-06-30",
      "Every 2 weeks",
    ],
    ["they share an end date", "2099-12-31", "2099-12-31", null],
  ])(
    "combines opposite weeks only while both run: %s",
    (_name, olderEnd, newestEnd, cadence) => {
      const result = dedupeWorkouts([
        row({
          ...everyOtherWeek,
          id: 1,
          startDate: "2026-12-18",
          endDate: olderEnd,
        }),
        row({
          ...everyOtherWeek,
          id: 2,
          startDate: "2026-12-25",
          endDate: newestEnd,
        }),
      ]);
      expect(result.map((w) => [w.id, w.cadence])).toEqual([["2", cadence]]);
    },
  );

  it("keeps the newest label when a third copy ends on another date", () => {
    const endDate = "2027-01-31";
    const result = dedupeWorkouts([
      row({ ...everyOtherWeek, id: 1, startDate: "2026-12-18" }),
      row({ ...everyOtherWeek, id: 2, startDate: "2026-12-18", endDate }),
      row({ ...everyOtherWeek, id: 3, startDate: "2026-12-25", endDate }),
    ]);
    expect(result.map((w) => [w.id, w.cadence])).toEqual([
      ["3", "Every 2 weeks"],
    ]);
  });

  it("combines copies that skip more than two years at a time", () => {
    const copies = Array.from({ length: 25 }, (_, i) =>
      row({
        id: i + 1,
        recurrencePattern: "monthly",
        recurrenceInterval: 25,
        indexWithinInterval: 1,
        startDate: new Date(Date.UTC(2024, 10 + i, 1))
          .toISOString()
          .slice(0, 10),
      }),
    );
    expect(dedupeWorkouts(copies).map((w) => [w.id, w.cadence])).toEqual([
      ["25", "Monthly · 1st Friday"],
    ]);
  });

  it("collapses copies that fill every week into the same weekly workout", () => {
    const result = dedupeWorkouts([
      row({ id: 3 }),
      row({ ...everyOtherWeek, id: 1, startDate: "2026-01-02" }),
      row({ ...everyOtherWeek, id: 2, startDate: "2026-01-09" }),
    ]);
    expect(result.map((w) => [w.id, w.cadence])).toEqual([["3", null]]);
  });

  it("lists the higher id when combined copies collapse into a weekly workout", () => {
    const result = dedupeWorkouts([
      row({ id: 3 }),
      row({ ...everyOtherWeek, id: 4, startDate: "2026-01-02" }),
      row({ ...everyOtherWeek, id: 5, startDate: "2026-01-09" }),
    ]);
    expect(result.map((w) => [w.id, w.cadence])).toEqual([["5", null]]);
  });
});

describe("summarizeRegionArea", () => {
  it("reports no location when no workout has coordinates", () => {
    expect(
      summarizeRegionArea([workout({ latitude: null, longitude: null })]),
    ).toMatchObject({ latitude: null, longitude: null, zoom: null });
    expect(summarizeRegionArea([])).toEqual({
      city: null,
      state: null,
      zip: null,
      country: null,
      latitude: null,
      longitude: null,
      zoom: null,
    });
  });

  it("uses the most common zip's address and frames every pin", () => {
    const area = summarizeRegionArea([
      workout({
        zip: "87124",
        city: "Rio Rancho",
        latitude: 35,
        longitude: -107,
      }),
      workout({
        zip: "87111",
        city: "Albuquerque",
        latitude: 35.2,
        longitude: -106.5,
      }),
      workout({
        zip: "87111",
        city: "Albuquerque",
        latitude: 35.1,
        longitude: -106.6,
      }),
    ]);

    expect(area.city).toBe("Albuquerque");
    expect(area.zip).toBe("87111");
    expect(area.latitude).toBeCloseTo(35.1);
    expect(area.longitude).toBeCloseTo(-106.75);
    // floor(15.5 - log2(0.5° span * 1.4 padding * 111 km/°)) = 9.
    expect(area.zoom).toBe(9);
  });

  it("clamps a single pin to the closest zoom", () => {
    expect(summarizeRegionArea([workout()]).zoom).toBe(13);
  });
});

describe("toRegionPageRegion", () => {
  it("combines org fields, normalized socials and the workout area", () => {
    const region = toRegionPageRegion(
      {
        id: 28893,
        name: "Albuquerque",
        description: null,
        website: "https://www.f3abq.com/",
        logoUrl: "https://storage.googleapis.com/f3-logos/abq.png",
        email: "nope",
        facebook: null,
        twitter: "@F3ABQ",
        instagram: null,
      },
      [workout()],
    );

    expect(region).toMatchObject({
      id: "28893",
      slug: "albuquerque",
      image: "https://storage.googleapis.com/f3-logos/abq.png",
      email: null,
      twitter: "https://x.com/F3ABQ",
      workoutCount: 1,
      city: "Rio Rancho",
    });
  });
});
