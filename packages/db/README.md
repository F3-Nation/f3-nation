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
with a count per field. It only reads. By default it checks series that have
an approved map update request; `--all-series` checks every active series.

A date at another location without an exception is also how the map shows a
one-off away workout, so read the location counts before writing: a series
with one or two location dates among many dates of other drift is likely an
away workout. `--skip-location` leaves every location as it is.

`--apply` asks you to type the database name, then sets the dates the dry run
listed to the series' values in one transaction. It re-reads them under a row
lock first and rolls back if they aren't the same dates. Audit history
records the writes with source `series-drift-repair`.

It connects to `DATABASE_URL` from `packages/db/.env` unless you export one
first (`dotenv` never overrides an exported variable), and prints only the
database name, series ids and counts.
