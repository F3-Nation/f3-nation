# ADR 0010: Analytics data is shared as files that people query themselves

- **Date:** 2026-12-29
- **Author(s):** @evanpetzoldt

## Amendments

| #   | Date | Amended by | What changed |
| --- | ---- | ---------- | ------------ |

## Context

Region admins build their own dashboards, scripts and website integrations
from F3's nationwide analytical data. They get it from BigQuery, which has two
problems:

- **Access is granted by hand.** Each person needs a Google account and
  Google Cloud permissions that someone sets up one at a time. That is slow,
  and it is easy to grant more than intended.
- **F3 pays for the data each query scans**, so one inefficient dashboard can
  cost more than everyone else's use combined.

The analytics job already publishes the same data as Parquet files: events,
attendance, upcoming events and missing backblasts
([data contract](../specs/analytics-parquet-etl.md)). DuckDB, a free query
engine that runs inside a program or a web page, can query those files with no
data warehouse. Other common data tools read them too.

The people asking for this write SQL today, and each dashboard or website
wants something slightly different, so a fixed set of endpoints would not
cover them. Two kinds of builder need different things:

- **Scripts, dashboards and apps with a server** can keep a key secret and need
  the full data.
- **Region websites** often have no server. Anything in their pages, a key
  included, can be copied by every visitor.

## Decision

**F3 shares analytics data as Parquet files, and builders query them with their
own tools. An API endpoint lists the current files. Files with nothing about
individual people are public. Files with the full data need a read-only
analytics API key, which gets links that expire.**

F3 does not run SQL for anyone. This is offered alongside BigQuery and doesn't
replace it.

### Two sets of files

The analytics job builds both sets for sharing, each from an explicit list of
columns. Its existing files are not shared as they are, because whoever can
read a file can read every column and row in it.

|                    | Public files                                                                                                                      | Full files                                                                                   |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **Who**            | Anyone, web pages included                                                                                                        | Holders of an analytics key                                                                  |
| **Holds**          | Past events with date, time, region, AO, type, tags, and PAX and FNG counts; upcoming events with the same details and no counts  | Events, attendance, upcoming events and missing backblasts for every region                  |
| **Leaves out**     | Members' names, user ids, avatars, attendance rows, Qs, and free text such as event names, descriptions, preblasts and backblasts | Free-form `meta` columns, because nothing controls what is stored in them                    |
| **Hidden events**  | Leaves out private events, inactive events, events flagged `exclude_from_pax_vault`, and anything under an inactive org           | Includes events marked private and events flagged `exclude_from_pax_vault`, as BigQuery does |
| **Kept in**        | A bucket of its own, holding nothing else, that anyone can read                                                                   | A private bucket that is never opened to the public                                          |
| **How it's found** | An endpoint that needs no key                                                                                                     | An endpoint that needs a key and returns expiring links                                      |

- The `exclude_from_pax_vault` flag governs PAX Vault's own datasets. The public
  files follow it as well, because a region that hid an event there would not
  expect to find it published to everyone.
- The full files hold members' F3 names, avatars, home regions and attendance.
  Preblast and backblast text goes in a file of its own: it is most of the size
  of the event data, and most queries don't need it.
- Building the public files needs a change to the analytics job, because its
  existing files don't mark private events.

### Listing the files

- Both endpoints return the current release's id and publish time, and each
  file's name, link, size and columns.
- Builders always start from the endpoint and never build a file's address
  themselves, so files can move or be replaced.
- A release's files never change once published, and stay readable for at least
  a day after a newer release replaces them, so a query in progress doesn't
  break.

### Access to the full files

- A new permission, `analytics.read`, is held only by a new role,
  `analytics_reader`. Only API keys can hold the role, and no other role
  includes the permission, so existing admin and editor keys gain nothing
  ([ADR 0002](0002-permission-based-authorization.md)).
- An analytics key holds no other role, so it can't read or change anything
  else in the API.
- Anyone who is an admin of an org can create one for that org. The org
  records who may manage the key. It does not limit the data the key can read:
  every key reads every region, as BigQuery users can.
- Every analytics key must expire within a year of being created.
- A link works for about an hour, for one file, for reading only. The API
  limits how often a key can ask for links and records which key asked.
- Links to the full files are for programs on a server or a person's own
  computer. A page that receives one gives every visitor the whole file. The
  private bucket doesn't allow requests from web pages, which stops this
  mistake from working but isn't a security control.

### Before building

Two things have to happen first:

- **Security approval, one for each set of files.** The analytics data contract
  rules out direct end-user access and requires a security owner to approve who
  reads these files. The contract has to be updated to match. Either set can
  launch without the other.
- **A test that DuckDB works with expiring links.** DuckDB can fetch only the
  parts of a Parquet file that a query needs, but Google's documentation
  doesn't say whether an expiring link allows every request DuckDB makes to do
  that. If it doesn't work, builders download the whole file and query their
  copy, which always works but transfers more data.

## Alternatives considered

- **Run people's SQL for them through the API.** Callers would send SQL to a
  private service that runs DuckDB and returns JSON. It is the easiest option
  for builders, who would need no query engine. Not chosen as the first step:
  F3 would run SQL written by people it doesn't supervise, and for websites by
  strangers, so each query would need its own locked-down process with memory
  and time limits. DuckDB's own memory limit is not enough, because a single
  function call can allocate past it and take down the server. That is a lot to
  build and keep secure, and it protects less than it seems to: a key holder
  could copy the full data one page of results at a time. It can be added later
  over the same files if builders struggle to run DuckDB themselves.
- **Keep BigQuery only, and automate access.** Granting and removing Google
  permissions from F3 roles would fix the manual work. Rejected as the answer
  here because users would still need Google accounts, F3 would still pay per
  scan, and access would have to be removed reliably when someone stops being
  an admin. BigQuery stays for the tools that connect to it directly.
- **Give people Google Cloud permission to read the files.** Rejected: it brings
  back the Google accounts and hand-made grants this is meant to replace.
- **Share the analytics job's existing files.** Nothing new to build. Rejected:
  they include the `meta` columns, and the private events in them can't be told
  apart.
- **Make one set of files, public or not.** Rejected: a public set can't hold
  attendance or names, which dashboards need, and a keyed set can't be used by
  a web page.
- **Published saved queries for websites.** An admin would write a query once
  and get a public link that runs only that query. Rejected: the queries have
  to be stored, managed and reviewed, and one careless query could publish
  members' data.
- **Fixed endpoints for common questions.** Still a good choice for widely used
  numbers. Rejected as the answer here because every new question would wait
  for an engineer.
- **A hosted service or a Postgres endpoint** (such as MotherDuck). Rejected:
  it puts member data and another set of accounts with a new vendor, or adds a
  database server to run and secure, for a modest amount of use.
- **Limit each key to its own region.** Rejected: admins compare regions and
  build nationwide views today, and BigQuery already gives them that.

## Consequences

**Better:**

- An admin can go from nothing to a working query without a Google account or
  a manual grant.
- A website builder can chart workouts and turnout without a server, an account
  or an engineer's help.
- There is no new service to run, and F3 never runs anyone else's SQL. A heavy
  query slows only the person who wrote it.
- An analytics key can't change F3 data, and it stops working by itself.

**Accepted risks:**

- **F3 pays for downloads, and nothing caps them.** Anyone can download the
  public files as often as they like, and a link to a full file can be used
  repeatedly until it expires. An app that fetches whole files for every query
  is the likely cause. Small files, caching and a guide that shows how to keep
  a local copy reduce the cost, and a budget alert has to be in place at
  launch. An alert reports a cost. It doesn't stop one.
- **Data that has been copied can't be taken back.** That applies to everything
  in the public files. For the full files, revoking a key stops new links, but
  not links already given out or copies already made.
- **A link works for whoever has it.** Anyone it is passed to can read that file
  until it expires.
- **F3 can see who asked for links, not what they looked for.**
- **A key can outlive its owner's admin role**, because keys act on their own
  grants. Expiry limits how long, and an org's admins can revoke it sooner.
- **More people can read private and hidden events** in the full files, and
  nothing in the files marks them. The user guide has to say it.
- **An event with very few PAX says something about a person** to someone who
  knows who was there, even in the public files.
- **The two sets give different totals**, because the public files leave events
  out. The user guide has to say why.
- **Builders have to run a query engine.** In a web page that is a download of
  several megabytes before the first chart appears, which is slow on a phone.
- **File and column names become something people depend on.** Renaming or
  removing one breaks their work, so changes need notice and a period when both
  versions are published.

**Watch for:**

- Analytics keys, or links to full files, placed in browser code. Pages use the
  public files. Anything that needs the full data reads it from a server.
- Requests to add a person's name to the public files, such as for a Q
  leaderboard. That changes what they are and needs a new decision.
- Requests to add email addresses, `meta` columns or other new data to the full
  files. Each one widens what every key can read and needs its own review.
- Anything else being stored in the public bucket. Everything in it is
  published to everyone.
