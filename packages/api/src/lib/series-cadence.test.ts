import { describe, expect, it } from "vitest";

import { formatSeriesCadence } from "@acme/shared/app/series-schedule";

const cadence = (
  overrides: Partial<Parameters<typeof formatSeriesCadence>[0]> = {},
) =>
  formatSeriesCadence({
    dayOfWeek: "wednesday",
    recurrencePattern: "weekly",
    recurrenceInterval: 1,
    indexWithinInterval: 1,
    ...overrides,
  });

describe("formatSeriesCadence", () => {
  it("has no label for a series that runs every week", () => {
    expect(cadence()).toBeNull();
    expect(
      cadence({
        recurrencePattern: null,
        recurrenceInterval: null,
        indexWithinInterval: null,
      }),
    ).toBeNull();
    // The generator treats an interval below 1 as every week.
    expect(cadence({ recurrenceInterval: 0 })).toBeNull();
  });

  it("labels a series that skips weeks, whatever its week of the month", () => {
    expect(cadence({ recurrenceInterval: 2 })).toBe("Every 2 weeks");
    expect(cadence({ recurrencePattern: null, recurrenceInterval: 3 })).toBe(
      "Every 3 weeks",
    );
    expect(cadence({ recurrenceInterval: 2, indexWithinInterval: 0 })).toBe(
      "Every 2 weeks",
    );
  });

  it.each([
    [1, "Monthly · 1st Wednesday"],
    [2, "Monthly · 2nd Wednesday"],
    [3, "Monthly · 3rd Wednesday"],
    [4, "Monthly · 4th Wednesday"],
    [0, "Monthly · last Wednesday"],
    [null, "Monthly · 1st Wednesday"],
  ])("labels a monthly series with week index %s", (index, label) => {
    expect(
      cadence({ recurrencePattern: "monthly", indexWithinInterval: index }),
    ).toBe(label);
  });

  it("labels a series that skips months", () => {
    expect(
      cadence({
        dayOfWeek: "monday",
        recurrencePattern: "monthly",
        recurrenceInterval: 2,
      }),
    ).toBe("Every 2 months · 1st Monday");
  });

  it("doesn't call a fifth weekday monthly, since most months have none", () => {
    const fifth = {
      recurrencePattern: "monthly",
      indexWithinInterval: 5,
    } as const;
    expect(cadence(fifth)).toBe("5th Wednesday");
    expect(cadence({ ...fifth, recurrenceInterval: 2 })).toBe(
      "5th Wednesday · every 2 months that have one",
    );
  });

  it("leaves out a week of the month it can't name", () => {
    expect(
      cadence({ recurrencePattern: "monthly", indexWithinInterval: 6 }),
    ).toBe("Monthly");
    expect(
      cadence({
        dayOfWeek: null,
        recurrencePattern: "monthly",
        recurrenceInterval: 2,
      }),
    ).toBe("Every 2 months");
  });
});
