import type postgres from "postgres";
import { describe, expect, it, vi } from "vitest";

import type { RepairDeps, SeriesCount } from "./repair-series-drift-lib";
import {
  AUDIT_SOURCE,
  connectionDeps,
  countBySeries,
  findDrift,
  formatCounts,
  parseArgs,
  repairDrift,
  runRepair,
} from "./repair-series-drift-lib";

interface Fragment {
  text: string;
  values: unknown[];
}

/**
 * A stand-in for a postgres.js tag: records the text and parameters of each
 * awaited query (nested fragments inlined) and answers with the next result.
 */
function fakeSql(results: unknown[][]) {
  const run: Fragment[] = [];
  const tag = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.reduce((acc, part, i) => {
      if (i === values.length) return acc + part;
      const value = values[i];
      const inlined =
        typeof value === "object" && value !== null && "text" in value
          ? (value as Fragment).text
          : `$${i + 1}`;
      return acc + part + inlined;
    }, "");
    return {
      text,
      values,
      // Awaiting a query runs it; a nested fragment is never awaited.
      then(resolve: (rows: unknown[]) => void) {
        run.push({ text, values });
        resolve(results.shift() ?? []);
      },
    };
  };
  return { tag, run };
}

const squash = (text: string) => text.replace(/\s+/g, " ");

describe("findDrift", () => {
  it("selects only future, active, non-exception dates of active series", async () => {
    const { tag, run } = fakeSql([[{ seriesId: 5 }, { seriesId: 5 }]]);
    await expect(
      findDrift(tag as unknown as postgres.Sql, false),
    ).resolves.toEqual([{ seriesId: 5, dates: 2 }]);
    expect(run).toHaveLength(1);
    const text = squash(run[0]!.text);
    expect(text).toContain("s.is_active AND s.day_of_week IS NOT NULL");
    expect(text).toContain("ur.event_id = s.id AND ur.status = 'approved'");
    expect(text).toContain("AND ei.is_active AND ei.series_exception IS NULL");
    expect(text).toContain("ei.start_date >= (now() AT TIME ZONE 'UTC')::date");
    for (const column of [
      "start_time",
      "end_time",
      "location_id",
      "org_id",
      "name",
    ]) {
      expect(text).toContain(`ei.${column} IS DISTINCT FROM s.${column}`);
    }
    expect(run[0]!.values).toEqual([
      expect.objectContaining({ values: [false] }),
    ]);
  });
});

describe("repairDrift", () => {
  it("sets the lock timeout and audit source before updating", async () => {
    const { tag, run } = fakeSql([[], [], [{ seriesId: 3 }]]);
    await expect(
      repairDrift(tag as unknown as postgres.TransactionSql, true),
    ).resolves.toEqual([{ seriesId: 3, dates: 1 }]);
    expect(run.map(({ text }) => squash(text).trim().slice(0, 30))).toEqual([
      "SELECT set_config('lock_timeou",
      "SELECT set_config('app.source'",
      "UPDATE event_instances ei SET ",
    ]);
    expect(run[1]!.values).toEqual([AUDIT_SOURCE]);
    const update = squash(run[2]!.text);
    expect(update).toContain(
      "SET start_time = d.start_time, end_time = d.end_time, location_id = d.location_id, org_id = d.org_id, name = d.name,",
    );
    expect(update).toContain("ei.series_exception IS NULL");
    expect(update).toContain("WHERE ei.id = d.id");
    expect(run[2]!.values).toEqual([
      expect.objectContaining({ values: [true] }),
    ]);
  });
});

describe("parseArgs", () => {
  it("defaults to a dry run over update-request series", () => {
    expect(parseArgs([])).toEqual({ apply: false, allSeries: false });
  });

  it("reads --apply and --all-series", () => {
    expect(parseArgs(["--all-series", "--apply"])).toEqual({
      apply: true,
      allSeries: true,
    });
  });

  it("refuses an unknown argument", () => {
    expect(() => parseArgs(["--aply"])).toThrow(/Unknown argument: --aply/);
  });
});

describe("countBySeries and formatCounts", () => {
  it("counts dates per series in series order", () => {
    const counts = countBySeries([
      { seriesId: 9 },
      { seriesId: 2 },
      { seriesId: 9 },
    ]);
    expect(counts).toEqual([
      { seriesId: 2, dates: 1 },
      { seriesId: 9, dates: 2 },
    ]);
    expect(formatCounts(counts, "would change")).toBe(
      "  series 2: 1 date\n  series 9: 2 dates\n3 dates in 2 series would change.",
    );
  });
});

describe("connectionDeps", () => {
  it("checks on the connection and repairs inside sql.begin", async () => {
    const { tag, run } = fakeSql([
      [{ seriesId: 4 }],
      [],
      [],
      [{ seriesId: 4 }],
    ]);
    const begin = vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn(tag));
    const sql = Object.assign(tag, { begin }) as unknown as postgres.Sql;
    const deps = connectionDeps(sql);

    await expect(deps.findDrift(false)).resolves.toEqual([
      { seriesId: 4, dates: 1 },
    ]);
    expect(begin).not.toHaveBeenCalled();

    let repaired: SeriesCount[] = [];
    await deps.inTransaction(async (repair) => {
      repaired = await repair(true);
    });
    expect(begin).toHaveBeenCalledTimes(1);
    expect(repaired).toEqual([{ seriesId: 4, dates: 1 }]);
    expect(squash(run[3]!.text)).toContain("UPDATE event_instances");
  });
});

const planned: SeriesCount[] = [
  { seriesId: 46065, dates: 3 },
  { seriesId: 7, dates: 1 },
];

function makeDeps(overrides: Partial<RepairDeps> = {}) {
  const output: string[] = [];
  const repair = vi.fn((_allSeries: boolean) => Promise.resolve(planned));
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

describe("runRepair", () => {
  it("only reads on a dry run", async () => {
    const { deps, repair, output } = makeDeps();
    await expect(
      runRepair({ apply: false, allSeries: false }, deps),
    ).resolves.toBe("dry-run");
    expect(deps.findDrift).toHaveBeenCalledWith(false);
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(repair).not.toHaveBeenCalled();
    expect(output.join("\n")).toContain("4 dates in 2 series would change.");
  });

  it("passes --all-series through to the check and the write", async () => {
    const { deps, repair } = makeDeps();
    await runRepair({ apply: true, allSeries: true }, deps);
    expect(deps.findDrift).toHaveBeenCalledWith(true);
    expect(repair).toHaveBeenCalledWith(true);
  });

  it("does nothing when no date drifted", async () => {
    const { deps } = makeDeps({ findDrift: () => Promise.resolve([]) });
    await expect(
      runRepair({ apply: true, allSeries: false }, deps),
    ).resolves.toBe("nothing");
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(deps.inTransaction).not.toHaveBeenCalled();
  });

  it("refuses --apply without a terminal to confirm in", async () => {
    const { deps } = makeDeps({ isTTY: false });
    await expect(
      runRepair({ apply: true, allSeries: false }, deps),
    ).rejects.toThrow(/run it in a terminal/);
    expect(deps.inTransaction).not.toHaveBeenCalled();
  });

  it("writes nothing unless the database name is typed", async () => {
    const { deps } = makeDeps({ confirm: () => Promise.resolve("f3_staging") });
    await expect(
      runRepair({ apply: true, allSeries: false }, deps),
    ).resolves.toBe("declined");
    expect(deps.inTransaction).not.toHaveBeenCalled();
  });

  it("applies after the database name is typed", async () => {
    const { deps, repair, output } = makeDeps({
      confirm: () => Promise.resolve("  f3_prod\n"),
    });
    await expect(
      runRepair({ apply: true, allSeries: false }, deps),
    ).resolves.toBe("applied");
    expect(repair).toHaveBeenCalledWith(false);
    expect(output.at(-1)).toContain("4 dates in 2 series updated.");
  });

  it("rolls back when the write matches a different number of dates", async () => {
    const repair = vi.fn(() => Promise.resolve([{ seriesId: 7, dates: 1 }]));
    const { deps } = makeDeps({
      inTransaction: (fn) => fn(repair),
    });
    await expect(
      runRepair({ apply: true, allSeries: false }, deps),
    ).rejects.toThrow(/Expected to update 4 dates but matched 1/);
  });
});
