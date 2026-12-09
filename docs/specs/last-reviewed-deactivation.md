# Annual review dates and rows due for review

> Human designer: Tackle (@taterhead247)

## 1. Summary

Every org, location and event carries the date it was last reviewed. Region
leaders record that date in admin, and anyone, signed in or not, can list
the active rows that haven't been reviewed since the current cycle's
threshold date, so regions can see which of their orgs, locations and events
are due for review before the deactivation date.

## 2. Context & links

- App(s) affected: api, admin, db, shared
- Key code:
  - `packages/shared/src/app/annual-review.ts` (the cycle's dates)
  - `packages/api/src/router/last-reviewed.ts` (`GET /v1/last-reviewed`)
  - `packages/validators/src/index.ts` (`lastAnnualReview` on location and
    event inputs)
  - `apps/admin/src/app/_components/modal/admin-locations-modal.tsx` and
    `admin-workouts-modal.tsx` (the Last Annual Review field)
  - `packages/api/src/router/org.ts` (`SENSITIVE_ORG_FIELD_MASK`)

### Review cycle

`packages/shared/src/app/annual-review.ts` exports two `YYYY-MM-DD` dates:
`thresholdDate` and `deactivationDate`. Each review cycle, a PR moves both.
There is no other setting.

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

## 4. Acceptance criteria (testable, non-contradictory)

### Stored dates

- **AC-1** — GIVEN the database WHEN its schema is read THEN `orgs`,
  `locations` and `events` each have a nullable `last_annual_review` date
  column with no default, in both the Drizzle schema and the Python models.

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
- **AC-5** — GIVEN the admin edit window for a location or a workout WHEN it
  opens THEN its Last Annual Review field shows the stored date. Emptying a
  stored date and saving shows that message and saves nothing. A save that
  leaves the field untouched doesn't send it.

### Public review dates

- **AC-6** — GIVEN a signed-out caller WHEN `event.byId`, `org.byId` or
  `org.all` returns an entity THEN it includes the stored `lastAnnualReview`,
  while `org.byId` and `org.all` still return null for email, phone and meta.
  These endpoints return no more entities than before: private, inactive and
  inactive-branch rows stay hidden from them.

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
  is called THEN the AO and its events are returned with
  `inInactiveBranch: true`, and are left out when `hideInactiveBranches=true`
  (default `false`). A row whose owning orgs are all active returns `false`.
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
  only, otherwise null), `ownerOrgId`, `ownerOrgName`, `lastAnnualReview`,
  `inInactiveBranch` and `isPrivate`.
- **AC-17** — GIVEN a due private event WHEN the endpoint is called THEN it
  is returned with `isPrivate: true`. A due location is returned with
  `isPrivate: true` unless an active, non-private event in an active branch
  meets there: the event half of the rule `location.all` uses to hide a
  location from signed-out callers. `location.all` also hides a location
  whose owning org is in an inactive branch, which this endpoint reports
  separately as `inInactiveBranch`, so `isPrivate: false` alone doesn't mean
  signed-out callers can see the location. Orgs always return
  `isPrivate: false`.
- **AC-18** — GIVEN parameters sent as query-string text
  (`includeDescendants=false`, `limit=1`) WHEN the endpoint is called THEN
  they are read as the boolean and number they spell.

## 5. Roles & authorization (RBAC)

`GET /v1/last-reviewed` uses `publicReadProcedure`. It returns names, ids,
review dates and flags only: no email, phone, `meta`, description, address or
user data. Unlike other public reads, it lists private events, locations
with no public event, and rows in inactive branches, flagged by `isPrivate`
and `inInactiveBranch`.

| Action                                                                         | Allowed                                                       | Explicitly denied                                                  |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------- | ------------------------------------------------------------------ |
| List rows due for review                                                       | Anyone, signed in or not                                      | No one                                                             |
| Read `lastAnnualReview` on entities `event.byId`, `org.byId`, `org.all` return | Anyone, signed in or not                                      | No one                                                             |
| Set `lastAnnualReview` on an org, location or event                            | Whoever that entity's existing update permission check allows | An editor whose grants don't cover the owning org (`UNAUTHORIZED`) |
| Clear a stored `lastAnnualReview` on a location or event                       | No one                                                        | Everyone (`BAD_REQUEST`)                                           |

## 6. Out of scope / non-goals

- One-off event instances have no review date of their own.

## 7. Critical-path test cases

- AC-7: the threshold-day boundary for an org, a location and an event.
- AC-9: an org filter with and without descendants, with a sibling region
  left out.
- AC-4: an editor whose grants don't cover the owning org can't change a
  review date.

## 8. Observability

- The endpoint calls the throttled `logIfOrgTreeExceedsMaxDepth` scan, and a
  descendant lookup past the depth limit logs
  `api.org_tree.depth_limit_reached`, as other org-tree reads do. It emits no
  events of its own.
