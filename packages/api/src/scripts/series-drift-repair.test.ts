// What the queries find and write is tested against Postgres in
// src/__tests__/repair-series-drift.test.ts; these cover the logic around
// them.
import { describe, expect, it, vi } from "vitest";

import type {
  DriftedDate,
  RepairDeps,
  RepairPlan,
} from "./series-drift-repair";
import {
  askOrDecline,
  formatSummary,
  NO_OPTIONS,
  parseArgs,
  runRepair,
  samePlan,
  scheduleChanges,
  summarize,
} from "./series-drift-repair";

const date = (
  id: number,
  seriesId: number,
  fields: Partial<Omit<DriftedDate, "id" | "seriesId">>,
): DriftedDate => ({
  id,
  seriesId,
  startDate: "2027-01-04",
  sourceAo: 10,
  targetAo: 10,
  time: false,
  location: false,
  name: false,
  description: false,
  eventTypes: false,
  ...fields,
});

const plan = (parts: Partial<RepairPlan> = {}): RepairPlan => ({
  drifted: [],
  missing: [],
  offSchedule: [],
  deleted: [],
  held: [],
  ...parts,
});

describe("parseArgs", () => {
  it("defaults to a dry run over request series, nothing skipped", () => {
    expect(parseArgs([])).toEqual({ ...NO_OPTIONS, apply: false });
  });

  it("reads every flag", () => {
    expect(
      parseArgs([
        "--all-series",
        "--skip-location",
        "--skip-name",
        "--skip-ao",
        "--skip-description",
        "--skip-event-types",
        "--skip-schedule",
        "--apply",
      ]),
    ).toEqual({
      apply: true,
      allSeries: true,
      skipLocation: true,
      skipName: true,
      skipAo: true,
      skipDescription: true,
      skipEventTypes: true,
      skipSchedule: true,
    });
  });

  it("refuses an unknown argument", () => {
    expect(() => parseArgs(["--aply"])).toThrow(/Unknown argument: --aply/);
  });
});

describe("summarize and formatSummary", () => {
  const sample = plan({
    drifted: [
      date(1, 9, { time: true }),
      date(2, 2, { location: true }),
      date(3, 9, { name: true, eventTypes: true }),
    ],
    missing: [{ id: 0, targetAo: 10, seriesId: 9, startDate: "2027-01-04" }],
    offSchedule: [
      { id: 7, targetAo: 10, seriesId: 9, startDate: "2027-01-03" },
    ],
    deleted: [{ id: 8, targetAo: 10, seriesId: 4, startDate: "2027-01-03" }],
  });

  it("counts each kind of change per series in series order", () => {
    expect(summarize(sample).map(({ seriesId }) => seriesId)).toEqual([
      2, 4, 9,
    ]);
    expect(summarize(sample)[0]).not.toHaveProperty("org");
    expect(summarize(sample)[2]).toMatchObject({
      time: 1,
      name: 1,
      eventTypes: 1,
      missing: 1,
      offSchedule: 1,
      location: 0,
    });
  });

  it("prints series ids and counts only", () => {
    expect(formatSummary(sample, "would change")).toBe(
      "  series 2: location 1\n" +
        "  series 4: deleted-workout dates 1\n" +
        "  series 9: time 1, name 1, event types 1, new dates 1, off-schedule dates 1\n" +
        "3 series would change (time 1, location 1, name 1, event types 1, " +
        "new dates 1, off-schedule dates 1, deleted-workout dates 1). " +
        "3 dates get new values.",
    );
  });
});

describe("scheduleChanges", () => {
  // 2027-01-04 is a Monday.
  const monday = {
    targetAo: 10,
    reserved: [],
    id: 5,
    startDate: "2026-12-07",
    endDate: null,
    dayOfWeek: "monday" as const,
    recurrencePattern: "weekly" as const,
    recurrenceInterval: 1,
    indexWithinInterval: 1,
  };
  const row = (
    id: number,
    startDate: string,
    extra: Partial<{
      isActive: boolean;
      exception: string | null;
      slotDate: string | null;
    }> = {},
  ) => ({
    id,
    startDate,
    isActive: true,
    exception: null,
    slotDate: null,
    ...extra,
  });

  it("does not let an off-schedule exception turn a moved date into a schedule change", () => {
    expect(
      scheduleChanges(
        {
          ...monday,
          dates: [
            row(1, "2027-01-04"),
            row(2, "2027-01-12"),
            row(3, "2027-01-19", { exception: "closed" }),
            row(4, "2027-01-25"),
            row(5, "2027-02-01"),
          ],
        },
        "2027-01-04",
      ),
    ).toEqual({ missing: [], offSchedule: [] });
  });

  it("generates four years of dates for a series with none", () => {
    const { missing, offSchedule } = scheduleChanges(
      { ...monday, dates: [] },
      "2027-01-04",
    );
    expect(offSchedule).toEqual([]);
    expect(missing).toHaveLength(209);
    expect(missing[0]).toEqual({
      id: 0,
      targetAo: 10,
      seriesId: 5,
      startDate: "2027-01-04",
    });
  });

  it("generates no more than four years for a far-off end date", () => {
    const { missing } = scheduleChanges(
      { ...monday, endDate: "3000-01-01", dates: [] },
      "2027-01-04",
    );
    expect(missing).toHaveLength(209);
    expect(missing.at(-1)?.startDate).toBe("2030-12-30");
  });

  it("leaves a moved date and a gap alone when most dates are on schedule", () => {
    expect(
      scheduleChanges(
        {
          ...monday,
          dates: [
            row(1, "2027-01-04"),
            // An admin moved this week's date to Tuesday.
            row(2, "2027-01-12"),
            row(3, "2027-01-18"),
            // 2027-01-25 was deleted.
            row(4, "2027-02-01"),
          ],
        },
        "2027-01-04",
      ),
    ).toEqual({ missing: [], offSchedule: [] });
  });

  it("does not let a recorded move turn a second move into a schedule change", () => {
    expect(
      scheduleChanges(
        {
          ...monday,
          endDate: "2027-01-25",
          reserved: ["2027-01-04"],
          dates: [
            row(1, "2027-01-05", { slotDate: "2027-01-04" }),
            row(2, "2027-01-13"),
            row(3, "2027-01-18"),
            row(4, "2027-01-25"),
          ],
        },
        "2027-01-04",
      ),
    ).toEqual({ missing: [], offSchedule: [] });
  });

  it("counts two off-schedule dates among five unmoved workouts even with a recorded move", () => {
    const { missing, offSchedule } = scheduleChanges(
      {
        ...monday,
        reserved: ["2027-01-04"],
        dates: [
          row(1, "2027-01-05", { slotDate: "2027-01-04" }),
          row(2, "2027-01-13"),
          row(3, "2027-01-20"),
          row(4, "2027-01-25"),
          row(5, "2027-02-01"),
          row(6, "2027-02-08"),
        ],
      },
      "2027-01-04",
    );
    expect(missing.map((d) => d.startDate)).toEqual([
      "2027-01-11",
      "2027-01-18",
    ]);
    expect(offSchedule.map((d) => d.id)).toEqual([1, 2, 3]);
  });

  it("reserves the original slot even when the workout moved into the past", () => {
    const result = scheduleChanges(
      { ...monday, dates: [], reserved: ["2027-01-04"], endDate: "2027-01-11" },
      "2027-01-04",
    );
    expect(result.missing.map((d) => d.startDate)).toEqual(["2027-01-11"]);
  });

  it("stops at the series' end date", () => {
    const { missing, offSchedule } = scheduleChanges(
      {
        ...monday,
        endDate: "2027-01-11",
        dates: [row(1, "2027-01-18"), row(2, "2027-01-25")],
      },
      "2027-01-04",
    );
    expect(missing.map(({ startDate }) => startDate)).toEqual([
      "2027-01-04",
      "2027-01-11",
    ]);
    expect(offSchedule.map(({ id }) => id)).toEqual([1, 2]);
  });

  it("adds the dates a later end date calls for", () => {
    const { missing, offSchedule } = scheduleChanges(
      {
        ...monday,
        endDate: "2027-01-25",
        dates: [row(1, "2027-01-04"), row(2, "2027-01-11")],
      },
      "2027-01-04",
    );
    expect(offSchedule).toEqual([]);
    expect(missing.map(({ startDate }) => startDate)).toEqual([
      "2027-01-18",
      "2027-01-25",
    ]);
  });

  it("does not treat an earlier end date as a schedule change", () => {
    const { missing, offSchedule } = scheduleChanges(
      {
        ...monday,
        endDate: "2027-01-25",
        dates: [
          row(1, "2027-01-04"),
          // An admin moved this week's date to Tuesday; 2027-01-18 was deleted.
          row(2, "2027-01-12"),
          row(3, "2027-01-25"),
          row(4, "2027-02-01"),
          row(5, "2027-02-08"),
        ],
      },
      "2027-01-04",
    );
    expect(missing).toEqual([]);
    expect(offSchedule.map(({ id }) => id)).toEqual([4, 5]);
  });

  it("counts an off-schedule workout on the end date as reschedule evidence", () => {
    const { missing, offSchedule } = scheduleChanges(
      {
        ...monday,
        endDate: "2027-02-02",
        dates: [
          row(1, "2027-01-04"),
          row(2, "2027-01-11"),
          row(3, "2027-01-18"),
          row(4, "2027-01-26"),
          row(5, "2027-02-02"),
          row(6, "2027-02-08"),
        ],
      },
      "2027-01-04",
    );
    expect(missing.map(({ startDate }) => startDate)).toEqual([
      "2027-01-25",
      "2027-02-01",
    ]);
    expect(offSchedule.map(({ id }) => id)).toEqual([4, 5, 6]);
  });

  it("deactivates the dates after an earlier end date", () => {
    const { missing, offSchedule } = scheduleChanges(
      {
        ...monday,
        endDate: "2027-01-18",
        dates: [
          row(1, "2027-01-04"),
          row(2, "2027-01-11"),
          row(3, "2027-01-18"),
          row(4, "2027-01-25"),
          row(5, "2027-02-01", { exception: "closed" }),
        ],
      },
      "2027-01-04",
    );
    expect(missing).toEqual([]);
    expect(offSchedule.map(({ id }) => id)).toEqual([4]);
  });

  it("fills in the weeks between dates after a monthly series turns weekly", () => {
    const { missing, offSchedule } = scheduleChanges(
      {
        ...monday,
        dates: [
          row(1, "2027-01-04"),
          row(2, "2027-02-01"),
          row(3, "2027-03-01"),
        ],
      },
      "2027-01-04",
    );
    expect(offSchedule).toEqual([]);
    expect(missing.map(({ startDate }) => startDate)).toEqual([
      "2027-01-11",
      "2027-01-18",
      "2027-01-25",
      "2027-02-08",
      "2027-02-15",
      "2027-02-22",
    ]);
  });

  it("drops the off weeks after a weekly series turns every other week", () => {
    const { missing, offSchedule } = scheduleChanges(
      {
        ...monday,
        recurrenceInterval: 2,
        dates: [
          row(1, "2027-01-04"),
          row(2, "2027-01-11"),
          row(3, "2027-01-18"),
          row(4, "2027-01-25"),
          row(5, "2027-02-01"),
        ],
      },
      "2027-01-04",
    );
    expect(missing).toEqual([]);
    expect(offSchedule.map(({ id }) => id)).toEqual([2, 4]);
  });

  it("fills a postponed series' unreserved dates, and changes nothing once all are reserved", () => {
    const postponed = {
      ...monday,
      startDate: "2027-03-01",
      endDate: "2027-03-15",
      dates: [row(1, "2027-01-04")],
    };
    const partly = scheduleChanges(
      { ...postponed, reserved: ["2027-03-01", "2027-03-08"] },
      "2027-01-04",
    );
    expect(partly.missing.map(({ startDate }) => startDate)).toEqual([
      "2027-03-15",
    ]);
    expect(partly.offSchedule.map(({ id }) => id)).toEqual([1]);
    expect(
      scheduleChanges(
        { ...postponed, reserved: ["2027-03-01", "2027-03-08", "2027-03-15"] },
        "2027-01-04",
      ),
    ).toEqual({ missing: [], offSchedule: [] });
  });

  it("generates four years from a start after the latest date", () => {
    const { missing, offSchedule } = scheduleChanges(
      {
        ...monday,
        startDate: "2027-03-01",
        dates: [row(1, "2027-01-04"), row(2, "2027-01-11")],
      },
      "2027-01-04",
    );
    expect(offSchedule.map(({ id }) => id)).toEqual([1, 2]);
    expect(missing[0]?.startDate).toBe("2027-03-01");
    expect(missing.at(-1)?.startDate).toBe("2031-02-24");
  });

  it("moves a series to its new weekday, keeping exception and inactive dates", () => {
    const { missing, offSchedule } = scheduleChanges(
      {
        ...monday,
        dayOfWeek: "tuesday",
        startDate: "2026-12-08",
        dates: [
          row(1, "2027-01-04"),
          row(2, "2027-01-11", { exception: "closed" }),
          row(3, "2027-01-18", { isActive: false }),
        ],
      },
      "2027-01-04",
    );
    expect(offSchedule.map(({ id }) => id)).toEqual([1]);
    expect(missing.map(({ startDate }) => startDate)).toEqual([
      "2027-01-05",
      "2027-01-12",
    ]);
  });

  it("changes nothing for a series on its schedule", () => {
    expect(
      scheduleChanges(
        { ...monday, dates: [row(1, "2027-01-04"), row(2, "2027-01-11")] },
        "2027-01-04",
      ),
    ).toEqual({ missing: [], offSchedule: [] });
  });
});

describe("samePlan", () => {
  const base = plan({
    drifted: [date(1, 1, { time: true })],
    missing: [{ id: 0, targetAo: 10, seriesId: 1, startDate: "2027-01-04" }],
  });

  it("matches the same changes in any order", () => {
    expect(
      samePlan(base, plan({ missing: base.missing, drifted: base.drifted })),
    ).toBe(true);
  });

  it("differs when a date's drifted fields change", () => {
    expect(
      samePlan(
        base,
        plan({ ...base, drifted: [date(1, 1, { time: true, name: true })] }),
      ),
    ).toBe(false);
  });

  it("differs when a drifted date and its series moved to another AO", () => {
    const moved = date(1, 1, { time: true, sourceAo: 11, targetAo: 11 });
    expect(samePlan(base, plan({ ...base, drifted: [moved] }))).toBe(false);
  });

  it("compares the hold reason and withheld action independently", () => {
    const hold = {
      id: 5,
      seriesId: 1,
      action: "update",
      reason: "blast",
    } as const;
    const before = plan({ held: [hold] });
    expect(
      samePlan(before, plan({ held: [{ ...hold, reason: "attendance" }] })),
    ).toBe(false);
    expect(
      samePlan(before, plan({ held: [{ ...hold, action: "reschedule" }] })),
    ).toBe(false);
  });

  it("differs when a date moved to another series", () => {
    expect(
      samePlan(base, plan({ ...base, drifted: [date(1, 2, { time: true })] })),
    ).toBe(false);
    const off = plan({
      offSchedule: [
        { id: 3, targetAo: 10, seriesId: 1, startDate: "2027-01-04" },
      ],
    });
    expect(
      samePlan(
        off,
        plan({
          offSchedule: [
            { id: 3, targetAo: 10, seriesId: 2, startDate: "2027-01-04" },
          ],
        }),
      ),
    ).toBe(false);
  });

  it.each(["offSchedule", "deleted"] as const)(
    "rejects a different date or AO for a %s deactivation",
    (kind) => {
      const row = { id: 3, targetAo: 10, seriesId: 1, startDate: "2027-01-04" };
      const before = plan({ [kind]: [row] });
      for (const change of [{ startDate: "2027-01-05" }, { targetAo: 11 }]) {
        const after = plan({ [kind]: [{ ...row, ...change }] });
        expect(samePlan(before, after)).toBe(false);
      }
    },
  );

  it("differs when a change is added", () => {
    expect(
      samePlan(
        base,
        plan({
          ...base,
          deleted: [
            { id: 3, targetAo: 10, seriesId: 2, startDate: "2027-01-04" },
          ],
        }),
      ),
    ).toBe(false);
  });
});

describe("askOrDecline", () => {
  it("returns the typed answer", async () => {
    const prompt = {
      question: vi.fn(() => Promise.resolve("f3_prod")),
      once: vi.fn(),
    };
    await expect(askOrDecline(prompt, "Type f3_prod: ")).resolves.toBe(
      "f3_prod",
    );
    expect(prompt.question).toHaveBeenCalledWith("Type f3_prod: ");
  });

  it("answers empty when input closes before an answer", async () => {
    let close = () => undefined as void;
    const prompt = {
      // question() never settles once input has closed.
      question: () => new Promise<string>(() => undefined),
      once: (_event: "close", listener: () => void) => {
        close = listener;
      },
    };
    const answer = askOrDecline(prompt, "Type f3_prod: ");
    close();
    await expect(answer).resolves.toBe("");
  });
});

const planned = plan({
  drifted: [date(1, 46065, { time: true }), date(2, 46065, { time: true })],
  missing: [{ id: 0, targetAo: 10, seriesId: 7, startDate: "2027-01-04" }],
});

function makeDeps(overrides: Partial<RepairDeps> = {}) {
  const output: string[] = [];
  const repair = vi.fn((_options: unknown, _plan: RepairPlan) =>
    Promise.resolve(planned),
  );
  const deps: RepairDeps = {
    database: "f3_prod",
    isTTY: true,
    findDrift: vi.fn(() => Promise.resolve(planned)),
    inTransaction: vi.fn<RepairDeps["inTransaction"]>((fn) => fn(repair)),
    confirm: vi.fn(() => Promise.resolve("f3_prod")),
    print: (text) => output.push(text),
    ...overrides,
  };
  return { deps, repair, output };
}

const defaults = { ...NO_OPTIONS, apply: false };

describe("runRepair", () => {
  it("only reads on a dry run", async () => {
    const { deps, repair, output } = makeDeps();
    await expect(runRepair(defaults, deps)).resolves.toBe("dry-run");
    expect(deps.findDrift).toHaveBeenCalledWith(NO_OPTIONS);
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(repair).not.toHaveBeenCalled();
    expect(output.join("\n")).toContain(
      "2 series would change (time 2, new dates 1). 2 dates get new values.",
    );
  });

  it("reports that --skip-ao omits AO-only differences", async () => {
    const { deps, output } = makeDeps();
    await runRepair({ ...defaults, skipAo: true }, deps);
    expect(output[0]).toBe(
      "Database f3_prod, checking series named by an approved update request, not reporting AO-only differences.",
    );
  });

  it("passes the options through to the check and the write", async () => {
    const { deps, repair, output } = makeDeps();
    const options = {
      ...NO_OPTIONS,
      allSeries: true,
      skipLocation: true,
      skipSchedule: true,
    };
    await runRepair({ ...options, apply: true }, deps);
    expect(output[0]).toBe(
      "Database f3_prod, checking every series, leaving locations, the schedule alone.",
    );
    expect(deps.findDrift).toHaveBeenCalledWith(options);
    expect(repair).toHaveBeenCalledWith(options, planned);
  });

  it("reports holds by series and reason without prompting for a holds-only plan", async () => {
    const held = plan({
      held: [
        { id: 100, seriesId: 5, action: "update", reason: "attendance" },
        { id: 101, seriesId: 5, action: "update", reason: "attendance" },
        {
          id: 102,
          seriesId: 5,
          action: "off-schedule deactivation",
          reason: "blast",
        },
        {
          id: 103,
          seriesId: 5,
          action: "deleted-workout deactivation",
          reason: "attendance",
        },
      ],
    });
    const { deps, output } = makeDeps({
      findDrift: () => Promise.resolve(held),
    });
    expect(await runRepair({ ...defaults, apply: true }, deps)).toBe("nothing");
    expect(output.join("\n")).toContain(
      "series 5 held: attendance (update) 2, blast (off-schedule deactivation) 1, attendance (deleted-workout deactivation) 1",
    );
    expect(output.join("\n")).not.toContain("100");
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(deps.inTransaction).not.toHaveBeenCalled();
    expect(formatSummary({ ...planned, held: held.held }, "changed")).toContain(
      "series 5 held: attendance (update) 2, blast (off-schedule deactivation) 1, attendance (deleted-workout deactivation) 1",
    );
  });

  it("does nothing when nothing drifted", async () => {
    const { deps } = makeDeps({ findDrift: () => Promise.resolve(plan()) });
    await expect(runRepair({ ...defaults, apply: true }, deps)).resolves.toBe(
      "nothing",
    );
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(deps.inTransaction).not.toHaveBeenCalled();
  });

  it("refuses --apply without a terminal to confirm in", async () => {
    const { deps } = makeDeps({ isTTY: false });
    await expect(runRepair({ ...defaults, apply: true }, deps)).rejects.toThrow(
      /run it in a terminal/,
    );
    expect(deps.inTransaction).not.toHaveBeenCalled();
  });

  it("writes nothing unless the database name is typed", async () => {
    const { deps } = makeDeps({ confirm: () => Promise.resolve("f3_staging") });
    await expect(runRepair({ ...defaults, apply: true }, deps)).resolves.toBe(
      "declined",
    );
    expect(deps.inTransaction).not.toHaveBeenCalled();
  });

  it("applies the reviewed plan after the database name is typed", async () => {
    const { deps, repair, output } = makeDeps({
      confirm: () => Promise.resolve("  f3_prod\n"),
    });
    await expect(runRepair({ ...defaults, apply: true }, deps)).resolves.toBe(
      "applied",
    );
    expect(repair).toHaveBeenCalledWith(NO_OPTIONS, planned);
    expect(output.at(-1)).toContain("2 series changed");
  });

  it("prints no success count when the commit fails", async () => {
    const { deps, output } = makeDeps({
      inTransaction: async (fn) => {
        await fn(() => Promise.resolve(planned));
        throw new Error("connection lost during COMMIT");
      },
    });
    await expect(runRepair({ ...defaults, apply: true }, deps)).rejects.toThrow(
      /connection lost during COMMIT/,
    );
    expect(output.join("\n")).not.toContain("changed");
  });
});
