# Annual review dates and rows due for review

> Human designer: Tackle (@taterhead247)

## 1. Summary

Every org, location and event carries the date it was last reviewed. A new
row starts reviewed on the day it is created. Region leaders record a review
in admin by confirming that an edit window is accurate, and anyone, signed in
or not, can list the active rows in active branches that haven't been
reviewed since the current cycle's threshold date, so regions can see which
of their orgs, locations and events are due for review before the
deactivation date. The homepage's `/last-reviewed` page shows progress and editing activity above that list.

## 2. Context & links

- App(s) affected: api, admin, db, shared, homepage
- Key code:
  - `packages/shared/src/app/annual-review.ts` (the cycle's dates)
  - `packages/api/src/router/last-reviewed.ts` (`GET /v1/last-reviewed`, `/progress` and `/activity`)
  - `packages/db/drizzle/0048_review_activity.sql` (activity counts and reload boundary)
  - `packages/validators/src/index.ts` (`lastAnnualReview` on org, location and
    event inputs)
  - `packages/validators/src/review-date.ts` (the future-date check)
  - `packages/api/src/router/review-date.ts` (API validation and offset handling)
  - `apps/admin/src/app/_components/modal/annual-review-field.tsx` (the
    "Is everything accurate?" checkbox in `admin-org-edit-modal.tsx`,
    `admin-locations-modal.tsx` and `admin-workouts-modal.tsx`)
  - `apps/admin/src/app/locations/locations-table.tsx` and
    `apps/admin/src/app/workouts/workouts-table.tsx` (the Last Annual Review
    column, alongside the org tables')
  - `packages/api/src/router/org.ts` (`SENSITIVE_ORG_FIELD_MASK`)
  - `apps/homepage/src/app/last-reviewed/` (the page and
    `_components/review-dashboard.tsx` for the summaries)

### Review cycle

`packages/shared/src/app/annual-review.ts` defines the calendar dates
`thresholdDate` and `deactivationDate` and the inclusive UTC launch instant
`campaignStart`. The threshold sets the review year; the launch instant
separates campaign activity from earlier maintenance.

### Terms

- **Due:** a row is due when it is active (`is_active = true`) and its
  `last_annual_review` is null or earlier than `thresholdDate`. A row reviewed
  on the threshold day, or with a later date, is not due. A row's `created`
  date plays no part.
- **Rows:** orgs of every `org_type` (`nation` included), locations and
  events. One-off `event_instances` are not rows. Each row is judged on its
  own `last_annual_review` only.
- **Owning org:** for a location or event, its `org_id`; for an org, its
  parent (none for the nation).
- **Inactive branch:** a row is in an inactive branch when its owning org, or
  any org above that, is inactive.

## 3. User stories

- As a region leader, I want to record when an org, location or event was
  last reviewed so that its freshness is on record.
- As anyone, signed in or not, I want to list the rows due for review in a
  region, or across the nation, so that I can see what needs attention before
  the deactivation date.
- As a region leader, I want a page that lists my region's due rows with links
  to where I edit them, so that I can work through them.

## 4. Acceptance criteria (testable, non-contradictory)

### Stored dates

- **AC-1** — GIVEN the database WHEN its schema is read THEN `orgs`,
  `locations` and `events` each have a nullable `last_annual_review` date
  column defaulting to the current UTC date, in both the Drizzle schema and
  the Python models.
- **AC-1a** — GIVEN an editor WHEN they create an org, location or event
  without a `lastAnnualReview` THEN its stored review date is the UTC date
  it was created, so a new row isn't due straight away. A row created any
  other way that leaves the column out (the Slack bot, an approved change
  request) gets the same date.

### Editing a review date

- **AC-2** — GIVEN an editor of a location's or event's owning org WHEN they
  save a new `lastAnnualReview` THEN the stored value equals the date sent,
  and `location.byId` / `event.byId` return it.
- **AC-3** — GIVEN a location or event with a stored review date WHEN a save
  sends `lastAnnualReview: null` THEN the API refuses it with `BAD_REQUEST`
  and the message "A review date can't be removed. Pick a new date instead.",
  and the stored date is unchanged. A save that leaves the field out keeps
  the stored date.
- **AC-4** — GIVEN an editor whose grants, direct or inherited from an
  ancestor org, don't cover the owning org WHEN they save
  `lastAnnualReview` on a location or event THEN the API refuses it with
  `UNAUTHORIZED`, the same code as the existing update, and the stored date
  is unchanged.
- **AC-5** — GIVEN the admin edit window for an existing org, location or
  workout WHEN it opens THEN it shows an unchecked "Is everything accurate?"
  box with the stored review date ("Never reviewed" when there is none).
  Saving with the box checked sends the admin's local date as
  `lastAnnualReview`; saving with it unchecked sends no `lastAnnualReview`,
  so a review recorded since the window opened isn't undone. The box isn't
  shown when adding a new one.
- **AC-5a** — GIVEN the admin Locations or Workouts table WHEN it lists rows
  THEN it has a sortable Last Annual Review column showing each row's stored
  date as a local date, blank when there is none, as the org tables do.
  `location.all` and `map.event.all` return `lastAnnualReview` and accept it
  as a sort key.

- **AC-24** — GIVEN an editor creating or updating an org, location or event
  WHEN a Last Annual Review date later than the editor's local today is sent
  with their UTC offset THEN the API refuses it with `BAD_REQUEST` and leaves
  stored records unchanged. The API computes today using server
  time and `reviewUtcOffsetMinutes` (integer minutes east of UTC, from -720
  to 840). When no offset is supplied, the latest permitted date is today in
  UTC+14, so a valid local today is accepted in every time zone.

### Public review dates

- **AC-6** — GIVEN a signed-out caller WHEN `event.byId`, `org.byId` or
  `org.all` returns an entity THEN it includes the stored `lastAnnualReview`,
  while `org.byId` and `org.all` still return null for email, phone and meta.
  These endpoints hide private, inactive and inactive-branch rows from
  signed-out callers. `location.all` also returns each location's
  `lastAnnualReview` to signed-out callers.

### Rows due for review (`GET /v1/last-reviewed`)

- **AC-7** — GIVEN an active org, location and event each reviewed the day
  before `thresholdDate` WHEN the endpoint is called THEN each is returned.
  One reviewed on `thresholdDate` is not, nor is an inactive row. A row with
  no review date is returned with `lastAnnualReview: null`.
- **AC-8** — GIVEN a due `nation` org WHEN the endpoint is called THEN it is
  returned with `ownerOrgId` and `ownerOrgName` null.
- **AC-9** — GIVEN `orgId=<region>&includeDescendants=false` WHEN the
  endpoint is called THEN it returns only the region's own row and the
  locations and events whose `org_id` is the region. With
  `includeDescendants=true` (the default) it also returns every org below the
  region, found with the traversal in
  [`org-tree-depth-agnostic-traversal.md`](org-tree-depth-agnostic-traversal.md),
  and their locations and events. A sibling region's rows are never returned.
- **AC-10** — GIVEN an `orgId` no org has WHEN the endpoint is called THEN it
  returns no rows and `total: 0`.
- **AC-11** — GIVEN an active AO under an inactive region WHEN the endpoint
  is called THEN neither the AO nor its locations and events are returned,
  with or without an `orgId`. A row whose owning orgs are all active is
  returned. The endpoint has no parameter that includes rows in inactive
  branches.
- **AC-12** — GIVEN no sort parameters WHEN the endpoint is called THEN rows
  with no review date come first, then the oldest review dates, with ties
  broken by name. `sortDir=desc` puts the newest first and rows with no date
  last.
- **AC-13** — GIVEN `sortBy` of `name`, `type`, `owner` or `lastReviewed` and
  `sortDir` of `asc` or `desc` WHEN the endpoint is called THEN rows are
  ordered by that key. The `type` key is `org.<org_type>` for an org
  (`org.ao`) and `location` or `event` otherwise. A null key sorts first
  ascending and last descending. Ties break by name, then `entityType`, then
  `id`.
- **AC-14** — GIVEN an unchanged result with tied sort keys WHEN it is read in
  consecutive pages with `limit` and `offset` THEN no row appears twice and
  none is skipped.
- **AC-15** — GIVEN `limit=101` WHEN the endpoint is called THEN it is
  refused with `BAD_REQUEST`. `limit` is 1–100 (default 100), `offset` is 0
  or more (default 0), and `orgId` is 1–2147483647. `total` is the number of matching rows, whatever the
  limit.
- **AC-16** — GIVEN any call WHEN the endpoint responds THEN the response has
  exactly `rows`, `total`, `thresholdDate` and `deactivationDate`, the dates
  equal the values in `annual-review.ts`, and each row has exactly
  `entityType` (`org` | `location` | `event`), `id`, `name`, `orgType` (orgs
  only, otherwise null), `ownerOrgId`, `ownerOrgName`, `lastAnnualReview`
  and `isPrivate`.
- **AC-17** — GIVEN a due private event WHEN the endpoint is called THEN it
  is returned with `isPrivate: true`. A due location is returned with
  `isPrivate: true` unless an active, non-private event in an active branch
  meets there, the rule `location.all` uses to hide a location in an active
  branch from signed-out callers, so a location returned with
  `isPrivate: false` is one signed-out callers can see. Orgs always return
  `isPrivate: false`.
- **AC-18** — GIVEN parameters sent as query-string text
  (`includeDescendants=false`, `limit=1`) WHEN the endpoint is called THEN
  they are read as the boolean and number they spell.

### The `/last-reviewed` page

The homepage page needs no sign-in and reads `GET /v1/last-reviewed` from the
browser. Its table shows each row's name, type (the org type, "Location" or
"Event"), owning org and last review date ("Never" when there is none), with
a "Private" badge for `isPrivate`. It shows 100 rows a page with the total, and a link to a page
past the end moves to the last page. Its org picker searches the signed-out
org list by name or description, so it offers only active orgs in active
branches. It lists the first 20 matches by name and says how many more there
are. No org picked means the whole nation. "Include sub-orgs" starts on,
applies only when an org is picked, and goes back on when the org is cleared.
The org, that toggle, the sort and the page are kept in the URL as `org`,
`subs`, `sort`, `dir` and `page`, each left out at its default. Comparison links also use `view=org`, `group` and `since=dec`. Unknown parameters are ignored. A link to an org id the API returns no
public org for says so, in place of "nothing due". A failed load is reported
to PostHog, and a request the API rejects (a 4xx other than 429) doesn't
suggest trying again; a rate-limited one does, and isn't reported.

- **AC-19** — The Annual Map Review banner shows the threshold year above the
  title and “Make sure every man can find his next workout.” below it.
  The introduction links to the annual review guide before the filters.
  “View records due” jumps to the list. A prominent deadline shows
  the deactivation date and “Unreviewed items will be deactivated. SectorQs
  make the final decision.” After that date in the viewer's time zone,
  say the deadline has passed without claiming that deactivation occurred.
  The page never deactivates records.
- **AC-20** — GIVEN a picked region WHEN "Include sub-orgs" is off THEN the
  page asks for `includeDescendants=false` and shows only the region's own
  rows; turning it on asks for its AOs' rows too.
- **AC-21** — GIVEN any view WHEN the page loads THEN it offers no
  inactive-branch filter or badge.
- **AC-22** — GIVEN a click on a column header WHEN the page refetches THEN it
  asks for that column's `sortBy` ascending, or descending when that column is
  already sorted ascending; reloading the page's URL restores the org, the
  sub-orgs toggle, the sort and the page.
- **AC-23** — GIVEN a row WHEN it is shown THEN its name links to the admin
  list page for its type, with `?id=<row id>&search=<name>`: an org to its
  org type's page (`orgTypeDisplay[type].routeSegment`), a location to
  `/locations` and an event to `/workouts`. A blank name leaves out `search`;
  an org of an unknown type links to the admin home page.
- **AC-23a** — GIVEN an admin list page (events, locations or an org type)
  opened with those params WHEN it loads THEN `search` fills its search box
  and server search (every list but The Nation, which searches in the
  browser and holds one row), and once the list's first data arrives the
  edit modal for `id` opens once, as a row click would, and `id` leaves the
  address bar so a reload, Back or a save's refresh doesn't reopen it. An
  `id` that isn't a positive integer is ignored. The modal loads the item
  with the editor's own permissions; the link grants no access.

### Progress and maintenance

- **AC-25** — Anyone can read `GET /v1/last-reviewed/progress` and
  `GET /v1/last-reviewed/activity`. Both use the due list's current geography,
  including its sub-org option, private records and active-branch rules,
  but include qualifying records too. Activity follows the record if it
  moves. Each summary reads membership and counts from one database
  snapshot. Omit unused filters; empty values are invalid. Sorting and paging never narrow a summary. Cache each panel by
  cycle and geography for five minutes per API instance, and show its
  snapshot time with a time zone. Each response identifies its threshold
  and deadline. Refresh the list on a cycle mismatch and hide figures
  that belong to a different cycle. If the list refresh fails, keep the
  previous rows with a warning only for the exact same query.
- **AC-26** — Progress shows total active, qualifying, due and percent
  qualifying overall and by region, AO, “Area & Above” (areas, territories,
  sectors and nation), location and workout. The nationwide breakdown shows
  every category. With an org selected, show only categories with active
  records, even when none are due. If none are active, say so.
  Creation credits count through the stored review date, not a separate
  creation-date test. Round progress down to tenths so only complete
  groups reach 100%. A zero denominator yields no percentage.
- **AC-27** — Count distinct (kind, id) pairs updated from launch up to
  but excluding the snapshot time. To qualify, the record must have been
  active immediately before an update that moved its review date from
  missing or below threshold to the threshold or later. Inserts do not count.
  Show the count and share with another edit in that same update. Also count
  blank-to-present email changes and changes to latitude, longitude,
  `address_street`, `start_time`, `location_id` or `day_of_week` in qualifying
  updates. The groups overlap. Explain the rules without describing edits
  as corrections or proof of manual review.
- **AC-28** — Each of seven consecutive 168-hour windows ending at the
  snapshot counts distinct records edited, with or without a review, even
  before launch. Include the start and exclude the end. Compare the latest
  count to the mean of the six earlier counts. Both panels ignore whitespace
  and blank-only differences and changes solely to `updated`,
  `last_annual_review`, `meta`, `ao_count` or `is_active`.
- **AC-29** — When any source lacks an enabled audit trigger or evidence
  of capture by the start of a period, mark that period unavailable rather
  than showing zero. A staging reload truncates orgs but retains history.
  The truncate trigger records a cutoff in `audit.review_activity_boundary`.
  Periods starting before that cutoff are unavailable because IDs can be
  reused. Do not average incomplete weeks. A failed activity
  request leaves progress and the due list usable. If a refresh fails,
  mark prior figures for the same scope and cycle as stale. Use keyboard-accessible
  controls and readable counts alongside the charts on mobile and desktop.

### By organization

- **AC-30** — Overview opens by default. By organization loads public
  organizations on demand. Nationwide, start with Sectors. For a selected
  organization, start one level below it and offer every lower level. With
  sub-orgs excluded, explain how to enable comparisons. Selecting a row or
  breadcrumb changes the dashboard scope. A shared comparison restores the
  scope, grouping and cutoff without changing annual sorting or paging.
- **AC-31** — Sectors, territories and areas count active region records
  along their actual parent paths. Include regions that skip the chosen
  level in the overall total and show their counts separately. Distinguish
  no eligible records from zero qualifying records. Region and AO rows
  show their own status and stored review date. At an AO, list active public
  workouts and locations for reference; only the AO record counts.
- **AC-32** — Compare stored dates inclusively against the annual threshold
  or, only for the cycle starting January 1, 2026, December 15, 2026.
  Neither choice changes the deadline, records due or annual summaries.
  Sort by percentage or name, search by name or parent and filter to
  incomplete groups before paging. These controls never narrow the total.
- **AC-33** — Show loading, empty and retry states. Withhold comparisons if
  a page fails, IDs repeat, totals change during pagination or an ancestor
  is missing. A failed refresh may retain the last complete standings for
  the same scope with a visible warning. If only the reference workout list
  fails, keep the AO's review date and status visible and mark the workouts
  unavailable rather than empty. Other dashboard views remain usable.

## 5. Roles & authorization (RBAC)

The summaries expose counts and dates, never history rows, contact details or
editor identities. The API needs execution of `public.review_activity`, not
read grants on audit tables. The shared owner of orgs, locations and events
owns the function and must be able to read their history. The API supplies only active org IDs in
the requested area.

`GET /v1/last-reviewed` uses `publicReadProcedure`. It returns names, ids,
review dates and flags only: no email, phone, `meta`, description, address or
user data. Unlike other public reads, it lists private events and locations
with no public event, flagged by `isPrivate`. It never lists rows in inactive
branches.

| Action                                                                                         | Allowed                                                       | Explicitly denied                                                  |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------ |
| List rows due for review                                                                       | Anyone, signed in or not                                      | No one                                                             |
| Read progress and activity summaries                                                           | Anyone, signed in or not                                      | No one                                                             |
| Open the `/last-reviewed` page and compare public organizations                                | Anyone, signed in or not                                      | No one                                                             |
| Read `lastAnnualReview` on entities `event.byId`, `org.byId`, `org.all`, `location.all` return | Anyone, signed in or not                                      | No one                                                             |
| Set `lastAnnualReview` on an org, location or event                                            | Whoever that entity's existing update permission check allows | An editor whose grants don't cover the owning org (`UNAUTHORIZED`) |
| Clear a stored `lastAnnualReview` on an org (`lastAnnualReview: null`)                         | Whoever that org's existing update permission check allows    | An editor whose grants don't cover the org (`UNAUTHORIZED`)        |
| Clear a stored `lastAnnualReview` on a location or event                                       | No one                                                        | Everyone (`BAD_REQUEST`)                                           |

## 6. Out of scope / non-goals

- One-off event instances have no review date of their own.
- Rows in inactive branches are never listed; there is no setting to show
  them. The page's org picker likewise offers only active orgs in active
  branches.

## 7. Critical-path test cases

- AC-1a: a newly created org, location and event store the UTC date.
- AC-5: a save with the box unchecked sends no review date.
- AC-11: rows under an inactive org never come back.
- AC-7: the threshold-day boundary for an org, a location and an event.
- AC-9: an org filter with and without descendants, with a sibling region
  left out.
- AC-4: an editor whose grants don't cover the owning org can't change a
  review date.
- AC-22: a shared `/last-reviewed` URL restores the same view.
- AC-24: reject future review dates on create and update without changing
  stored records, and accept local today across time zones.

## 8. Observability

- The endpoint calls the throttled `logIfOrgTreeExceedsMaxDepth` scan, and a
  descendant lookup past the depth limit logs
  `api.org_tree.depth_limit_reached`, as other org-tree reads do.
- Activity logs `api.last_reviewed.activity_capture_missing` when a source
  lacks an enabled audit trigger. Empty history alone does not trigger it.
