/**
 * Logic for `pnpm db:repair:series-drift` (repair-series-drift.ts): find the
 * future dates of a recurring series whose time, location, AO or name no
 * longer match the series, and set them back to the series' values.
 *
 * A date follows its series unless it carries a `series_exception`, so a
 * drifted date without one shows the wrong time or place on the Slack calendar
 * and in Q sign-ups. Dates with an exception are left alone, as are past dates,
 * inactive dates and inactive series.
 *
 * By default only series with an approved map update request are checked:
 * those requests are the known source of drift. `--all-series` checks every
 * active series, where some drift may be a deliberate per-date edit made
 * without an exception.
 */
import type postgres from "postgres";

export const USAGE =
  "Usage: pnpm db:repair:series-drift [--apply] [--all-series]\n" +
  "  (default)     dry run: print how many dates each series would change\n" +
  "  --apply       write the changes in one transaction, after you type the database name\n" +
  "  --all-series  check every active series, not only those with an approved update request";

/** Recorded as `app.source` so audit history shows these writes came from here. */
export const AUDIT_SOURCE = "series-drift-repair";

/** A connection or an open transaction: both run tagged-template queries. */
type Queryable = postgres.Sql | postgres.TransactionSql;

export interface RepairArgs {
  apply: boolean;
  allSeries: boolean;
}

export function parseArgs(argv: string[]): RepairArgs {
  const args: RepairArgs = { apply: false, allSeries: false };
  for (const arg of argv) {
    if (arg === "--apply") args.apply = true;
    else if (arg === "--all-series") args.allSeries = true;
    else throw new Error(`Unknown argument: ${arg}\n${USAGE}`);
  }
  return args;
}

export interface SeriesCount {
  seriesId: number;
  dates: number;
}

/** Turns one row per date into a per-series count, ordered by series id. */
export function countBySeries(rows: { seriesId: number }[]): SeriesCount[] {
  const counts = new Map<number, number>();
  for (const { seriesId } of rows) {
    counts.set(seriesId, (counts.get(seriesId) ?? 0) + 1);
  }
  return [...counts]
    .map(([seriesId, dates]) => ({ seriesId, dates }))
    .sort((a, b) => a.seriesId - b.seriesId);
}

const totalDates = (counts: SeriesCount[]) =>
  counts.reduce((sum, { dates }) => sum + dates, 0);

/** Series ids and counts only: never names, times or other row values. */
export function formatCounts(counts: SeriesCount[], verb: string): string {
  const lines = counts.map(
    ({ seriesId, dates }) =>
      `  series ${seriesId}: ${dates} date${dates === 1 ? "" : "s"}`,
  );
  lines.push(`${totalDates(counts)} dates in ${counts.length} series ${verb}.`);
  return lines.join("\n");
}

/**
 * The drifted dates, one row each: active, today (UTC, as the API's cascade
 * counts it) or later, no series exception, and at least one of start time,
 * end time, location, AO or name different from an active recurring series.
 */
const driftedDates = (sql: Queryable, allSeries: boolean) => sql`
  SELECT ei.id, ei.series_id,
         s.start_time, s.end_time, s.location_id, s.org_id, s.name
  FROM event_instances ei
  JOIN events s ON s.id = ei.series_id
  WHERE s.is_active
    AND s.day_of_week IS NOT NULL
    AND (
      ${allSeries}::boolean
      OR EXISTS (
        SELECT 1 FROM update_requests ur
        WHERE ur.event_id = s.id AND ur.status = 'approved'
      )
    )
    AND ei.is_active
    AND ei.series_exception IS NULL
    AND ei.start_date >= (now() AT TIME ZONE 'UTC')::date
    AND (
      ei.start_time IS DISTINCT FROM s.start_time
      OR ei.end_time IS DISTINCT FROM s.end_time
      OR ei.location_id IS DISTINCT FROM s.location_id
      OR ei.org_id IS DISTINCT FROM s.org_id
      OR ei.name IS DISTINCT FROM s.name
    )
`;

export async function findDrift(
  sql: Queryable,
  allSeries: boolean,
): Promise<SeriesCount[]> {
  const rows = await sql<{ seriesId: number }[]>`
    SELECT d.series_id AS "seriesId" FROM (${driftedDates(sql, allSeries)}) d
  `;
  return countBySeries(rows);
}

/** Rewrites the drifted dates inside the caller's transaction. */
export async function repairDrift(
  tx: postgres.TransactionSql,
  allSeries: boolean,
): Promise<SeriesCount[]> {
  // Fail fast rather than queue behind a long write on event_instances.
  await tx`SELECT set_config('lock_timeout', '5s', true)`;
  await tx`SELECT set_config('app.source', ${AUDIT_SOURCE}, true)`;
  const rows = await tx<{ seriesId: number }[]>`
    UPDATE event_instances ei
    SET start_time = d.start_time,
        end_time = d.end_time,
        location_id = d.location_id,
        org_id = d.org_id,
        name = d.name,
        updated = timezone('utc'::text, now())
    FROM (${driftedDates(tx, allSeries)}) d
    WHERE ei.id = d.id
    RETURNING ei.series_id AS "seriesId"
  `;
  return countBySeries(rows);
}

export interface RepairDeps {
  database: string;
  isTTY: boolean;
  findDrift: (allSeries: boolean) => Promise<SeriesCount[]>;
  /** Runs `repairDrift` in one transaction; throwing rolls it back. */
  inTransaction: (
    fn: (
      repair: (allSeries: boolean) => Promise<SeriesCount[]>,
    ) => Promise<void>,
  ) => Promise<void>;
  confirm: (question: string) => Promise<string>;
  print: (text: string) => void;
}

/** The database half of `RepairDeps`, on a real connection. */
export function connectionDeps(
  sql: postgres.Sql,
): Pick<RepairDeps, "findDrift" | "inTransaction"> {
  return {
    findDrift: (allSeries) => findDrift(sql, allSeries),
    inTransaction: async (fn) => {
      await sql.begin((tx) => fn((allSeries) => repairDrift(tx, allSeries)));
    },
  };
}

export type RepairOutcome = "nothing" | "dry-run" | "declined" | "applied";

export async function runRepair(
  args: RepairArgs,
  deps: RepairDeps,
): Promise<RepairOutcome> {
  const scope = args.allSeries
    ? "every active series"
    : "active series with an approved update request";
  deps.print(`Database ${deps.database}, checking ${scope}.`);

  const planned = await deps.findDrift(args.allSeries);
  if (planned.length === 0) {
    deps.print("No drifted future dates.");
    return "nothing";
  }
  deps.print(formatCounts(planned, "would change"));
  if (!args.apply) {
    deps.print("Dry run: nothing written. Re-run with --apply to write.");
    return "dry-run";
  }

  if (!deps.isTTY) {
    throw new Error(
      "--apply asks you to type the database name; run it in a terminal.",
    );
  }
  const typed = await deps.confirm(
    `Type ${deps.database} to update these ${totalDates(planned)} dates (anything else stops): `,
  );
  if (typed.trim() !== deps.database) {
    deps.print("Stopped: nothing written.");
    return "declined";
  }

  await deps.inTransaction(async (repair) => {
    const applied = await repair(args.allSeries);
    if (totalDates(applied) !== totalDates(planned)) {
      throw new Error(
        `Expected to update ${totalDates(planned)} dates but matched ${totalDates(applied)}; ` +
          "the data changed since the check. Rolled back; run it again.",
      );
    }
    deps.print(formatCounts(applied, "updated"));
  });
  return "applied";
}
