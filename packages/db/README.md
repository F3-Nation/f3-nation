# @acme/db

Schema, migrations, seeds and database CLIs. How migrations are written and
deployed: [`docs/db-migrations.md`](../../docs/db-migrations.md). Rules for
changing this package: [`AGENTS.md`](AGENTS.md).

## Repairing a series' future dates

A recurring series (an `events` row with a `day_of_week`) owns its dates in
`event_instances`. A date without a `series_exception` should carry the
series' start time, end time, location, AO and name; when it doesn't, the
Slack calendar and Q sign-ups show the wrong value.

```bash
pnpm db:repair:series-drift
```

finds active, future (today in UTC or later) dates without a series exception
whose values differ from their active series, and prints how many each series
has. It only reads. By default it checks series that have an approved map
update request; `--all-series` checks every active series, where a
difference may be a deliberate per-date edit made without an exception, so
review that list before writing it.

`--apply` asks you to type the database name, then sets those dates to the
series' values in one transaction. It aborts and rolls back if the number of
dates changed since the check. Audit history records the writes with source
`series-drift-repair`.

It connects to `DATABASE_URL` from `packages/db/.env` unless you export one
first (`dotenv` never overrides an exported variable), and prints only the
database name, series ids and counts.
