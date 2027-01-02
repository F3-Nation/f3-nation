/**
 * Logic for `pnpm db:repair:series-drift` (packages/api/scripts): bring the
 * future dates of recurring series back in line with the series, as the
 * series cascade (src/lib/cascade-service.ts) would have when the series was
 * created, edited or deleted.
 *
 * Repair holds any candidate with an exception, a reserved slot, another
 * host AO, attendance or a blast. A series mismatch alone cannot distinguish
 * drift from an intentional host change. Unmarked per-date edits can still
 * look like drift: review the counts and use the skip flags to preserve them.
 *
 * Active recurring series supply the schedule, time, location, name,
 * description and event types. New dates also inherit the series tags.
 * Inactive series can only deactivate unprotected dates. Past and inactive
 * workouts are never updated.
 *
 * By default only series named by an approved map update request (or whose
 * AO an approved AO-level request names) are checked, which keeps the write
 * away from per-date edits on unrelated series; inactive series need an
 * approved request that deleted them. `--all-series` checks every series;
 * review its list for deliberate per-date edits before applying it.
 */
import type postgres from "postgres";

import type { SeriesSchedule } from "../lib/cascade-service";
import { seriesScheduleDates } from "../lib/cascade-service";

const SKIPPABLE = {
  "--skip-location": "skipLocation",
  "--skip-name": "skipName",
  "--skip-ao": "skipAo",
  "--skip-description": "skipDescription",
  "--skip-event-types": "skipEventTypes",
  "--skip-schedule": "skipSchedule",
} as const;

const USAGE =
  "Usage: pnpm db:repair:series-drift [--apply] [--all-series] [--skip-...]\n" +
  "  (default)           dry run: print how many changes each series would get, by kind\n" +
  "  --apply             write the changes in one transaction, after you type the database name\n" +
  "  --all-series        check every series, not only those named by an approved update request\n" +
  "  --skip-location     leave every date's location as it is\n" +
  "  --skip-name         leave every date's name as it is (keeps Q preblast titles)\n" +
  "  --skip-ao           omit AO-only differences from the hold report\n" +
  "  --skip-description  leave every date's description as it is\n" +
  "  --skip-event-types  leave every date's event types as they are\n" +
  "  --skip-schedule     create no dates and deactivate none that are off the schedule";

/** Recorded as `app.source` so audit history shows these writes came from here. */
export const AUDIT_SOURCE = "series-drift-repair";

/** A connection or an open transaction: both run tagged-template queries. */
type Queryable = postgres.Sql | postgres.TransactionSql;

export interface DriftOptions {
  allSeries: boolean;
  skipLocation: boolean;
  skipName: boolean;
  skipAo: boolean;
  skipDescription: boolean;
  skipEventTypes: boolean;
  skipSchedule: boolean;
}

export interface RepairArgs extends DriftOptions {
  apply: boolean;
}

export const NO_OPTIONS: DriftOptions = {
  allSeries: false,
  skipLocation: false,
  skipName: false,
  skipAo: false,
  skipDescription: false,
  skipEventTypes: false,
  skipSchedule: false,
};

export function parseArgs(argv: string[]): RepairArgs {
  const args: RepairArgs = { ...NO_OPTIONS, apply: false };
  for (const arg of argv) {
    if (arg === "--apply") args.apply = true;
    else if (arg === "--all-series") args.allSeries = true;
    else if (arg in SKIPPABLE) {
      args[SKIPPABLE[arg as keyof typeof SKIPPABLE]] = true;
    } else throw new Error(`Unknown argument: ${arg}\n${USAGE}`);
  }
  return args;
}

const FIELDS = [
  "time",
  "location",
  "name",
  "description",
  "eventTypes",
] as const;
type Field = (typeof FIELDS)[number];

/** One date whose values differ from its series, and which ones do. */
export type DriftedDate = {
  id: number;
  seriesId: number;
  startDate: string;
  sourceAo: number;
  targetAo: number;
} & Record<Field, boolean>;

/** One date to create (`id` 0) or deactivate. */
interface DateChange {
  targetAo: number;
  id: number;
  seriesId: number;
  startDate: string;
}

interface HeldDate {
  action:
    | "update"
    | "off-schedule deactivation"
    | "deleted-workout deactivation"
    | "reschedule";
  id: number;
  seriesId: number;
  reason:
    | "reschedule skipped"
    | "exception"
    | "different AO"
    | "attendance"
    | "Q or Co-Q"
    | "blast"
    | "moved";
}

export interface RepairPlan {
  held: HeldDate[];
  drifted: DriftedDate[];
  /** Dates the schedule falls on that the series has no row for. */
  missing: DateChange[];
  /** Active dates without an exception that the schedule doesn't fall on. */
  offSchedule: DateChange[];
  /** Active future dates of a deleted (inactive) series. */
  deleted: DateChange[];
}

const KINDS = [...FIELDS, "missing", "offSchedule", "deleted"] as const;
type Kind = (typeof KINDS)[number];
const KIND_LABELS: Record<Kind, string> = {
  time: "time",
  location: "location",
  name: "name",
  description: "description",
  eventTypes: "event types",
  missing: "new dates",
  offSchedule: "off-schedule dates",
  deleted: "deleted-workout dates",
};

export type SeriesSummary = { seriesId: number } & Record<Kind, number>;

const emptyCounts = (): Record<Kind, number> =>
  Object.fromEntries(KINDS.map((kind) => [kind, 0])) as Record<Kind, number>;

/** Per-series counts of each kind of change, by series id. */
export function summarize(plan: RepairPlan): SeriesSummary[] {
  const bySeries = new Map<number, SeriesSummary>();
  const add = (seriesId: number, kind: Kind) => {
    const summary = bySeries.get(seriesId) ?? {
      seriesId,
      ...emptyCounts(),
    };
    summary[kind] += 1;
    bySeries.set(seriesId, summary);
  };
  for (const row of plan.drifted) {
    for (const field of FIELDS) if (row[field]) add(row.seriesId, field);
  }
  for (const kind of ["missing", "offSchedule", "deleted"] as const) {
    for (const change of plan[kind]) add(change.seriesId, kind);
  }
  return [...bySeries.values()].sort((a, b) => a.seriesId - b.seriesId);
}

const isEmpty = (plan: RepairPlan) =>
  plan.drifted.length === 0 &&
  plan.missing.length === 0 &&
  plan.offSchedule.length === 0 &&
  plan.deleted.length === 0;

const kindCounts = (counts: Record<Kind, number>) =>
  KINDS.filter((kind) => counts[kind] > 0)
    .map((kind) => `${KIND_LABELS[kind]} ${counts[kind]}`)
    .join(", ");

/** Series ids and counts only: never names, times or other row values. */
export function formatSummary(plan: RepairPlan, verb: string): string {
  const summaries = summarize(plan);
  const lines = summaries.map(
    (s) => `  series ${s.seriesId}: ${kindCounts(s)}`,
  );
  const holds = new Map<number, Map<string, number>>();
  const blocked = new Set<number>();
  for (const { seriesId, reason, action } of plan.held) {
    if (action === "reschedule") blocked.add(seriesId);
    const label = `${reason} (${action})`;
    const counts = holds.get(seriesId) ?? new Map<string, number>();
    counts.set(label, (counts.get(label) ?? 0) + 1);
    holds.set(seriesId, counts);
  }
  for (const [seriesId, counts] of holds) {
    const reasons = Array.from(counts, ([reason, n]) => `${reason} ${n}`);
    lines.push(`  series ${seriesId} held: ${reasons.join(", ")}`);
  }
  for (const id of blocked) {
    lines.push(`  series ${id}: reschedule skipped; review manually`);
  }
  if (!summaries.length) return lines.join("\n");
  const totals = emptyCounts();
  for (const s of summaries) for (const kind of KINDS) totals[kind] += s[kind];
  lines.push(
    `${summaries.length} series ${verb} (${kindCounts(totals)}). ` +
      `${plan.drifted.length} dates get new values.`,
  );
  return lines.join("\n");
}

/** The current calendar date in UTC, as the API's cascade counts "today". */
const today = (sql: Queryable) => sql`(now() AT TIME ZONE 'UTC')::date`;

/** Approved request types that name an AO and touch all of its series. */
const AO_REQUEST_TYPES = [
  "edit_ao_and_location",
  "move_ao_to_different_region",
  "move_ao_to_new_location",
  "move_ao_to_different_location",
];

/**
 * Whether series `s` is in scope while active: an approved update request
 * names it, or an approved AO-level request names its AO (such a request
 * records only one event, so the AO's other series would otherwise be
 * missed). Event-level requests also fill `ao_id` (with an event move's
 * destination AO, for one), so their AO never brings in other series.
 */
const activeScope = (sql: Queryable, options: DriftOptions) => sql`
  (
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
`;

/** Whether inactive series `s` was deleted by an approved request. */
const deletedScope = (sql: Queryable, options: DriftOptions) => sql`
  (
    ${options.allSeries}::boolean
    OR EXISTS (
      SELECT 1 FROM update_requests ur
      WHERE ur.status = 'approved'
        AND (
          (ur.request_type = 'delete_event' AND ur.event_id = s.id)
          OR (ur.request_type = 'delete_ao' AND ur.ao_id = s.org_id)
        )
    )
  )
`;

/** A date's event type ids, sorted, to compare with its series'. */
const dateTypeIds = (sql: Queryable) => sql`
  ARRAY(SELECT x.event_type_id FROM event_instances_x_event_types x
        WHERE x.event_instance_id = ei.id ORDER BY 1)
`;
const seriesTypeIds = (sql: Queryable) => sql`
  ARRAY(SELECT x.event_type_id FROM events_x_event_types x
        WHERE x.event_id = s.id ORDER BY 1)
`;

/**
 * The drifted dates, one row each, with the series' values and a flag per
 * field that differs: active, from today on, in an active recurring series
 * in scope.
 */
const driftedDates = (sql: Queryable, options: DriftOptions) => sql`
  SELECT * FROM (
    SELECT ei.id, ei.series_id, ei.start_date::text, ei.org_id AS source_ao,
           s.start_time, s.end_time, s.location_id, s.org_id, s.name,
           s.description,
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
           ) AS host_mismatch,
           (NOT ${options.skipName}::boolean
             AND ei.series_exception IS NULL
             AND ei.name IS DISTINCT FROM s.name
           ) AS name_drift,
           (NOT ${options.skipDescription}::boolean
             AND ei.series_exception IS NULL
             AND ei.description IS DISTINCT FROM s.description
           ) AS description_drift,
           (NOT ${options.skipEventTypes}::boolean
             AND ei.series_exception IS NULL
             AND ${dateTypeIds(sql)}
               IS DISTINCT FROM ${seriesTypeIds(sql)}
           ) AS types_drift
    FROM event_instances ei
    JOIN events s ON s.id = ei.series_id
    WHERE s.is_active
      AND s.day_of_week IS NOT NULL
      AND ${activeScope(sql, options)}
      AND ei.is_active
      AND ei.start_date >= ${today(sql)}
  ) candidates
  WHERE time_drift OR location_drift OR host_mismatch OR name_drift
     OR description_drift OR types_drift
`;

interface ScheduledSeries extends SeriesSchedule {
  id: number;
  targetAo: number;
  reserved: string[];
  /** Every row from today on: date, whether active, and its exception. */
  dates: {
    id: number;
    startDate: string;
    isActive: boolean;
    exception: string | null;
    slotDate: string | null;
  }[];
}

/** Active recurring series in scope with their future dates, for the schedule check. */
async function scheduledSeries(
  sql: Queryable,
  options: DriftOptions,
): Promise<{ today: string; series: ScheduledSeries[] }> {
  const rows = await sql<(ScheduledSeries & { today: string })[]>`
    SELECT s.id, s.org_id AS "targetAo",
           s.start_date::text AS "startDate",
           s.end_date::text AS "endDate",
           s.day_of_week AS "dayOfWeek",
           s.recurrence_pattern AS "recurrencePattern",
           s.recurrence_interval AS "recurrenceInterval",
           s.index_within_interval AS "indexWithinInterval",
           ${today(sql)}::text AS today,
           COALESCE(array_agg(ei.series_slot_date::text)
             FILTER (WHERE ei.series_slot_date >= ${today(sql)}), '{}'::text[]) AS reserved,
           COALESCE(json_agg(json_build_object(
             'id', ei.id,
             'startDate', ei.start_date::text,
             'isActive', ei.is_active,
             'slotDate', ei.series_slot_date::text,
             'exception', ei.series_exception
           ) ORDER BY ei.start_date, ei.id)
             FILTER (WHERE ei.start_date >= ${today(sql)}), '[]'::json) AS dates
    FROM events s
    LEFT JOIN event_instances ei ON ei.series_id = s.id
      AND (ei.start_date >= ${today(sql)} OR ei.series_slot_date >= ${today(sql)})
    WHERE s.is_active
      AND s.day_of_week IS NOT NULL
      AND ${activeScope(sql, options)}
    GROUP BY s.id
    ORDER BY s.id
  `;
  // With no series in scope there's nothing to check, so no date is needed.
  return { today: rows[0]?.today ?? "", series: rows };
}

/**
 * The schedule changes for one series, for the cases the cascade would have
 * handled:
 *
 * - **No future dates** (a series created through a map request): every date
 *   the schedule falls on, for four years, as series creation generates for a
 *   series without an end date (a far-off end date would otherwise mean
 *   centuries of dates).
 * - **A later end date**: the schedule's dates after the series' latest date,
 *   through its end date (at most four years ahead).
 * - **An earlier end date**: active dates after the series' end date are
 *   candidates for deactivation.
 * - **A schedule change** (weekday, cadence or start date): inferred when at
 *   least half of the active future dates (rounded down, at least two) are
 *   off schedule, or more than half of the scheduled dates through the
 *   latest date have no row. The off-schedule check leaves out exceptions,
 *   recorded moves and dates past the series' end. Both checks stop at the
 *   end date, so when few dates remain before it, one or two gaps can count
 *   as a schedule change and a single off-schedule date can go unreported.
 *   The proposed changes deactivate off-schedule dates and create dates with
 *   no row, up to the series' latest date, or for four years from a start
 *   that comes after it.
 *
 * A moved workout's original date counts as having a row: it is never created
 * and never counted as missing, so the move isn't undone by a duplicate.
 *
 * `offSchedule` also returns active exception dates (except closed ones) and
 * recorded moves, so the caller can see what a replacement would overlap. The
 * caller must hold those dates, never deactivate them.
 *
 * If neither check indicates a schedule change, leave gaps and off-schedule
 * dates alone through the latest date or an earlier end date. An admin may
 * have moved a workout without recording an exception or deleted it on purpose.
 */
export function scheduleChanges(
  series: ScheduledSeries,
  fromDate: string,
): Pick<RepairPlan, "missing" | "offSchedule"> {
  const start = series.startDate > fromDate ? series.startDate : fromDate;
  const fourYears = `${Number(start.slice(0, 4)) + 4}${start.slice(4)}`;
  const latest = series.dates.at(-1)?.startDate;
  let horizon = fourYears;
  if (latest && latest >= start) {
    horizon =
      series.endDate && series.endDate > latest && fourYears > latest
        ? series.endDate < fourYears
          ? series.endDate
          : fourYears
        : latest;
  }
  const endDate =
    series.endDate && series.endDate < horizon ? series.endDate : horizon;
  const expected = seriesScheduleDates({ ...series, endDate }, 4, fromDate);
  const onSchedule = new Set(expected);
  const existing = new Set([
    ...series.reserved,
    ...series.dates.map(({ startDate }) => startDate),
  ]);
  const toChange = (startDate: string) => ({
    id: 0,
    targetAo: series.targetAo,
    seriesId: series.id,
    startDate,
  });

  const active = series.dates.filter(({ isActive }) => isActive);
  // A live exception can overlap a replacement. Include it for the hold
  // check, but never use it as evidence of a schedule change.
  const offSchedule = active
    .filter(
      ({ exception, startDate }) =>
        exception !== "closed" && !onSchedule.has(startDate),
    )
    .map(({ id, startDate }) => ({
      id,
      seriesId: series.id,
      startDate,
      targetAo: series.targetAo,
    }));
  const missing = expected.filter((date) => !existing.has(date));
  // Up to the latest date; with no dates, or a start after them, all of it.
  const within = (date: string) => !latest || latest < start || date <= latest;
  const expectedWithin = expected.filter(within);
  const missingWithin = missing.filter(within);
  const unmoved = active.filter(
    ({ exception, slotDate, startDate }) =>
      exception === null &&
      slotDate === null &&
      (!series.endDate || startDate <= series.endDate),
  );
  const unmovedOff = unmoved.filter(
    ({ startDate }) => !onSchedule.has(startDate),
  );
  const rescheduled =
    (unmovedOff.length >= 2 &&
      unmovedOff.length >= Math.floor(unmoved.length / 2)) ||
    missingWithin.length * 2 > expectedWithin.length;

  if (rescheduled || ((!latest || latest < start) && missing.length > 0)) {
    return { missing: missing.map(toChange), offSchedule };
  }
  const { endDate: seriesEnd } = series;
  return {
    missing: missing.filter((date) => !within(date)).map(toChange),
    offSchedule: seriesEnd
      ? offSchedule.filter(({ startDate }) => startDate > seriesEnd)
      : [],
  };
}

/** Builds the whole plan: every change `--apply` would make. */
export async function findDrift(
  sql: Queryable,
  options: DriftOptions,
): Promise<RepairPlan> {
  const drifted = await sql<DriftedDate[]>`
    SELECT d.id, d.series_id AS "seriesId", d.time_drift AS "time",
           d.start_date AS "startDate", d.source_ao AS "sourceAo", d.org_id AS "targetAo",
           d.location_drift AS "location",
           d.name_drift AS "name", d.description_drift AS "description",
           d.types_drift AS "eventTypes"
    FROM (${driftedDates(sql, options)}) d
    ORDER BY d.id
  `;
  const deleted = await sql<DateChange[]>`
    SELECT ei.id, ei.series_id AS "seriesId", ei.start_date::text AS "startDate", s.org_id AS "targetAo"
    FROM event_instances ei
    JOIN events s ON s.id = ei.series_id
    WHERE NOT s.is_active
      AND ${deletedScope(sql, options)}
      AND ei.is_active
      AND ei.start_date >= ${today(sql)}
    ORDER BY ei.id
  `;
  const plan: RepairPlan = {
    held: [],
    drifted: [],
    missing: [],
    offSchedule: [],
    deleted: [...deleted],
  };
  if (!options.skipSchedule) {
    const { today: fromDate, series } = await scheduledSeries(sql, options);
    for (const one of series) {
      const changes = scheduleChanges(one, fromDate);
      plan.missing.push(...changes.missing);
      plan.offSchedule.push(...changes.offSchedule);
    }
  }
  // Check all write paths together so a held deactivation cannot fall back
  // to a field update on the same workout.
  const offSchedule = new Set(plan.offSchedule.map((d) => d.id));
  plan.drifted = drifted.filter((d) => !offSchedule.has(d.id));
  const ids = [...plan.drifted, ...plan.offSchedule, ...plan.deleted].map(
    (d) => d.id,
  );
  if (ids.length) {
    const holds = await sql<Omit<HeldDate, "action">[]>`
      SELECT * FROM (
        SELECT ei.id, ei.series_id AS "seriesId",
          CASE
            WHEN ei.series_exception IS NOT NULL THEN 'exception'
            WHEN ei.series_slot_date IS NOT NULL THEN 'moved'
            WHEN EXISTS (SELECT 1 FROM attendance a WHERE a.event_instance_id = ei.id
                         AND a.attendance_type IN ('q', 'co_q')) THEN 'Q or Co-Q'
            WHEN ei.pax_count > 0 OR ei.fng_count > 0 OR EXISTS (
              SELECT 1 FROM attendance a WHERE a.event_instance_id = ei.id
            ) THEN 'attendance'
            WHEN ei.preblast IS NOT NULL OR ei.backblast IS NOT NULL
              OR NULLIF(ei.preblast_rich, 'null'::jsonb) IS NOT NULL
              OR NULLIF(ei.backblast_rich, 'null'::jsonb) IS NOT NULL
              OR ei.preblast_ts IS NOT NULL OR ei.backblast_ts IS NOT NULL THEN 'blast'
            WHEN ei.org_id <> s.org_id THEN 'different AO'
          END AS reason
        FROM event_instances ei JOIN events s ON s.id = ei.series_id
        WHERE ei.id = ANY(${ids}::int[])
      ) candidates WHERE reason IS NOT NULL ORDER BY id
    `;
    const creating = new Set(plan.missing.map((d) => d.seriesId));
    const deletedIds = new Set(plan.deleted.map((d) => d.id));
    const blocked = new Set<number>();
    plan.held = holds.map((d) => {
      if (deletedIds.has(d.id))
        return { ...d, action: "deleted-workout deactivation" };
      if (!offSchedule.has(d.id)) return { ...d, action: "update" };
      if (!creating.has(d.seriesId))
        return { ...d, action: "off-schedule deactivation" };
      // Keeping an old workout while adding its replacement would leave both active.
      blocked.add(d.seriesId);
      return { ...d, action: "reschedule" };
    });
    const held = new Set(plan.held.map((d) => d.id));
    plan.missing = plan.missing.filter((d) => !blocked.has(d.seriesId));
    // A skipped removal must not turn into an update to the old workout.
    for (const { id, seriesId } of drifted) {
      if (blocked.has(seriesId) && offSchedule.has(id) && !held.has(id)) {
        plan.held.push({
          id,
          seriesId,
          action: "update",
          reason: "reschedule skipped",
        });
      }
    }
    plan.drifted = plan.drifted.filter((d) => !held.has(d.id));
    plan.offSchedule = plan.offSchedule.filter(
      (d) => !held.has(d.id) && !blocked.has(d.seriesId),
    );
    plan.deleted = plan.deleted.filter((d) => !held.has(d.id));
  }
  return plan;
}

/** A stable description of a plan, to tell whether two plans match. */
const planKeys = (plan: RepairPlan) =>
  [
    // The series id is part of each key: a date moved to another series
    // would copy that series' values, which nobody reviewed.
    ...plan.drifted.map(
      (d) =>
        `drift:${d.id}:${d.seriesId}:${d.startDate}:${d.sourceAo}:${d.targetAo}:${FIELDS.map((f) => Number(d[f])).join("")}`,
    ),
    ...plan.held.map(
      (d) => `held:${d.id}:${d.seriesId}:${d.reason}:${d.action}`,
    ),
    ...plan.missing.map(
      (m) => `missing:${m.seriesId}:${m.startDate}:${m.targetAo}`,
    ),
    ...plan.offSchedule.map(
      (m) => `off:${m.id}:${m.seriesId}:${m.startDate}:${m.targetAo}`,
    ),
    ...plan.deleted.map(
      (m) => `deleted:${m.id}:${m.seriesId}:${m.startDate}:${m.targetAo}`,
    ),
  ].sort();

export const samePlan = (a: RepairPlan, b: RepairPlan) => {
  const ka = planKeys(a);
  const kb = planKeys(b);
  return ka.length === kb.length && ka.every((key, i) => key === kb[i]);
};

const plural = (n: number) => `${n} date${n === 1 ? "" : "s"}`;

function expectCount(what: string, expected: number, actual: number) {
  if (expected !== actual) {
    throw new Error(
      `Expected to ${what} ${plural(expected)} but did ${actual}. Rolled back.`,
    );
  }
}

/**
 * Makes exactly the changes the dry run showed, inside the caller's
 * transaction. It first locks each series with a planned change and that
 * series' workouts dated, or holding a reserved date, from today on. Series
 * with only held workouts aren't locked. Then it plans again; if the plan
 * isn't the same, it throws so the caller's transaction rolls back rather
 * than write a change nobody reviewed.
 */
async function repairDrift(
  tx: postgres.TransactionSql,
  options: DriftOptions,
  planned: RepairPlan,
): Promise<RepairPlan> {
  // Fail fast rather than queue behind a long write on these tables.
  await tx`SELECT set_config('lock_timeout', '5s', true)`;
  await tx`SELECT set_config('app.source', ${AUDIT_SOURCE}, true)`;
  // Match workout placement's series-first order. FOR UPDATE also blocks
  // new attendance foreign-key checks until the protected plan commits.
  const seriesIds = summarize(planned).map((row) => row.seriesId);
  await tx`
    SELECT id FROM events WHERE id = ANY(${seriesIds}::int[])
    ORDER BY id FOR UPDATE
  `;
  await tx`
    SELECT id FROM event_instances
    WHERE (start_date >= ${today(tx)} OR series_slot_date >= ${today(tx)})
      AND series_id = ANY(${seriesIds}::int[])
    ORDER BY id FOR UPDATE
  `;
  const current = await findDrift(tx, options);
  if (!samePlan(current, planned)) {
    throw new Error(
      "The changes differ from the dry run's. Rolled back; run it again.",
    );
  }

  const driftIds = current.drifted.map(({ id }) => id);
  if (driftIds.length > 0) {
    const updated = await tx<{ id: number }[]>`
      UPDATE event_instances ei
      SET start_time = CASE WHEN d.time_drift THEN d.start_time ELSE ei.start_time END,
          end_time = CASE WHEN d.time_drift THEN d.end_time ELSE ei.end_time END,
          location_id = CASE WHEN d.location_drift THEN d.location_id ELSE ei.location_id END,
          name = CASE WHEN d.name_drift THEN d.name ELSE ei.name END,
          description = CASE WHEN d.description_drift THEN d.description ELSE ei.description END,
          updated = timezone('utc'::text, now())
      FROM (${driftedDates(tx, options)}) d
      WHERE ei.id = d.id AND ei.id = ANY(${driftIds}::int[])
      RETURNING ei.id
    `;
    expectCount("update", driftIds.length, updated.length);
  }

  // Dates without an exception take the series' event types.
  const typeDrift = current.drifted
    .filter((d) => d.eventTypes)
    .map((d) => d.id);
  if (typeDrift.length > 0) {
    await tx`
      DELETE FROM event_instances_x_event_types
      WHERE event_instance_id = ANY(${typeDrift}::int[])
    `;
    await tx`
      INSERT INTO event_instances_x_event_types (event_instance_id, event_type_id)
      SELECT ei.id, x.event_type_id
      FROM event_instances ei
      JOIN events_x_event_types x ON x.event_id = ei.series_id
      WHERE ei.id = ANY(${typeDrift}::int[])
    `;
  }

  const deactivate = [...current.offSchedule, ...current.deleted].map(
    ({ id }) => id,
  );
  if (deactivate.length > 0) {
    const done = await tx<{ id: number }[]>`
      UPDATE event_instances ei
      SET is_active = false, updated = timezone('utc'::text, now()),
          deactivated_by_series_end = s.is_active AND s.end_date IS NOT NULL AND ei.start_date > s.end_date
      FROM events s
      WHERE ei.series_id = s.id AND ei.id = ANY(${deactivate}::int[]) AND ei.is_active
      RETURNING ei.id
    `;
    expectCount("deactivate", deactivate.length, done.length);
  }

  if (current.missing.length > 0) {
    // The row createEventInstancesForSeries builds, with the series' event
    // types and tags.
    const created = await tx<{ id: number; seriesId: number }[]>`
      INSERT INTO event_instances (
        name, description, org_id, location_id, start_date, end_date,
        start_time, end_time, is_active, series_id, is_private, meta, highlight
      )
      SELECT s.name, s.description, s.org_id, s.location_id, m.d, m.d,
             s.start_time, s.end_time, s.is_active, s.id, s.is_private,
             s.meta, s.highlight
      FROM unnest(
        ${current.missing.map(({ seriesId }) => seriesId)}::int[],
        ${current.missing.map(({ startDate }) => startDate)}::date[]
      ) AS m(series_id, d)
      JOIN events s ON s.id = m.series_id
      RETURNING id, series_id AS "seriesId"
    `;
    expectCount("create", current.missing.length, created.length);
    const ids = created.map(({ id }) => id);
    const series = created.map(({ seriesId }) => seriesId);
    await tx`
      INSERT INTO event_instances_x_event_types (event_instance_id, event_type_id)
      SELECT c.id, x.event_type_id
      FROM unnest(${ids}::int[], ${series}::int[]) AS c(id, series_id)
      JOIN events_x_event_types x ON x.event_id = c.series_id
    `;
    await tx`
      INSERT INTO event_tags_x_event_instances (event_instance_id, event_tag_id)
      SELECT c.id, x.event_tag_id
      FROM unnest(${ids}::int[], ${series}::int[]) AS c(id, series_id)
      JOIN event_tags_x_events x ON x.event_id = c.series_id
    `;
  }
  return current;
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

export interface RepairDeps {
  database: string;
  isTTY: boolean;
  findDrift: (options: DriftOptions) => Promise<RepairPlan>;
  /** Runs `repairDrift` in one transaction; throwing rolls it back. */
  inTransaction: (
    fn: (
      repair: (
        options: DriftOptions,
        planned: RepairPlan,
      ) => Promise<RepairPlan>,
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
        fn((options, planned) => repairDrift(tx, options, planned)),
      );
    },
  };
}

export type RepairOutcome = "nothing" | "dry-run" | "declined" | "applied";

const SKIP_LABELS: [keyof DriftOptions, string][] = [
  ["skipLocation", "locations"],
  ["skipName", "names"],
  ["skipDescription", "descriptions"],
  ["skipEventTypes", "event types"],
  ["skipSchedule", "the schedule"],
];

export async function runRepair(
  args: RepairArgs,
  deps: RepairDeps,
): Promise<RepairOutcome> {
  const { apply: _apply, ...options } = args;
  const scope = args.allSeries
    ? "every series"
    : "series named by an approved update request";
  const skipped = SKIP_LABELS.filter(([key]) => options[key]).map(
    ([, label]) => label,
  );
  const leaving =
    (skipped.length > 0 ? `, leaving ${skipped.join(", ")} alone` : "") +
    (options.skipAo ? ", not reporting AO-only differences" : "");
  deps.print(`Database ${deps.database}, checking ${scope}${leaving}.`);

  const planned = await deps.findDrift(options);
  if (isEmpty(planned)) {
    deps.print(
      planned.held.length
        ? formatSummary(planned, "would change") + "\nNo automatic changes."
        : "No drifted future dates.",
    );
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
    `Type ${deps.database} to make these changes (anything else stops): `,
  );
  if (typed.trim() !== deps.database) {
    deps.print("Stopped: nothing written.");
    return "declined";
  }

  let applied: RepairPlan | undefined;
  await deps.inTransaction(async (repair) => {
    applied = await repair(options, planned);
  });
  // Only after inTransaction resolves has the transaction committed, so a
  // failed commit never shows a success count.
  deps.print(formatSummary(applied ?? planned, "changed"));
  return "applied";
}
