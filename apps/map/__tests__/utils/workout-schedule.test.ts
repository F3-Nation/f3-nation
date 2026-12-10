import { seriesScheduleDates } from "@acme/shared/app/series-schedule";
import { rrulestr } from "rrule";
import { describe, expect, it } from "vitest";

import type { GroupableEvent, IcsWorkout } from "~/utils/workout-schedule";
import {
  buildWorkoutIcs,
  canScheduleCalendar,
  durationMinutes,
  formatScheduleBanner,
  formatTimeRange,
  groupLocationWorkouts,
  safeExternalUrl,
} from "~/utils/workout-schedule";

const event = (overrides: Partial<GroupableEvent>): GroupableEvent => ({
  id: 1,
  name: "The Roost",
  dayOfWeek: "tuesday",
  startTime: "0515",
  endTime: "0600",
  eventTypes: [{ id: 1, name: "Bootcamp" }],
  aoName: "The Roost",
  ...overrides,
});

describe("formatTimeRange / durationMinutes", () => {
  it("shares one AM/PM within a period", () => {
    expect(formatTimeRange("0515", "0600")).toBe("5:15–6:00 AM");
  });
  it("keeps both across noon", () => {
    expect(formatTimeRange("1130", "1230")).toBe("11:30 AM–12:30 PM");
  });
  it("falls back to the start time alone", () => {
    expect(formatTimeRange("0515", null)).toBe("5:15 AM");
    expect(formatTimeRange(null, "0600")).toBeNull();
  });
  it("measures a workout", () => {
    expect(durationMinutes("0515", "0600")).toBe(45);
    expect(durationMinutes("0600", "0515")).toBeNull();
  });
});

describe("groupLocationWorkouts", () => {
  it("folds the same workout on several days into one, days in week order", () => {
    const groups = groupLocationWorkouts([
      event({ id: 2, dayOfWeek: "thursday" }),
      event({ id: 1, dayOfWeek: "tuesday" }),
      event({
        id: 3,
        name: "Havoc",
        aoName: "Havoc",
        dayOfWeek: "saturday",
        startTime: "0600",
        endTime: "0700",
      }),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({
      id: 2,
      days: ["tuesday", "thursday"],
    });
    expect(formatScheduleBanner(groups[0]!)).toBe("TUE / THU · 5:15–6:00 AM");
    expect(groups[1]?.days).toEqual(["saturday"]);
  });

  it("keeps different start times apart", () => {
    const groups = groupLocationWorkouts([
      event({ id: 1 }),
      event({ id: 2, dayOfWeek: "saturday", startTime: "0630" }),
    ]);
    expect(groups).toHaveLength(2);
  });

  it("keeps series with different end dates or future starts apart", () => {
    const groups = groupLocationWorkouts(
      [
        event({ id: 1, endDate: "2026-12-15" }),
        event({ id: 2, dayOfWeek: "thursday" }),
        event({ id: 3, dayOfWeek: "saturday", startDate: "2027-01-02" }),
        event({ id: 4, dayOfWeek: "friday", endDate: "2026-12-15" }),
      ],
      "2026-11-18",
    );
    expect(groups.map((g) => g.events.map((e) => e.id))).toEqual([
      [1, 4],
      [2],
      [3],
    ]);
    expect(groups[0]).toMatchObject({
      startDate: null,
      endDate: "2026-12-15",
    });
  });

  it("folds series that started on different past dates", () => {
    // Every series has a start date: the day it was created.
    const groups = groupLocationWorkouts(
      [
        event({ id: 1, startDate: "2025-01-07" }),
        event({ id: 2, dayOfWeek: "thursday", startDate: "2026-03-12" }),
      ],
      "2026-11-18",
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]?.days).toEqual(["tuesday", "thursday"]);
  });

  it("never folds one-off instances", () => {
    const groups = groupLocationWorkouts([
      event({ id: -5, dayOfWeek: "friday" }),
      event({ id: -6, dayOfWeek: "friday" }),
    ]);
    expect(groups.map((g) => g.id)).toEqual([-5, -6]);
  });

  it("keeps series apart when the name, AO, end time or types differ", () => {
    const apart = (overrides: Partial<GroupableEvent>) =>
      groupLocationWorkouts([
        event({ id: 1 }),
        event({ id: 2, dayOfWeek: "thursday", ...overrides }),
      ]);
    expect(apart({ name: "Havoc" })).toHaveLength(2);
    expect(apart({ aoName: "Havoc" })).toHaveLength(2);
    expect(apart({ endTime: "0630" })).toHaveLength(2);
    expect(apart({ eventTypes: [{ id: 2, name: "Ruck" }] })).toHaveLength(2);
  });

  it("folds the same types whatever order they are listed in", () => {
    const groups = groupLocationWorkouts([
      event({
        id: 1,
        eventTypes: [
          { id: 2, name: "Ruck" },
          { id: 1, name: "Bootcamp" },
        ],
      }),
      event({
        id: 2,
        dayOfWeek: "thursday",
        eventTypes: [
          { id: 1, name: "Bootcamp" },
          { id: 2, name: "Ruck" },
        ],
      }),
    ]);
    expect(groups).toHaveLength(1);
  });

  it("folds every-other-week days on the same beat and keeps the off week apart", () => {
    const sameBeat = groupLocationWorkouts(
      [
        event({
          id: 1,
          dayOfWeek: "tuesday",
          startDate: "2026-11-03",
          recurrenceInterval: 2,
        }),
        event({
          id: 2,
          dayOfWeek: "thursday",
          startDate: "2026-11-05",
          recurrenceInterval: 2,
        }),
      ],
      "2026-12-02",
    );
    expect(sameBeat).toHaveLength(1);

    // Nov 10 is the Tuesday between the Nov 3 series' meetings.
    const offBeat = groupLocationWorkouts(
      [
        event({
          id: 1,
          dayOfWeek: "tuesday",
          startDate: "2026-11-03",
          recurrenceInterval: 2,
        }),
        event({
          id: 2,
          dayOfWeek: "tuesday",
          startDate: "2026-11-10",
          recurrenceInterval: 2,
        }),
      ],
      "2026-12-02",
    );
    expect(offBeat).toHaveLength(2);
  });

  it("keeps a weekly series apart from a monthly one at the same time", () => {
    const groups = groupLocationWorkouts([
      event({ id: 1, recurrencePattern: "weekly" }),
      event({
        id: 2,
        dayOfWeek: "saturday",
        recurrencePattern: "monthly",
        indexWithinInterval: 1,
      }),
    ]);
    expect(groups).toHaveLength(2);
  });
});

describe("buildWorkoutIcs", () => {
  const workout: IcsWorkout = {
    id: 12,
    name: "The Roost, Bootcamp",
    days: ["tuesday", "thursday"],
    startTime: "0515",
    endTime: "0600",
    startDate: null,
    endDate: null,
    oneOff: false,
    location: "300 Columbia Ave; Chapin, SC",
    description: "Free and open to all men.",
    url: "https://map.f3nation.com/?locationId=3&eventId=12",
  };
  const lines = (ics: string) => ics.trimEnd().split("\r\n");

  it("repeats weekly on the workout's days from the next occurrence", () => {
    // 2026-11-18 is a Wednesday, so the next occurrence is Thursday the 19th.
    const out = lines(buildWorkoutIcs(workout, "2026-11-18"));
    expect(out).toContain("DTSTART:20261119T051500");
    expect(out).toContain("DTEND:20261119T060000");
    expect(out).toContain("RRULE:FREQ=WEEKLY;BYDAY=TU,TH");
    expect(out).toContain("SUMMARY:The Roost\\, Bootcamp");
    expect(out).toContain("LOCATION:300 Columbia Ave\\; Chapin\\, SC");
    expect(out[0]).toBe("BEGIN:VCALENDAR");
    expect(out.at(-1)).toBe("END:VCALENDAR");
  });

  it("starts on a series' future start date and stops at its end date", () => {
    const out = lines(
      buildWorkoutIcs(
        { ...workout, startDate: "2026-12-01", endDate: "2027-03-01" },
        "2026-11-18",
      ),
    );
    expect(out).toContain("DTSTART:20261201T051500");
    expect(out).toContain(
      "RRULE:FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20270301T235959",
    );
  });

  it("writes a one-off as a single event with an hour when it has no end", () => {
    const out = lines(
      buildWorkoutIcs(
        {
          ...workout,
          oneOff: true,
          days: ["friday"],
          startDate: "2026-11-27",
          startTime: "0700",
          endTime: null,
        },
        "2026-11-18",
      ),
    );
    expect(out).toContain("DTSTART:20261127T070000");
    expect(out).toContain("DTEND:20261127T080000");
    expect(out.some((l) => l.startsWith("RRULE"))).toBe(false);
  });

  it("writes one weekly event per schedule in a single file", () => {
    const ics = buildWorkoutIcs(
      [
        workout,
        {
          ...workout,
          id: 13,
          days: ["saturday"],
          startTime: "0630",
          endTime: "0730",
        },
      ],
      "2026-11-18",
    );
    const out = lines(ics);
    expect(out.filter((l) => l === "BEGIN:VCALENDAR")).toHaveLength(1);
    expect(out.filter((l) => l === "BEGIN:VEVENT")).toHaveLength(2);
    expect(out).toContain("UID:f3-workout-12@map.f3nation.com");
    expect(out).toContain("UID:f3-workout-13@map.f3nation.com");
    expect(out).toContain("RRULE:FREQ=WEEKLY;BYDAY=SA");
    expect(out).toContain("DTSTART:20261121T063000");
  });

  const change = (
    date: string,
    overrides: Partial<NonNullable<IcsWorkout["exceptions"]>[number]> = {},
  ) => ({
    date,
    closed: false,
    startTime: null,
    endTime: null,
    location: null,
    note: null,
    ...overrides,
  });
  /** Each VEVENT block, as its lines. */
  const events = (out: string[]) =>
    out
      .join("\n")
      .split("BEGIN:VEVENT\n")
      .slice(1)
      .map((block) => block.split("\n"));

  it("leaves out known closures at the schedule's start time", () => {
    const out = lines(
      buildWorkoutIcs(
        {
          ...workout,
          // Thu Nov 26 and Tue Dec 1 meet on the rule; Wed Nov 25 doesn't.
          exceptions: [
            change("2026-11-26", { closed: true }),
            change("2026-12-01", { closed: true }),
            change("2026-11-25", { closed: true }),
          ],
        },
        "2026-11-18",
      ),
    );
    expect(out.filter((l) => l.startsWith("EXDATE"))).toEqual([
      "EXDATE:20261126T051500",
      "EXDATE:20261201T051500",
    ]);
    // A closure off the rule has nothing to remove, so adds nothing either.
    expect(out.filter((l) => l === "BEGIN:VEVENT")).toHaveLength(1);
  });

  it("moves a known time change to its new time", () => {
    const out = lines(
      buildWorkoutIcs(
        {
          ...workout,
          exceptions: [change("2026-11-26", { startTime: "0600" })],
        },
        "2026-11-18",
      ),
    );
    expect(out.filter((l) => l === "BEGIN:VEVENT")).toHaveLength(2);
    expect(
      out.filter((l) => l === "UID:f3-workout-12@map.f3nation.com"),
    ).toHaveLength(2);
    const override = out.slice(out.lastIndexOf("BEGIN:VEVENT"));
    expect(override).toContain("RECURRENCE-ID:20261126T051500");
    expect(override).toContain("DTSTART:20261126T060000");
    // No end given: keeps the schedule's 45 minutes.
    expect(override).toContain("DTEND:20261126T064500");
    expect(override.some((l) => l.startsWith("RRULE"))).toBe(false);
  });

  it("writes a date held elsewhere, or with a note, as that date's own event", () => {
    const [, away, noted] = events(
      lines(
        buildWorkoutIcs(
          {
            ...workout,
            exceptions: [
              change("2026-11-26", { location: "9 Elm St, Chapin, SC" }),
              change("2026-12-01", { note: "Bring a ruck" }),
            ],
          },
          "2026-11-18",
        ),
      ),
    );
    expect(away).toContain("RECURRENCE-ID:20261126T051500");
    expect(away).toContain("DTSTART:20261126T051500");
    expect(away).toContain("LOCATION:9 Elm St\\, Chapin\\, SC");
    expect(noted).toContain("RECURRENCE-ID:20261201T051500");
    expect(noted).toContain("LOCATION:300 Columbia Ave\\; Chapin\\, SC");
    expect(noted).toContain(
      "DESCRIPTION:Bring a ruck\\n\\nFree and open to all men.",
    );
  });

  it("adds a moved date off the weekly days as an extra event", () => {
    const blocks = events(
      lines(
        buildWorkoutIcs(
          {
            ...workout,
            // Wednesday: not one of the rule's days.
            exceptions: [change("2026-11-25", { startTime: "0600" })],
          },
          "2026-11-18",
        ),
      ),
    );
    expect(blocks).toHaveLength(2);
    const extra = blocks[1]!;
    expect(extra).toContain("UID:f3-workout-12-20261125@map.f3nation.com");
    expect(extra).toContain("DTSTART:20261125T060000");
    expect(extra.some((l) => l.startsWith("RECURRENCE-ID"))).toBe(false);
  });

  it("ignores changes for a one-off", () => {
    const out = lines(
      buildWorkoutIcs(
        {
          ...workout,
          oneOff: true,
          startDate: "2026-11-26",
          exceptions: [change("2026-11-26", { closed: true })],
        },
        "2026-11-18",
      ),
    );
    expect(out.some((l) => l.startsWith("EXDATE"))).toBe(false);
  });

  it("writes a one-off as its one event even with a change on its date", () => {
    const out = lines(
      buildWorkoutIcs(
        {
          ...workout,
          oneOff: true,
          startDate: "2026-11-26",
          exceptions: [
            change("2026-11-26", { startTime: "0700", note: "Bring a ruck" }),
          ],
        },
        "2026-11-18",
      ),
    );
    expect(out.filter((l) => l === "BEGIN:VEVENT")).toHaveLength(1);
    expect(out).toContain("DTSTART:20261126T051500");
    expect(out).toContain("DTEND:20261126T060000");
  });

  it("keeps an explicit end past midnight, on the next day", () => {
    const out = lines(
      buildWorkoutIcs(
        {
          ...workout,
          startTime: "2300",
          endTime: "0030",
          exceptions: [
            change("2026-11-26", { startTime: "2200", endTime: "0100" }),
          ],
        },
        "2026-11-18",
      ),
    );
    // The schedule: Thu Nov 19, 11:00 PM to 12:30 AM.
    expect(out).toContain("DTSTART:20261119T230000");
    expect(out).toContain("DTEND:20261120T003000");
    // The change: Thu Nov 26, 10:00 PM to 1:00 AM.
    const override = out.slice(out.lastIndexOf("BEGIN:VEVENT"));
    expect(override).toContain("DTSTART:20261126T220000");
    expect(override).toContain("DTEND:20261127T010000");
  });

  it("ends a late workout on the next day instead of writing hour 24", () => {
    const out = lines(
      buildWorkoutIcs(
        { ...workout, startTime: "2330", endTime: null },
        "2026-11-18",
      ),
    );
    expect(out).toContain("DTSTART:20261119T233000");
    expect(out).toContain("DTEND:20261120T003000");
  });

  it("starts a first-Saturday series on the next first Saturday, not the next Saturday", () => {
    // 2026-11-18 is a Wednesday. The next Saturday, Nov 21, is the third of
    // the month. The series meets on the first, which is Dec 5.
    const out = lines(
      buildWorkoutIcs(
        {
          ...workout,
          days: ["saturday"],
          startTime: "0630",
          endTime: "0730",
          startDate: "2026-11-07",
          recurrencePattern: "monthly",
          indexWithinInterval: 1,
        },
        "2026-11-18",
      ),
    );
    expect(out).toContain("RRULE:FREQ=MONTHLY;BYDAY=1SA");
    expect(out).toContain("DTSTART:20261205T063000");
    expect(out.some((line) => line.startsWith("DTSTART:20261121"))).toBe(false);
  });

  it("keeps a biweekly Tuesday on its own weeks when opened mid-gap", () => {
    // Started Tuesday Nov 3, opened Wednesday Dec 2. The next real meeting
    // is Dec 15; Dec 8 is the week it skips.
    const out = lines(
      buildWorkoutIcs(
        {
          ...workout,
          days: ["tuesday"],
          startDate: "2026-11-03",
          recurrenceInterval: 2,
        },
        "2026-12-02",
      ),
    );
    expect(out).toContain("RRULE:FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=TU");
    expect(out).toContain("DTSTART:20261215T051500");
    expect(out.some((line) => line.startsWith("DTSTART:20261208"))).toBe(false);
  });

  it("excludes a closure on a biweekly series' own week only", () => {
    const out = lines(
      buildWorkoutIcs(
        {
          ...workout,
          days: ["tuesday"],
          startDate: "2026-11-03",
          recurrenceInterval: 2,
          exceptions: [
            change("2026-12-15", { closed: true }),
            change("2026-12-08", { closed: true }),
          ],
        },
        "2026-11-18",
      ),
    );
    expect(out).toContain("DTSTART:20261201T051500");
    expect(out.filter((line) => line.startsWith("EXDATE"))).toEqual([
      "EXDATE:20261215T051500",
    ]);
  });

  it("keeps folded every-nth-week days on the Sunday-start beat", () => {
    // Opened Thursday Dec 10. A Sunday from Nov 1 and a Tuesday from Nov 3
    // share one Sunday-start week, so the file's first date is Dec 13.
    // Without WKST, calendars start weeks on Monday and that rule expands
    // to Dec 13, Dec 22, Dec 27 and Jan 5. The app meets Dec 13, Dec 15,
    // Dec 27 and Dec 29. Saturday Nov 7 shares the Nov 1 week too.
    const today = "2026-12-10";
    const through = "2028-12-10";
    const folds = [
      [
        event({
          id: 1,
          dayOfWeek: "sunday",
          startDate: "2026-11-01",
          recurrenceInterval: 2,
        }),
        event({
          id: 2,
          dayOfWeek: "tuesday",
          startDate: "2026-11-03",
          recurrenceInterval: 2,
        }),
      ],
      [
        event({
          id: 1,
          dayOfWeek: "saturday",
          startDate: "2026-11-07",
          recurrenceInterval: 2,
        }),
        event({
          id: 2,
          dayOfWeek: "sunday",
          startDate: "2026-11-01",
          recurrenceInterval: 2,
        }),
      ],
    ];

    for (const events of folds) {
      const groups = groupLocationWorkouts(events, today);
      expect(groups).toHaveLength(1);
      const group = groups[0];
      if (!group) throw new Error("expected one folded group");
      const first = group.events[0];
      if (!first?.startDate) throw new Error("expected a series start");
      const ics = buildWorkoutIcs(
        {
          id: group.id,
          name: group.name,
          days: group.days,
          startTime: group.startTime ?? "0515",
          endTime: group.endTime,
          startDate: first.startDate,
          endDate: group.endDate,
          oneOff: false,
          location: null,
          description: "Free and open to all men.",
          url: "https://map.f3nation.com/?locationId=3",
          recurrencePattern: first.recurrencePattern ?? "weekly",
          recurrenceInterval: first.recurrenceInterval,
          dayStarts: group.events.flatMap((item) =>
            item.dayOfWeek && item.startDate
              ? [
                  {
                    day: item.dayOfWeek,
                    startDate: item.startDate,
                    endDate: item.endDate,
                  },
                ]
              : [],
          ),
        },
        today,
      );
      const unfolded = ics.replaceAll("\r\n ", "");
      expect(unfolded).toContain("WKST=SU");
      const stamp = /DTSTART:(\d{8})T/.exec(unfolded)?.[1];
      const rule = /RRULE:[^\r\n]+/.exec(unfolded)?.[0];
      if (!stamp || !rule) throw new Error("expected a repeating event");
      const start = new Date(
        Date.UTC(
          Number(stamp.slice(0, 4)),
          Number(stamp.slice(4, 6)) - 1,
          Number(stamp.slice(6, 8)),
        ),
      );
      const end = new Date(`${through}T00:00:00Z`);
      const expanded = rrulestr(`DTSTART:${stamp}T000000Z\n${rule}`)
        .between(start, end, true)
        .map((date) => date.toISOString().slice(0, 10));
      const expected = [
        ...new Set(
          events.flatMap((item) => {
            if (!item.dayOfWeek || !item.startDate) return [];
            return seriesScheduleDates(
              {
                startDate: item.startDate,
                endDate: item.endDate ?? null,
                dayOfWeek: item.dayOfWeek,
                recurrencePattern: item.recurrencePattern ?? null,
                recurrenceInterval: item.recurrenceInterval ?? null,
                indexWithinInterval: item.indexWithinInterval ?? null,
              },
              2,
              today,
            );
          }),
        ),
      ]
        .filter((date) => date <= through)
        .sort();
      expect(expected.length).toBeGreaterThan(0);
      expect(expanded).toEqual(expected);
    }
  });

  it("emits no event when a monthly series has no dates left", () => {
    // Dec 5 2026 is the first Saturday. The next one is Jan 2, after the
    // series ends, so a file opened Dec 10 must not invent Dec 12.
    const ics = buildWorkoutIcs(
      {
        ...workout,
        days: ["saturday"],
        startTime: "0630",
        endTime: "0730",
        startDate: "2026-11-07",
        endDate: "2026-12-20",
        recurrencePattern: "monthly",
        recurrenceInterval: 1,
        indexWithinInterval: 1,
      },
      "2026-12-10",
    );
    expect(ics).not.toContain("BEGIN:VEVENT");
    expect(
      canScheduleCalendar(
        [
          {
            id: 12,
            dayOfWeek: "saturday",
            startDate: "2026-11-07",
            endDate: "2026-12-20",
            recurrencePattern: "monthly",
            recurrenceInterval: 1,
            indexWithinInterval: 1,
          },
        ],
        "2026-12-10",
      ),
    ).toBe(false);
  });

  it("lists every-other fifth Saturday instead of counting calendar months", () => {
    // Jan 30 2027 is a fifth Saturday. February through April have no fifth
    // Saturday, so the schedule skips May 29 and next meets July 31. A
    // monthly interval of 2 counts those empty months and lands on May 29.
    const today = "2027-01-01";
    const schedule = {
      startDate: "2027-01-30",
      endDate: "2028-01-31",
      dayOfWeek: "saturday" as const,
      recurrencePattern: "monthly" as const,
      recurrenceInterval: 2,
      indexWithinInterval: 5,
    };
    const expected = seriesScheduleDates(schedule, 4, today);
    expect(expected).toContain("2027-01-30");
    expect(expected).toContain("2027-07-31");
    expect(expected).not.toContain("2027-05-29");

    const ics = buildWorkoutIcs(
      {
        ...workout,
        days: ["saturday"],
        startTime: "0630",
        endTime: "0730",
        startDate: schedule.startDate,
        endDate: schedule.endDate,
        recurrencePattern: "monthly",
        recurrenceInterval: 2,
        indexWithinInterval: 5,
        exceptions: [
          change("2027-07-31", { closed: true }),
          change("2028-01-29", { startTime: "0700", endTime: "0800" }),
        ],
      },
      today,
    );
    const unfolded = ics.replaceAll("\r\n ", "");
    expect(unfolded).not.toContain("RRULE:");
    const main = unfolded.split("BEGIN:VEVENT")[1] ?? "";
    const stamps = [...main.matchAll(/(?:DTSTART|RDATE):([0-9T,]+)/g)].flatMap(
      (match) => (match[1] ?? "").split(","),
    );
    const excluded = new Set(
      [...main.matchAll(/EXDATE:(\d{8})T/g)].map((match) => match[1]),
    );
    const dates = stamps
      .map((stamp) => {
        const day = stamp.slice(0, 8);
        return `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}`;
      })
      .filter((date) => !excluded.has(date.replaceAll("-", "")))
      .sort();
    expect(dates).toEqual(expected.filter((date) => date !== "2027-07-31"));
    expect(unfolded).toContain("EXDATE:20270731T063000");
    expect(unfolded).toContain("RECURRENCE-ID:20280129T063000");
    expect(unfolded).toContain("DTSTART:20280129T070000");
  });

  it("keeps a calendar button when a sibling series still meets", () => {
    const today = "2026-12-10";
    const ended = {
      id: 1,
      dayOfWeek: "saturday" as const,
      startDate: "2026-11-07",
      endDate: "2026-12-20",
      recurrencePattern: "monthly" as const,
      recurrenceInterval: 1,
      indexWithinInterval: 1,
    };
    const weekly = {
      id: 2,
      dayOfWeek: "tuesday" as const,
      startDate: "2026-11-03",
      endDate: null,
      recurrencePattern: "weekly" as const,
      recurrenceInterval: 1,
      indexWithinInterval: null,
    };
    expect(canScheduleCalendar([ended, weekly], today)).toBe(true);
    const ics = buildWorkoutIcs(
      [
        {
          ...workout,
          id: 1,
          days: ["saturday"],
          startTime: "0630",
          endTime: "0730",
          startDate: ended.startDate,
          endDate: ended.endDate,
          recurrencePattern: "monthly",
          recurrenceInterval: 1,
          indexWithinInterval: 1,
        },
        {
          ...workout,
          id: 2,
          days: ["tuesday"],
          startTime: "0515",
          endTime: "0600",
          startDate: weekly.startDate,
          endDate: null,
          recurrencePattern: "weekly",
          recurrenceInterval: 1,
        },
      ],
      today,
    );
    expect(ics).toContain("RRULE:FREQ=WEEKLY;BYDAY=TU");
    expect(ics).not.toContain("FREQ=MONTHLY");
    expect(ics).not.toContain("DTSTART:20261212");
  });

  it("does not export a weekly sibling whose next day is after it ends", () => {
    // Thursday Dec 10. The weekly series' next Tuesday is Dec 15, and it
    // ends Monday Dec 14, which is still ahead of today. The monthly sibling
    // already held its last meeting. Neither belongs in the file.
    const today = "2026-12-10";
    const ended = {
      id: 1,
      dayOfWeek: "saturday" as const,
      startDate: "2026-11-07",
      endDate: "2026-12-20",
      recurrencePattern: "monthly" as const,
      recurrenceInterval: 1,
      indexWithinInterval: 1,
    };
    const weekly = {
      id: 2,
      dayOfWeek: "tuesday" as const,
      startDate: "2026-11-03",
      endDate: "2026-12-14",
      recurrencePattern: "weekly" as const,
      recurrenceInterval: 1,
      indexWithinInterval: null,
    };
    expect(canScheduleCalendar([ended, weekly], today)).toBe(false);
    const ics = buildWorkoutIcs(
      [
        {
          ...workout,
          id: 1,
          days: ["saturday"],
          startTime: "0630",
          endTime: "0730",
          startDate: ended.startDate,
          endDate: ended.endDate,
          recurrencePattern: "monthly",
          recurrenceInterval: 1,
          indexWithinInterval: 1,
        },
        {
          ...workout,
          id: 2,
          days: ["tuesday"],
          startTime: "0515",
          endTime: "0600",
          startDate: weekly.startDate,
          endDate: weekly.endDate,
          recurrencePattern: "weekly",
          recurrenceInterval: 1,
        },
      ],
      today,
    );
    expect(ics).not.toContain("BEGIN:VEVENT");
    expect(ics).not.toContain("DTSTART:20261215");
    const stillMeets = buildWorkoutIcs(
      {
        ...workout,
        id: 2,
        days: ["tuesday"],
        startDate: weekly.startDate,
        endDate: "2026-12-15",
        recurrencePattern: "weekly",
        recurrenceInterval: 1,
      },
      today,
    );
    expect(stillMeets).toContain("DTSTART:20261215T051500");
    expect(stillMeets).toContain("RRULE:FREQ=WEEKLY;BYDAY=TU");
  });

  it("exports both beats of alternating every-other fifth Saturdays", () => {
    // Jan 30 and May 29 2027 are both fifth Saturdays, and both fall in an
    // even calendar month. Once both starts are in the past, month parity
    // folds them. They meet on opposite beats: January's series skips May 29,
    // and May's series skips July 31.
    const today = "2027-06-01";
    const through = "2028-01-31";
    const january = event({
      id: 1,
      dayOfWeek: "saturday",
      startTime: "0630",
      endTime: "0730",
      startDate: "2027-01-30",
      endDate: through,
      recurrencePattern: "monthly",
      recurrenceInterval: 2,
      indexWithinInterval: 5,
    });
    const may = event({
      id: 2,
      dayOfWeek: "saturday",
      startTime: "0630",
      endTime: "0730",
      startDate: "2027-05-29",
      endDate: through,
      recurrencePattern: "monthly",
      recurrenceInterval: 2,
      indexWithinInterval: 5,
    });
    const groups = groupLocationWorkouts([january, may], today);
    expect(groups).toHaveLength(2);
    const ics = buildWorkoutIcs(
      groups.map((group) => {
        const first = group.events[0];
        if (!first?.startDate) throw new Error("expected a series start");
        return {
          id: group.id,
          name: group.name,
          days: group.days,
          startTime: group.startTime ?? "0630",
          endTime: group.endTime,
          startDate: first.startDate,
          endDate: group.endDate,
          oneOff: false,
          location: null,
          description: "Free and open to all men.",
          url: "https://map.f3nation.com/?locationId=3",
          recurrencePattern: first.recurrencePattern ?? "monthly",
          recurrenceInterval: first.recurrenceInterval,
          indexWithinInterval: first.indexWithinInterval,
          dayStarts: group.events.flatMap((item) =>
            item.dayOfWeek && item.startDate
              ? [
                  {
                    day: item.dayOfWeek,
                    startDate: item.startDate,
                    endDate: item.endDate,
                  },
                ]
              : [],
          ),
        };
      }),
      today,
    );
    const unfolded = ics.replaceAll("\r\n ", "");
    const dates = [...unfolded.matchAll(/(?:DTSTART|RDATE):([0-9T,]+)/g)]
      .flatMap((match) => (match[1] ?? "").split(","))
      .map((stamp) => {
        const day = stamp.slice(0, 8);
        return `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}`;
      })
      .sort();
    const expected = [january, may]
      .flatMap((item) => {
        if (!item.dayOfWeek || !item.startDate) return [];
        return seriesScheduleDates(
          {
            startDate: item.startDate,
            endDate: item.endDate ?? null,
            dayOfWeek: item.dayOfWeek,
            recurrencePattern: item.recurrencePattern ?? null,
            recurrenceInterval: item.recurrenceInterval ?? null,
            indexWithinInterval: item.indexWithinInterval ?? null,
          },
          4,
          today,
        );
      })
      .sort();
    expect(expected).toEqual(
      expect.arrayContaining(["2027-07-31", "2027-10-30", "2028-01-29"]),
    );
    expect(dates).toEqual(expected);
  });

  it("keeps a moved meeting when the series has no regular dates left", () => {
    const today = "2026-12-10";
    const series = {
      id: 12,
      dayOfWeek: "saturday" as const,
      startDate: "2026-11-07",
      endDate: "2026-12-20",
      recurrencePattern: "monthly" as const,
      recurrenceInterval: 1,
      indexWithinInterval: 1,
    };
    const ics = buildWorkoutIcs(
      {
        ...workout,
        ...series,
        days: ["saturday"],
        startTime: "0630",
        endTime: "0730",
        location: "The Park",
        exceptions: [
          change("2026-12-13", {
            startTime: "0700",
            endTime: "0800",
            location: "The Gym",
            note: "Moved off Saturday",
          }),
        ],
      },
      today,
    );
    expect(ics).not.toContain("RRULE:");
    expect(ics).toContain("DTSTART:20261213T070000");
    expect(ics).toContain("DTEND:20261213T080000");
    expect(ics).toContain("LOCATION:The Gym");
    expect(ics).toContain("Moved off Saturday");
    expect(ics).not.toContain("RECURRENCE-ID");
    expect(ics).not.toContain("DTSTART:20261212");
    expect(
      canScheduleCalendar(
        [{ ...series, exceptions: [{ date: "2026-12-13", closed: false }] }],
        today,
      ),
    ).toBe(true);
    expect(
      canScheduleCalendar(
        [{ ...series, exceptions: [{ date: "2026-12-13", closed: true }] }],
        today,
      ),
    ).toBe(false);
  });

  it("repeats every other week and on the first Saturday of the month", () => {
    const biweekly = lines(
      buildWorkoutIcs(
        { ...workout, recurrencePattern: "weekly", recurrenceInterval: 2 },
        "2026-11-18",
      ),
    );
    expect(biweekly).toContain(
      "RRULE:FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=TU,TH",
    );
    const monthly = lines(
      buildWorkoutIcs(
        {
          ...workout,
          days: ["saturday"],
          recurrencePattern: "monthly",
          indexWithinInterval: 1,
        },
        "2026-11-18",
      ),
    );
    expect(monthly).toContain("RRULE:FREQ=MONTHLY;BYDAY=1SA");
  });

  it("drops a carriage return so a note cannot start a new property, and folds long lines", () => {
    const description = `${"Meet at the usual spot. ".repeat(20)}Bring water.`;
    const ics = buildWorkoutIcs(
      { ...workout, name: "Bootcamp\rBEGIN:VALARM", description },
      "2026-11-18",
    );
    const physical = ics.split("\r\n").filter((line) => line.length > 0);
    expect(physical.some((line) => line.startsWith("BEGIN:VALARM"))).toBe(
      false,
    );
    for (const line of physical) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    const unfolded = ics.replaceAll("\r\n ", "");
    expect(unfolded).toContain(`DESCRIPTION:${description}`);
  });

  it("does not attach a change that falls outside the rule's dates", () => {
    const afterEnd = buildWorkoutIcs(
      {
        ...workout,
        endDate: "2026-11-30",
        exceptions: [
          change("2026-12-03", { startTime: "0700" }),
          change("2026-12-01", { closed: true }),
        ],
      },
      "2026-11-18",
    );
    expect(afterEnd).toContain("DTSTART:20261203T070000");
    expect(afterEnd).not.toContain("RECURRENCE-ID:");
    expect(afterEnd).not.toContain("EXDATE:20261201");

    const beforeFirst = buildWorkoutIcs(
      {
        ...workout,
        exceptions: [change("2026-11-17", { startTime: "0700" })],
      },
      "2026-11-18",
    );
    expect(beforeFirst).toContain("DTSTART:20261117T070000");
    expect(beforeFirst).not.toContain("RECURRENCE-ID:");
  });
});

describe("safeExternalUrl", () => {
  it.each([
    ["https://theroost.example", "https://theroost.example/"],
    ["theroost.example/ao", "https://theroost.example/ao"],
    ["javascript:alert(1)", null],
    ["ftp://files.example", null],
    ["not a url", null],
    ["", null],
    [null, null],
  ])("%s → %s", (input, expected) => {
    expect(safeExternalUrl(input)).toBe(expected);
  });
});
