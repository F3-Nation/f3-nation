# API operator scripts

## Repairing a series' future dates

A recurring series (an `events` row with a `day_of_week`) owns its dates in
`event_instances`. When the series is created, edited or deleted, the API's
series cascade (`src/lib/cascade-service.ts`) brings its dates from today on
in line. Where that cascade didn't run, the Slack calendar and Q sign-ups show
the wrong dates or values.

```bash
pnpm db:repair:series-drift
```

finds what the cascade would have changed and prints, per series id, how many
changes of each kind it would make. It only reads. For an active series:

- **AO:** every date gets the series' AO.
- **Time, location, name and description:** a date without a
  `series_exception` gets the series' values. Every exception date keeps its
  own (the series' earlier values aren't stored, so there's no telling which
  exception values were deliberate).
- **Event types:** a date without a `series_exception` gets the series' set.
  Every exception date keeps its own, since an admin may have set them on
  purpose. Here the repair keeps more than the cascade: a series edit through
  the API still gives exception dates the series' event types.
- **New dates:** a series with no future dates (one created through a map
  request) gets four years of them, as series creation does, with the
  series' values, event types and tags.
- **A later end date:** the schedule's dates after the series' latest date
  are created through its end date, at most four years ahead.
- **An earlier end date:** active dates without an exception after the
  series' end date are deactivated.
- **Schedule changes:** a weekday, cadence or start-date change shows up as
  many off-schedule dates or many missing ones. When half of a series' active
  future dates without an exception (rounded down, and at least two) are off
  its schedule, or more than half of the schedule's dates up to its latest
  date have no row, the off-schedule dates are deactivated and the
  schedule's dates are created up to the series' latest date (or for four
  years from a start after it). Otherwise the dates up to the latest one are
  left alone: an admin can move one date to another day without an
  exception, and a gap may be a date someone deleted.

For an inactive series, its active future dates are deactivated
(deleted-workout dates). Past dates and inactive dates are never changed, and
privacy, highlight, meta and existing dates' event tags aren't checked.

By default it checks series that an approved map update request names, or
whose AO an approved AO-level request (an AO edit or move) names, since such a
request records only one of the AO's series. An inactive series is checked
only when an approved `delete_event` or `delete_ao` request deleted it.
`--all-series` checks every series.

Some differences are deliberate per-date edits made without an exception, so
read the per-kind counts before writing:

- **Location:** a one-off away workout. A series with one or two location
  changes among many of other kinds is likely one. `--skip-location` leaves
  every location as it is.
- **Name:** a Q's title from the Slack preblast form, which saves a name
  without setting an exception. `--skip-name` leaves every name as it is.
- **AO:** a date moved to another AO on purpose. `--skip-ao` leaves every AO
  as it is.
- `--skip-description` and `--skip-event-types` leave those as they are, and
  `--skip-schedule` creates no dates and deactivates none that are off the
  schedule.

`--apply` asks you to type the database name, then makes the changes the dry
run listed in one transaction. It locks the series and their future dates,
plans again, and rolls back if the plan changed. Audit history records the
writes with source `series-drift-repair`. Pressing Ctrl+D at the prompt stops
without writing.

It connects to `DATABASE_URL` from `packages/api/.env` unless you export one
first (`dotenv` never overrides an exported variable), and prints only the
database name, series ids and counts.

### Undoing a repair

Each changed date's earlier values are in `public_history.event_instances`.
This puts back every date's values from before its first repair, so it also
overwrites any edit made to that date since; add a `changed_at` bound to undo
one run only. It doesn't delete the dates the repair created (rows in
`public_history.event_instances` with `op = 'I'` and the same source) or put
back event types.

```sql
BEGIN;
SELECT set_config('app.source', 'series-drift-repair-undo', true);
UPDATE event_instances ei
SET start_time = h.old_row ->> 'start_time',
    end_time = h.old_row ->> 'end_time',
    location_id = (h.old_row ->> 'location_id')::int,
    org_id = (h.old_row ->> 'org_id')::int,
    name = h.old_row ->> 'name',
    description = h.old_row ->> 'description',
    is_active = (h.old_row ->> 'is_active')::boolean,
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
