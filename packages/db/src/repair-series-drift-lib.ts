/**
 * Logic for `pnpm db:repair:series-drift` (repair-series-drift.ts): find the
 * future dates of a recurring series whose time, location, AO or name no
 * longer match the series, and set them back to the series' values.
 *
 * Which values a date must share with its series is a conservative subset of
 * the API's series cascade (`updateFutureInstances` in
 * packages/api/src/lib/cascade-service.ts): the AO always follows the series;
 * time, location and name follow it only on dates without a
 * `series_exception` (the series' earlier values aren't stored, so every
 * exception date keeps its own). Description, privacy, highlight, meta and
 * event types are not checked. Past dates, inactive dates and inactive series
 * are left alone.
 *
 * Some differences are deliberate per-date edits made without an exception:
 * a one-off away workout's location, a Q's preblast title (the Slack preblast
 * form saves a name without setting an exception), or a date moved to another
 * AO. The dry run counts each field per series for review, and
 * `--skip-location`, `--skip-name` and `--skip-ao` leave that field untouched.
 *
 * By default only series with an approved map update request, on the series
 * itself or on its AO, are checked, which keeps the write away from per-date
 * edits on unrelated series.
 * `--all-series` checks every active series; review its list for deliberate
 * per-date edits made without an exception before applying it.
 */
import type postgres from "postgres";

export const USAGE =
  "Usage: pnpm db:repair:series-drift [--apply] [--all-series] [--skip-location] [--skip-name] [--skip-ao]\n" +
  "  (default)        dry run: print how many dates each series would change, by field\n" +
  "  --apply          write the changes in one transaction, after you type the database name\n" +
  "  --all-series     check every active series, not only those with an approved update request\n" +
  "  --skip-location  leave every date's location as it is\n" +
  "  --skip-name      leave every date's name as it is (keeps Q preblast titles)\n" +
  "  --skip-ao        leave every date's AO as it is";

/** Recorded as `app.source` so audit history shows these writes came from here. */
export const AUDIT_SOURCE = "series-drift-repair";

/** A connection or an open transaction: both run tagged-template queries. */
type Queryable = postgres.Sql | postgres.TransactionSql;

export interface DriftOptions {
  allSeries: boolean;
  skipLocation: boolean;
  skipName: boolean;
  skipAo: boolean;
}

export interface RepairArgs extends DriftOptions {
  apply: boolean;
}

export function parseArgs(argv: string[]): RepairArgs {
  const args: RepairArgs = {
    apply: false,
    allSeries: false,
    skipLocation: false,
    skipName: false,
    skipAo: false,
  };
  for (const arg of argv) {
    if (arg === "--apply") args.apply = true;
    else if (arg === "--all-series") args.allSeries = true;
    else if (arg === "--skip-location") args.skipLocation = true;
    else if (arg === "--skip-name") args.skipName = true;
    else if (arg === "--skip-ao") args.skipAo = true;
    else throw new Error(`Unknown argument: ${arg}\n${USAGE}`);
  }
  return args;
}

const FIELDS = ["time", "location", "org", "name"] as const;
type Field = (typeof FIELDS)[number];
const FIELD_LABELS: Record<Field, string> = {
  time: "time",
  location: "location",
  org: "AO",
  name: "name",
};

/** One drifted date and which of its values differ from the series. */
export type DriftedDate = { id: number; seriesId: number } & Record<
  Field,
  boolean
>;

export type SeriesSummary = { seriesId: number; dates: number } & Record<
  Field,
  number
>;

/** Per-series counts of dates and of each drifted field, by series id. */
export function summarize(rows: DriftedDate[]): SeriesSummary[] {
  const bySeries = new Map<number, SeriesSummary>();
  for (const row of rows) {
    const summary = bySeries.get(row.seriesId) ?? {
      seriesId: row.seriesId,
      dates: 0,
      time: 0,
      location: 0,
      org: 0,
      name: 0,
    };
    summary.dates += 1;
    for (const field of FIELDS) if (row[field]) summary[field] += 1;
    bySeries.set(row.seriesId, summary);
  }
  return [...bySeries.values()].sort((a, b) => a.seriesId - b.seriesId);
}

const plural = (n: number) => `${n} date${n === 1 ? "" : "s"}`;

const fieldCounts = (counts: Record<Field, number>) =>
  FIELDS.filter((field) => counts[field] > 0)
    .map((field) => `${FIELD_LABELS[field]} ${counts[field]}`)
    .join(", ");

/** Series ids and counts only: never names, times or other row values. */
export function formatSummary(rows: DriftedDate[], verb: string): string {
  const summaries = summarize(rows);
  const lines = summaries.map(
    (s) => `  series ${s.seriesId}: ${plural(s.dates)} (${fieldCounts(s)})`,
  );
  const totals = Object.fromEntries(
    FIELDS.map((field) => [field, rows.filter((row) => row[field]).length]),
  ) as Record<Field, number>;
  lines.push(
    `${plural(rows.length)} in ${summaries.length} series ${verb} (${fieldCounts(totals)}).`,
  );
  return lines.join("\n");
}

/**
 * The drifted dates, one row each, with the series' values and a flag per
 * field that differs: active, on or after the current UTC calendar date, in
 * an active recurring series in scope. A series is in scope when an approved
 * update request names it, or an approved AO-level request names its AO: such
 * a request records only one event, so the AO's other series would otherwise
 * be missed. Event-level requests also fill `ao_id` (with an event move's
 * destination AO, for one), so their AO never brings in other series.
 */
const AO_REQUEST_TYPES = [
  "edit_ao_and_location",
  "move_ao_to_different_region",
  "move_ao_to_new_location",
  "move_ao_to_different_location",
];

const driftedDates = (sql: Queryable, options: DriftOptions) => sql`
  SELECT * FROM (
    SELECT ei.id, ei.series_id,
           s.start_time, s.end_time, s.location_id, s.org_id, s.name,
           (ei.series_exception IS NULL AND (
             ei.start_time IS DISTINCT FROM s.start_time
             OR ei.end_time IS DISTINCT FROM s.end_time
           )) AS time_drift,
           (NOT ${options.skipLocation}::boolean
             AND ei.series_exception IS NULL
             AND ei.location_id IS DISTINCT FROM s.location_id
           ) AS location_drift,
           (NOT ${options.skipAo}::boolean
             AND ei.org_id IS DISTINCT FROM s.org_id
           ) AS org_drift,
           (NOT ${options.skipName}::boolean
             AND ei.series_exception IS NULL
             AND ei.name IS DISTINCT FROM s.name
           ) AS name_drift
    FROM event_instances ei
    JOIN events s ON s.id = ei.series_id
    WHERE s.is_active
      AND s.day_of_week IS NOT NULL
      AND (
        ${options.allSeries}::boolean
        OR EXISTS (
          SELECT 1 FROM update_requests ur
          WHERE ur.status = 'approved'
            AND (
              ur.event_id = s.id
              OR (
                ur.ao_id = s.org_id
                AND ur.request_type::text = ANY(${AO_REQUEST_TYPES}::text[])
              )
            )
        )
      )
      AND ei.is_active
      AND ei.start_date >= (now() AT TIME ZONE 'UTC')::date
  ) candidates
  WHERE time_drift OR location_drift OR org_drift OR name_drift
`;

const driftedColumns = (sql: Queryable) => sql`
  d.id, d.series_id AS "seriesId", d.time_drift AS "time",
  d.location_drift AS "location", d.org_drift AS "org", d.name_drift AS "name"
`;

export async function findDrift(
  sql: Queryable,
  options: DriftOptions,
): Promise<DriftedDate[]> {
  return sql<DriftedDate[]>`
    SELECT ${driftedColumns(sql)}
    FROM (${driftedDates(sql, options)}) d
  `;
}

const sameIds = (a: number[], b: number[]) => {
  const set = new Set(a);
  return a.length === b.length && b.every((id) => set.has(id));
};

/**
 * Rewrites exactly the dates the dry run showed, inside the caller's
 * transaction. The drifted dates are re-read under a row lock first; if they
 * aren't the same set of dates, it throws so the caller's transaction rolls
 * back rather than write a date nobody reviewed.
 */
export async function repairDrift(
  tx: postgres.TransactionSql,
  options: DriftOptions,
  plannedIds: number[],
): Promise<DriftedDate[]> {
  // Fail fast rather than queue behind a long write on event_instances.
  await tx`SELECT set_config('lock_timeout', '5s', true)`;
  await tx`SELECT set_config('app.source', ${AUDIT_SOURCE}, true)`;
  const current = await tx<DriftedDate[]>`
    SELECT ${driftedColumns(tx)}
    FROM (${driftedDates(tx, options)}) d
    FOR UPDATE
  `;
  if (
    !sameIds(
      current.map(({ id }) => id),
      plannedIds,
    )
  ) {
    throw new Error(
      "The drifted dates changed since the check. Rolled back; run it again.",
    );
  }
  const updated = await tx<{ id: number }[]>`
    UPDATE event_instances ei
    SET start_time = CASE WHEN d.time_drift THEN d.start_time ELSE ei.start_time END,
        end_time = CASE WHEN d.time_drift THEN d.end_time ELSE ei.end_time END,
        location_id = CASE WHEN d.location_drift THEN d.location_id ELSE ei.location_id END,
        org_id = CASE WHEN d.org_drift THEN d.org_id ELSE ei.org_id END,
        name = CASE WHEN d.name_drift THEN d.name ELSE ei.name END,
        updated = timezone('utc'::text, now())
    FROM (${driftedDates(tx, options)}) d
    WHERE ei.id = d.id AND ei.id = ANY(${plannedIds}::int[])
    RETURNING ei.id
  `;
  if (updated.length !== plannedIds.length) {
    throw new Error(
      `Expected to update ${plural(plannedIds.length)} but updated ${updated.length}. Rolled back.`,
    );
  }
  return current;
}

export interface RepairDeps {
  database: string;
  isTTY: boolean;
  findDrift: (options: DriftOptions) => Promise<DriftedDate[]>;
  /** Runs `repairDrift` in one transaction; throwing rolls it back. */
  inTransaction: (
    fn: (
      repair: (
        options: DriftOptions,
        plannedIds: number[],
      ) => Promise<DriftedDate[]>,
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
    findDrift: (options) => findDrift(sql, options),
    inTransaction: async (fn) => {
      await sql.begin((tx) =>
        fn((options, plannedIds) => repairDrift(tx, options, plannedIds)),
      );
    },
  };
}

/** The part of a `node:readline/promises` interface the confirmation uses. */
export interface Prompt {
  question: (query: string) => Promise<string>;
  once: (event: "close", listener: () => void) => unknown;
}

/**
 * Asks once. End of input (Ctrl+D) closes the interface without ever settling
 * `question()`, so a close answers with an empty string, which declines.
 */
export function askOrDecline(prompt: Prompt, question: string) {
  const closed = new Promise<string>((resolve) =>
    prompt.once("close", () => resolve("")),
  );
  return Promise.race([prompt.question(question), closed]);
}

export type RepairOutcome = "nothing" | "dry-run" | "declined" | "applied";

export async function runRepair(
  args: RepairArgs,
  deps: RepairDeps,
): Promise<RepairOutcome> {
  const options: DriftOptions = {
    allSeries: args.allSeries,
    skipLocation: args.skipLocation,
    skipName: args.skipName,
    skipAo: args.skipAo,
  };
  const scope = args.allSeries
    ? "every active series"
    : "active series with an approved update request";
  const skipped = [
    args.skipLocation && "locations",
    args.skipName && "names",
    args.skipAo && "AOs",
  ].filter(Boolean);
  const leaving =
    skipped.length > 0 ? `, leaving ${skipped.join(" and ")} alone` : "";
  deps.print(`Database ${deps.database}, checking ${scope}${leaving}.`);

  const planned = await deps.findDrift(options);
  if (planned.length === 0) {
    deps.print("No drifted future dates.");
    return "nothing";
  }
  deps.print(formatSummary(planned, "would change"));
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
    `Type ${deps.database} to update these ${plural(planned.length)} (anything else stops): `,
  );
  if (typed.trim() !== deps.database) {
    deps.print("Stopped: nothing written.");
    return "declined";
  }

  let applied: DriftedDate[] = [];
  await deps.inTransaction(async (repair) => {
    applied = await repair(
      options,
      planned.map(({ id }) => id),
    );
  });
  // Only after inTransaction resolves has the transaction committed, so a
  // failed commit never shows a success count.
  deps.print(formatSummary(applied, "updated"));
  return "applied";
}
