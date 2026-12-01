# @acme/db

Schema, migrations, seeds and database CLIs. How migrations are written and
deployed: [`docs/db-migrations.md`](../../docs/db-migrations.md). Rules for
changing this package: [`AGENTS.md`](AGENTS.md).

## Repairing a series' future dates

A recurring series (an `events` row with a `day_of_week`) owns its dates in
`event_instances`. Every date carries the series' AO, and a date without a
`series_exception` also carries its start time, end time, location and name;
when one doesn't, the Slack calendar and Q sign-ups show the wrong value.

```bash
pnpm db:repair:series-drift
```

finds active dates on or after the current UTC calendar date that differ from
their active series by those rules, and prints how many dates each series has,
with a count per field. It only reads. By default it checks series that an
approved map update request names, or whose AO an approved AO-level request
(an AO edit or move) names, since such a request records only one of the AO's
series; `--all-series` checks every active series.

It checks time, location, AO and name only: description, privacy, highlight,
meta and event types are left alone, and so is every exception date's time,
location and name.

Some differences are deliberate per-date edits made without an exception, so
read the per-field counts before writing:

- **Location:** a one-off away workout. A series with one or two location
  dates among many dates of other drift is likely one. `--skip-location`
  leaves every location as it is.
- **Name:** a Q's title from the Slack preblast form, which saves a name
  without setting an exception. `--skip-name` leaves every name as it is.
- **AO:** a date moved to another AO on purpose. `--skip-ao` leaves every AO
  as it is.

`--apply` asks you to type the database name, then sets the dates the dry run
listed to the series' values in one transaction. It re-reads them under a row
lock first and rolls back if they aren't the same dates. Audit history
records the writes with source `series-drift-repair`. Pressing Ctrl+D at the
prompt stops without writing.

It connects to `DATABASE_URL` from `packages/db/.env` unless you export one
first (`dotenv` never overrides an exported variable), and prints only the
database name, series ids and counts.

### Undoing a repair

Each repaired date's earlier values are in `public_history.event_instances`.
This puts back every date's values from before its first repair, so it also
overwrites any edit made to that date since; add a `changed_at` bound to undo
one run only:

```sql
BEGIN;
SELECT set_config('app.source', 'series-drift-repair-undo', true);
UPDATE event_instances ei
SET start_time = h.old_row ->> 'start_time',
    end_time = h.old_row ->> 'end_time',
    location_id = (h.old_row ->> 'location_id')::int,
    org_id = (h.old_row ->> 'org_id')::int,
    name = h.old_row ->> 'name',
    updated = timezone('utc'::text, now())
FROM (
  SELECT DISTINCT ON (row_id) row_id, old_row
  FROM public_history.event_instances
  WHERE changed_via = 'series-drift-repair' AND op = 'U'
  ORDER BY row_id, id
) h
WHERE ei.id = h.row_id::int;
COMMIT;
```
