# ADR 0010: Analytics data is queried with SQL through the API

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
([data contract](../specs/analytics-parquet-etl.md)). DuckDB, a query engine
that runs inside a program, can query those files with no data warehouse.

The people asking for this write SQL today, and their questions vary too much
for a fixed set of endpoints. So the choice is how to let people outside F3's
engineering team run SQL they wrote themselves without putting F3's other
systems, secrets or members' private data at risk.

## Decision

**Region admins send SQL to the F3 API with a read-only analytics API key. The
API checks the key and passes the SQL to a separate private service, which
runs it with DuckDB over the published Parquet files and returns JSON. Web
pages can send SQL without a key, but only to a separate public dataset that
holds nothing about individual people.**

This is offered alongside BigQuery. It doesn't replace it.

The sections up to "Public SQL for websites" describe keyed access to the full
data. Public access reuses the same containment, with the differences listed in
that section.

### Where the SQL runs

- The main API is the only way in. It checks the key and its permission,
  limits how often each key can query, and never forwards the key.
- The query service accepts calls only from the main API's Google service
  account. It holds no secrets, can't reach the F3 database, and can read only
  the analytics files. PAX Vault's files share the bucket and include email
  addresses, so access to the whole bucket is not allowed.

### How the SQL is contained

Each layer has to hold without relying on the others:

- **One disposable process per query**, with no inherited environment, a
  memory cap set by the operating system, and a time limit after which it is
  killed. DuckDB's own memory limit is not enough: a single function call can
  allocate past it and take down the whole server.
- **DuckDB is locked down** before it sees the SQL: read-only, no network, no
  extensions, no files beyond the ones it serves, and no way to change those
  settings.
- **Only a single `SELECT` is accepted**, as judged by DuckDB's parser and not
  by searching the text.
- **Results are limited** in rows and size.

### Who may query

- A new permission, `analytics.query`, is held only by a new role,
  `analytics_reader`. Only API keys can hold the role, and no other role
  includes the permission, so existing admin and editor keys gain nothing
  ([ADR 0002](0002-permission-based-authorization.md)).
- An analytics key holds no other role, so it can't read or change anything
  else in the API.
- Anyone who is an admin of an org can create one for that org. The org
  records who may manage the key. It does not limit the data the key can read.
- Every analytics key must expire within a year of being created.

### What they can see

- **Every key reads every region**, as BigQuery users can.
- The data includes members' F3 names, avatars, home regions and attendance,
  and the full text of backblasts.
- **No events are filtered out.** Events marked private and events flagged
  `exclude_from_pax_vault` are included, as in BigQuery. That flag governs
  PAX Vault's own datasets only.
- Free-form `meta` columns are left out, because nothing controls what is
  stored in them. A useful field can be added by name after review. Users must
  not be able to get around this by reading the files directly.

The analytics data contract rules out direct end-user access and requires a
security owner to approve who reads these files. This decision needs that
approval, and the contract has to be updated to match before anyone outside
the engineering team is given a key.

### Public SQL for websites

A region's website often has no server of its own, so its pages can't keep an
API key secret. Public SQL serves those pages.

- **No key is needed.** Anything in a web page can be copied by its visitors,
  so a key there would protect nothing. A request with a key that holds no
  roles is treated as having no key, as elsewhere in the API. What protects
  members is that the dataset is safe for anyone to query in any way.
- **It is a separate set of files**, built by the analytics job from an explicit
  list of columns. It is not a view or a filter over the full files, so no SQL
  can reach what was left out.
- **It holds events, not people**: past events with their date, time, region,
  AO, type and tags, and their PAX and FNG counts, and upcoming events with the
  same details and no counts. It has no members' names, user ids, avatars, attendance
  rows, Qs, or free text such as event names, descriptions, preblasts and
  backblasts.
- **Private events, inactive events and events flagged
  `exclude_from_pax_vault` are left out**, along with anything under an
  inactive org. The full files don't mark private events, so the analytics job
  has to apply this when it builds the public files.
- **It has its own endpoint and its own servers.** The endpoint alone decides
  which dataset is used, never the SQL or the caller. The public servers run
  under a Google service account that can read only the public files, and they
  have their own cap, so website traffic can't slow admins' queries or raise
  the cost without limit.
- **Limits are tighter** than for keyed queries, and requests are limited by
  visitor address. The same SQL against the same data release is answered from
  a saved result, because a widget sends the same query for every visitor.

Publishing this dataset needs its own security approval, separate from the one
for keyed access. Either kind of access can launch without the other.

## Alternatives considered

- **Keep BigQuery only, and automate access.** Granting and removing Google
  permissions from F3 roles would fix the manual work. Rejected as the answer
  here because users would still need Google accounts, F3 would still pay per
  scan, and access would have to be removed reliably when someone stops being
  an admin. BigQuery stays for the tools that connect to it directly.
- **Run DuckDB inside the main API.** The least to build. Rejected: one heavy
  query could slow or crash the API that the map and the Slack bot depend on,
  and users' SQL would run beside the API's secrets and database connection.
- **Serve it from PAX Vault**, which already loads these release files.
  Rejected: it holds member emails, sign-in secrets and a BigQuery key, uses
  DuckDB for its own sign-in checks, and has to be public. The code that finds
  and loads a release can be shared without sharing the server.
- **Let users query the files themselves**, through download links or with
  DuckDB-Wasm, which runs DuckDB in a web page. The cheapest to run, and DuckDB
  can often fetch only the parts of a file a query needs. Rejected for the full
  files: whoever can read a file can copy all of it, including the columns the
  API leaves out, and no key limit, row limit or rate limit applies. A link
  that expires limits when a file can be copied, not how much. For the public
  files that objection doesn't apply, but every visitor would download a
  database engine of several megabytes to show a small widget. Offering the
  public files for download as well remains possible.
- **Published saved queries for websites.** An admin would write a query once
  and get a public link that runs only that query. It allows results drawn from
  the full data, and the load is predictable. Rejected as the first step: the
  queries have to be stored, managed and reviewed, one careless query could
  publish members' data, and pages couldn't ask anything new. It is the option
  to return to if websites need data the public dataset leaves out.
- **Give websites a key to the full data.** Rejected: every visitor could copy
  the key and read everything it can.
- **Fixed endpoints for common questions.** The safest, and still a good
  choice for widely used numbers. Rejected as the answer here because every
  new question would wait for an engineer.
- **A hosted service or a Postgres endpoint** (such as MotherDuck). Rejected:
  it puts member data and another set of accounts with a new vendor, or adds a
  database server to run and secure, for a modest amount of use.
- **Limit each key to its own region.** Rejected: admins compare regions and
  build nationwide views today, and BigQuery already gives them that.

## Consequences

**Better:**

- An admin can go from nothing to a working query without a Google account or
  a manual grant.
- An analytics key can't change F3 data, and it stops working by itself.
- A bad query affects only the query service. Its cost is capped by how many
  servers it may start, not by how much data a query scans.
- A website builder can chart workouts, attendance counts and FNGs without a
  server, an account or an engineer's help.

**Accepted risks:**

- **F3 runs SQL written by people it doesn't supervise.** A flaw in DuckDB
  could get past its settings. That is why the service has no secrets and no
  database access: what an attacker could reach is close to what a key already
  allows. DuckDB security updates need to be applied promptly.
- **A leaked key exposes the nationwide dataset** until it is revoked or
  expires. Data already copied can't be taken back.
- **A key can outlive its owner's admin role**, because keys act on their own
  grants. Expiry limits how long, and an org's admins can revoke it sooner.
- **More people can read private and hidden events**, and nothing in the
  results marks them. A region that hides an event from PAX Vault may not
  expect this, so the user guide has to say it.
- **Column names and DuckDB's SQL dialect become something people depend on.**
  Renaming a column or changing engines will break their dashboards.
- **There is one more service to run**, and a second place besides BigQuery
  where people get the same numbers.
- **The first query after a quiet period is slow** if the service shuts down
  when idle. Keeping a server running fixes that at a higher monthly cost.
- **Anyone can send SQL to the public servers**, not only F3 admins. The
  containment has to hold against strangers, and public access must not launch
  until the attack tests pass against the deployed service.
- **Public data can't be recalled.** If a column turns out to be sensitive,
  removing it doesn't remove the copies people made. An event with very few PAX
  can also say something about a person to someone who knows who was there.
- **Public queries can be crowded out.** Limits by address don't stop someone
  using many addresses. The cap on servers protects the cost and admins'
  queries, not other websites.
- **Two datasets give different totals**, because the public one leaves events
  out. The user guide has to say why.

**Watch for:**

- Keys placed in browser code. Anyone who views the page can read them. Pages
  use the public dataset; anything that needs the full data queries it from a
  server.
- Requests to add a person's name to the public dataset, such as for a Q
  leaderboard. That changes what the dataset is and needs a new decision.
- Requests to add email addresses, `meta` columns or other new data. Each one
  widens what every key can read and needs its own review.
- Requests to give the query service database access or secrets. That removes
  the main protection this decision rests on.
