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

The command prints proposed changes and holds by series ID without writing. Existing
workouts never change AO: another host may be intentional. The repair leaves
the entire workout alone when it finds a different host, an exception, a
recorded move, attendance or blast evidence. See the [hold rules](../../../docs/specs/series-status-cascade.md#drift-repair-safeguards).
The following rules apply only to unprotected workouts in active series:

- **Time, location, name, description and event types:** copy the series' values.
- **New dates:** a series with no future dates (one created through a map
  request) gets up to four years of them, as series creation does, with the
  series' values, event types and tags. A moved workout reserves both its
  actual date and its original slot.
- **A later end date:** the schedule's dates after the series' latest date
  are created through its end date, at most four years ahead.
- **An earlier end date:** active dates without an exception after the
  series' end date are deactivated.
- **Schedule changes:** a weekday, cadence or start-date change shows up as
  many off-schedule dates or many missing ones. The off-schedule count excludes
  exceptions, recorded moves and dates after the series' end date from both
  sides of the comparison. The repair treats the series as rescheduled if at
  least half of the remaining active future dates (rounded down, at least two)
  are off schedule, or more than half of the scheduled dates through the latest
  workout have no row. It deactivates off-schedule dates and creates missing
  dates through the latest workout (or for four years from a start after it).
  Otherwise it preserves gaps and off-schedule dates through the latest workout
  or an earlier end date. An admin may have moved a workout without recording
  an exception or deleted it intentionally.
  When an earlier end date leaves only a few scheduled dates, one or two gaps
  can count as a reschedule, and a single off-schedule date can be left
  active without being reported. Compare a shortened series' remaining
  workouts with its schedule before applying.

If a series needs new dates but an off-schedule workout is protected, the
repair skips both parts of the reschedule. Review the series manually before
adding replacements. An active time change or miscellaneous exception can
block the swap; a closed date stays closed without blocking it. The hold
counts include updates withheld because the reschedule was skipped.

For an inactive series, only unprotected active future dates are deactivated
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
- **AO:** `--skip-ao` omits AO-only differences from the report. It never
  allows another change to a workout hosted by a different AO.
- `--skip-description` and `--skip-event-types` leave those as they are, and
  `--skip-schedule` creates no dates and deactivates none that are off the
  schedule. It does not skip inactive-series cleanup.

`--apply` builds a fresh preview, asks you to type the database name, then
makes the listed changes in one transaction. It locks each series with a
planned change and that series' workouts with an upcoming date or reserved
slot, plans again, and rolls back if the plan changed. Audit history records the
writes with source `series-drift-repair`. Pressing Ctrl+D at the prompt stops
without writing.

It connects to `DATABASE_URL` from `packages/api/.env` unless you export one
first (`dotenv` never overrides an exported variable), and prints only the
database name, series ids and counts.

### Undoing a repair

For a committed repair, follow the [scoped rollback procedure](../../../docs/specs/series-status-cascade.md#repair-rollback).
Don't restore every repaired date to its oldest values in audit history: that
would undo later edits and could restore workouts that were deliberately canceled.
