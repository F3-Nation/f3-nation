import type postgres from "postgres";
import { describe, expect, it, vi } from "vitest";

import type { DriftedDate, RepairDeps } from "./repair-series-drift-lib";
import {
  AUDIT_SOURCE,
  connectionDeps,
  findDrift,
  formatSummary,
  parseArgs,
  repairDrift,
  runRepair,
  summarize,
} from "./repair-series-drift-lib";

interface Fragment {
  text: string;
  values: unknown[];
}

const isFragment = (value: unknown): value is Fragment =>
  typeof value === "object" && value !== null && "text" in value;

/**
 * A stand-in for a postgres.js tag: records the text and parameters of each
 * awaited query (nested fragments inlined, their parameters flattened) and
 * answers with the next result.
 */
function fakeSql(results: unknown[][]) {
  const run: Fragment[] = [];
  const tag = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const params: unknown[] = [];
    const text = strings.reduce((acc, part, i) => {
      if (i === values.length) return acc + part;
      const value = values[i];
      if (isFragment(value)) {
        params.push(...value.values);
        return acc + part + value.text;
      }
      params.push(value);
      return `${acc}${part}$${params.length}`;
    }, "");
    return {
      text,
      values: params,
      // Awaiting a query runs it; a nested fragment is never awaited.
      then(resolve: (rows: unknown[]) => void) {
        run.push({ text, values: params });
        resolve(results.shift() ?? []);
      },
    };
  };
  return { tag, run };
}

const squash = (text: string) => text.replace(/\s+/g, " ");

const date = (
  id: number,
  seriesId: number,
  fields: Partial<Record<"time" | "location" | "org" | "name", boolean>>,
): DriftedDate => ({
  id,
  seriesId,
  time: false,
  location: false,
  org: false,
  name: false,
  ...fields,
});

describe("parseArgs", () => {
  it("defaults to a dry run over update-request series, locations included", () => {
    expect(parseArgs([])).toEqual({
      apply: false,
      allSeries: false,
      skipLocation: false,
    });
  });

  it("reads --apply, --all-series and --skip-location", () => {
    expect(parseArgs(["--all-series", "--skip-location", "--apply"])).toEqual({
      apply: true,
      allSeries: true,
      skipLocation: true,
    });
  });

  it("refuses an unknown argument", () => {
    expect(() => parseArgs(["--aply"])).toThrow(/Unknown argument: --aply/);
  });
});

describe("summarize and formatSummary", () => {
  const rows = [
    date(1, 9, { time: true }),
    date(2, 2, { location: true, org: true }),
    date(3, 9, { time: true, name: true }),
  ];

  it("counts dates and drifted fields per series in series order", () => {
    expect(summarize(rows)).toEqual([
      { seriesId: 2, dates: 1, time: 0, location: 1, org: 1, name: 0 },
      { seriesId: 9, dates: 2, time: 2, location: 0, org: 0, name: 1 },
    ]);
  });

  it("prints series ids and counts only", () => {
    expect(formatSummary(rows, "would change")).toBe(
      "  series 2: 1 date (location 1, AO 1)\n" +
        "  series 9: 2 dates (time 2, name 1)\n" +
        "3 dates in 2 series would change (time 2, location 1, AO 1, name 1).",
    );
  });
});

describe("findDrift", () => {
  it("flags each field by the cascade's rules", async () => {
    const rows = [date(1, 5, { time: true })];
    const { tag, run } = fakeSql([rows]);
    await expect(
      findDrift(tag as unknown as postgres.Sql, {
        allSeries: false,
        skipLocation: false,
      }),
    ).resolves.toEqual(rows);
    expect(run).toHaveLength(1);
    const text = squash(run[0]!.text);
    expect(text).toContain("s.is_active AND s.day_of_week IS NOT NULL");
    expect(text).toContain("ur.event_id = s.id AND ur.status = 'approved'");
    expect(text).toContain(
      "AND ei.is_active AND ei.start_date >= (now() AT TIME ZONE 'UTC')::date",
    );
    // Time, location and name keep an exception date's own values ...
    expect(text).toContain(
      "(ei.series_exception IS NULL AND ( ei.start_time IS DISTINCT FROM s.start_time OR ei.end_time IS DISTINCT FROM s.end_time )) AS time_drift",
    );
    expect(text).toContain(
      "ei.series_exception IS NULL AND ei.location_id IS DISTINCT FROM s.location_id ) AS location_drift",
    );
    expect(text).toContain(
      "(ei.series_exception IS NULL AND ei.name IS DISTINCT FROM s.name ) AS name_drift",
    );
    // ... while the AO follows the series on every date.
    expect(text).toContain(
      "(ei.org_id IS DISTINCT FROM s.org_id) AS org_drift",
    );
    expect(run[0]!.values).toEqual([false, false]);
  });

  it("passes --skip-location and --all-series to the query", async () => {
    const { tag, run } = fakeSql([[]]);
    await findDrift(tag as unknown as postgres.Sql, {
      allSeries: true,
      skipLocation: true,
    });
    expect(squash(run[0]!.text)).toContain(
      "(NOT $1::boolean AND ei.series_exception IS NULL",
    );
    expect(run[0]!.values).toEqual([true, true]);
  });
});

describe("repairDrift", () => {
  const options = { allSeries: false, skipLocation: false };
  const current = [date(10, 3, { time: true }), date(11, 3, { org: true })];

  it("locks, checks the reviewed dates and updates only those", async () => {
    const { tag, run } = fakeSql([[], [], current, [{ id: 10 }, { id: 11 }]]);
    await expect(
      repairDrift(tag as unknown as postgres.TransactionSql, options, [11, 10]),
    ).resolves.toEqual(current);
    expect(run.map(({ text }) => squash(text).trim().slice(0, 30))).toEqual([
      "SELECT set_config('lock_timeou",
      "SELECT set_config('app.source'",
      'SELECT d.id, d.series_id AS "s',
      "UPDATE event_instances ei SET ",
    ]);
    expect(run[1]!.values).toEqual([AUDIT_SOURCE]);
    expect(squash(run[2]!.text).trim()).toMatch(/\) d FOR UPDATE$/);
    const update = squash(run[3]!.text);
    expect(update).toContain(
      "SET start_time = CASE WHEN d.time_drift THEN d.start_time ELSE ei.start_time END, end_time = CASE WHEN d.time_drift THEN d.end_time ELSE ei.end_time END, location_id = CASE WHEN d.location_drift THEN d.location_id ELSE ei.location_id END, org_id = d.org_id, name = CASE WHEN d.name_drift THEN d.name ELSE ei.name END,",
    );
    expect(update).toContain("WHERE ei.id = d.id AND ei.id = ANY(");
    expect(run[3]!.values.at(-1)).toEqual([11, 10]);
  });

  it("rolls back when the drifted dates differ from the reviewed ones, even at the same count", async () => {
    const { tag, run } = fakeSql([[], [], current]);
    await expect(
      repairDrift(tag as unknown as postgres.TransactionSql, options, [10, 12]),
    ).rejects.toThrow(/drifted dates changed since the check/);
    expect(
      run.some(({ text }) => text.includes("UPDATE event_instances")),
    ).toBe(false);
  });

  it("rolls back when the update touches a different number of dates", async () => {
    const { tag } = fakeSql([[], [], current, [{ id: 10 }]]);
    await expect(
      repairDrift(tag as unknown as postgres.TransactionSql, options, [10, 11]),
    ).rejects.toThrow(/Expected to update 2 dates but updated 1/);
  });
});

describe("connectionDeps", () => {
  it("checks on the connection and repairs inside sql.begin", async () => {
    const found = [date(4, 4, { name: true })];
    const { tag, run } = fakeSql([found, [], [], found, [{ id: 4 }]]);
    const begin = vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn(tag));
    const sql = Object.assign(tag, { begin }) as unknown as postgres.Sql;
    const deps = connectionDeps(sql);
    const options = { allSeries: false, skipLocation: true };

    await expect(deps.findDrift(options)).resolves.toEqual(found);
    expect(begin).not.toHaveBeenCalled();

    let repaired: DriftedDate[] = [];
    await deps.inTransaction(async (repair) => {
      repaired = await repair(options, [4]);
    });
    expect(begin).toHaveBeenCalledTimes(1);
    expect(repaired).toEqual(found);
    expect(squash(run[4]!.text)).toContain("UPDATE event_instances");
  });
});

const planned = [
  date(1, 46065, { time: true }),
  date(2, 46065, { time: true }),
  date(3, 7, { location: true }),
];

function makeDeps(overrides: Partial<RepairDeps> = {}) {
  const output: string[] = [];
  const repair = vi.fn((_options: unknown, _ids: number[]) =>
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

const defaults = { apply: false, allSeries: false, skipLocation: false };

describe("runRepair", () => {
  it("only reads on a dry run", async () => {
    const { deps, repair, output } = makeDeps();
    await expect(runRepair(defaults, deps)).resolves.toBe("dry-run");
    expect(deps.findDrift).toHaveBeenCalledWith({
      allSeries: false,
      skipLocation: false,
    });
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(repair).not.toHaveBeenCalled();
    expect(output.join("\n")).toContain(
      "3 dates in 2 series would change (time 2, location 1).",
    );
  });

  it("passes the options through to the check and the write", async () => {
    const { deps, repair, output } = makeDeps();
    const options = { allSeries: true, skipLocation: true };
    await runRepair({ ...options, apply: true }, deps);
    expect(output[0]).toBe(
      "Database f3_prod, checking every active series, leaving locations alone.",
    );
    expect(deps.findDrift).toHaveBeenCalledWith(options);
    expect(repair).toHaveBeenCalledWith(options, [1, 2, 3]);
  });

  it("does nothing when no date drifted", async () => {
    const { deps } = makeDeps({ findDrift: () => Promise.resolve([]) });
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

  it("applies the reviewed dates after the database name is typed", async () => {
    const { deps, repair, output } = makeDeps({
      confirm: () => Promise.resolve("  f3_prod\n"),
    });
    await expect(runRepair({ ...defaults, apply: true }, deps)).resolves.toBe(
      "applied",
    );
    expect(repair).toHaveBeenCalledWith(
      { allSeries: false, skipLocation: false },
      [1, 2, 3],
    );
    expect(output.at(-1)).toContain("3 dates in 2 series updated");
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
    expect(output.join("\n")).not.toContain("updated");
  });
});
