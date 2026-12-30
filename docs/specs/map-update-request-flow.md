# Map edit mode & update requests

> Human designer: Declan Nishiyama (@dnishiyama)

## 1. Summary

Signed-in users can propose changes to the F3 map — creating, editing, moving,
and deleting AOs, locations, and workouts (events) — through an in-map edit
mode. Each proposal is an **update request**. If the submitter is an editor or
admin of _every_ region the change touches, the change applies immediately;
otherwise the request is recorded as **pending** and the affected region's
editors/admins are emailed and can approve (optionally editing the values
first) or reject it from the admin app. This lets any PAX keep the map
accurate while regions retain control over their own data.

## 2. Context & links

- App(s) affected: **map** (submission UI), **api** (`packages/api` request
  router + `apps/api` route middleware), **admin** (review UI). Supporting:
  `packages/db` (`update_requests` table), `packages/validators`
  (request schemas), `packages/mail` (notifications).
- Key code: `packages/api/src/router/request.ts`,
  `packages/api/src/lib/check-update-permissions.ts`,
  `packages/api/src/lib/update-request-handlers.ts`,
  `packages/api/src/lib/cascade-service.ts`,
  `packages/validators/src/request-schemas.ts`,
  `apps/map/src/utils/open-request-modal.ts`,
  `apps/map/src/app/_components/modal/update/`,
  `apps/admin/src/app/requests/requests-table.tsx`,
  `apps/admin/src/app/_components/modal/admin-requests-modal.tsx`.

## 3. User stories

- As a **signed-in PAX**, I want to suggest a fix to an AO, workout, or
  location so that the map reflects reality, without needing any special role.
- As a **region editor/admin**, I want my own map edits to apply immediately
  so that routine upkeep isn't bottlenecked on review.
- As a **region editor/admin**, I want to review, correct, and approve or
  reject pending requests for my region so that I control what changes land.
- As a **nation admin**, I want visibility into requests across all regions so
  that nothing falls through the cracks.

## 4. Acceptance criteria (testable, non-contradictory)

### Entry & authentication

- **AC-1** — GIVEN an anonymous visitor on the map WHEN they click the
  edit-mode toggle THEN the sign-in modal opens ("You must log in to edit the
  map") and the map remains in view mode.
- **AC-2** — GIVEN a signed-in user WHEN they click the edit-mode toggle THEN
  the map enters edit mode; clicking the toggle again returns to view mode.
- **AC-3** — GIVEN edit mode WHEN the user clicks an empty spot on the map
  THEN an update marker is placed offering the three placement request types —
  "New location, AO, & event", "Move existing AO here", "Move existing event
  here" — and a control to clear the marker.
- **AC-4** — GIVEN edit mode with a location selected WHEN the user opens the
  AO or event menus THEN the location-scoped request types are reachable: AO
  menu → edit AO details, move AO to different location, move AO to different
  region, delete AO; event menu → edit workout details, move to different AO,
  move to a new AO, delete workout; plus "Add Workout to AO" (create event).
  Each opens its request modal prefilled with current values. (These nine plus
  the three placement types in AC-3 are the full request surface; there is no
  standalone location create/edit/delete — locations are always handled through
  an AO or event request.)

### Forms & validation

- **AC-5** — GIVEN any request modal WHEN a required field is invalid per its
  schema (event name < 3 chars, start/end time not 24-hour `HHmm`, no event
  type selected, AO name < 2 chars, AO website not a URL, location
  address < 5 chars, missing lat/lng) THEN a field-level error is shown and
  submission is blocked with no API call. (The logo is not editable from the
  map — it is shown read-only and changed only in Admin — so there is no
  user-entered logo URL to validate here.)
  An `edit_event` request doesn't apply the AO and location rules, including
  the one for missing lat/lng: its form doesn't show those values, and it
  records them only so a reviewer can see where the workout is.
- **AC-6** — GIVEN a signed-in user with a session email WHEN a request modal
  opens THEN the "Your Email" field is prefilled with that email and disabled.

### Submission outcomes

- **AC-8** — GIVEN a signed-in user who is **not** an editor/admin of every
  affected region WHEN they open a request modal THEN it states the change
  will be submitted for review; and WHEN they submit valid values THEN the
  toast "Request submitted. An admin will review your submission soon."
  appears, the modal closes, a `pending` update request is recorded, and **no
  live map data changes**.
- **AC-9** — GIVEN a signed-in user who **is** an editor/admin of every
  affected region WHEN they open a request modal THEN it states the change
  will be reflected immediately; and WHEN they submit valid values THEN the
  toast "Update request automatically applied" appears, the modal closes, the
  change is live (an `approved` request is recorded), and the map reflects it.
- **AC-10** — GIVEN a pending request is created WHEN submission succeeds THEN
  the affected region's editors/admins are emailed a link to the admin
  requests page. If the region has none, the request escalates up the org
  hierarchy one ancestor at a time, and the first ancestor — regardless of
  its org type — with an editor/admin is emailed. If no ancestor up to the
  root of the hierarchy has an editor/admin, no email is sent. A
  notification failure does not fail the submission.

### Admin review

- **AC-11** — GIVEN an editor of region R signed into the admin app WHEN they
  open the Requests page THEN they see pending requests for their editable
  region(s) by default (status filter `pending`), with request
  type, region, AO, workout, location, submitter, and created date; changed
  fields show new value with the previous value struck through.
- **AC-12** — GIVEN an editor viewing a pending request for their region WHEN
  they adjust any field and click Approve THEN the **edited** values are
  applied to the live tables, the toast "Approved update" appears, the modal
  closes, and the row leaves the default pending view.
- **AC-13** — GIVEN an editor viewing a pending request for their region WHEN
  they click Reject THEN the request status becomes `rejected`, **no live data
  changes**, a confirmation toast appears in success/neutral styling (not the
  error style), and the row leaves the default pending view.
- **AC-14** — GIVEN a signed-in user whose only role is `user` WHEN they
  navigate to the admin app THEN they are redirected to the no-access page and
  cannot reach the Requests page.
- **AC-15** — GIVEN an editor of region R WHEN they attempt to reject a
  request belonging to region S (outside their editable orgs) THEN the API
  responds UNAUTHORIZED and the request remains `pending`.
- **AC-16** — GIVEN an approved `delete_ao` or `delete_event` request THEN the
  AO/event (and, for `delete_ao`, its events) are deactivated
  (`is_active = false`), never hard-deleted, and no longer render on the map.
  Their dates from today on are deactivated too, and for `delete_ao` so is
  every date at the AO from today on, including one of another AO's series
  that was moved there. Past dates are unchanged.
- **AC-17** — GIVEN an editor clicks Approve on a request that touches an org
  they cannot edit WHEN the approval is processed THEN nothing is applied and
  the approve fails with UNAUTHORIZED — the UI surfaces the error, telling the
  approver to ask an admin of the affected org(s) to review the request. The
  request stays `pending` untouched (no re-record, no duplicate notification
  to that region's admins).
- **AC-18** — GIVEN an API key holding an editor or admin role WHEN it
  submits or rejects a request, or approves one whose orgs its roles cover,
  THEN the API responds UNAUTHORIZED with "API keys cannot submit or review
  change requests; sign in with a user account", and nothing is recorded or
  changed: every request and review names a person, and a key carries no
  email. A key with neither role counts as no credential and gets the
  anonymous UNAUTHORIZED.
- **AC-19** — GIVEN an applied `edit_event`, `move_event_to_different_ao`,
  `move_event_to_new_ao`, `move_event_to_new_location`,
  `move_ao_to_new_location`, `move_ao_to_different_location` or
  `move_ao_to_different_region` request on an active series (a region move
  points the series at its location's copy in the new region) THEN its dates from today on follow the change: a changed day
  of week, recurrence or start date regenerates those dates without retaining
  per-date overrides. When all three are unchanged, the API updates existing
  dates in place. It rewrites only the fields the request
  changed, so a date that drifted in another field keeps that value, as in
  `event.crupdate`. A date marked with a series exception keeps its own
  location, time, name or description where it differs from the series'
  previous value, and always
  follows a changed AO, privacy, highlight or meta, by the same rule as
  `event.crupdate`. A closed date keeps its event types and tags. An
  `edit_event` that gives a one-off a day of week gives it dates from today or
  its start date, whichever is later. Past dates are unchanged.
- **AC-20** — GIVEN an applied `create_event` or
  `create_ao_and_location_and_event` request THEN the new series gets its
  dates, with its event types, from today or its start date, whichever is
  later.

### Location marker drafts

- **AC-21** — GIVEN edit mode WHEN a user drags a location marker THEN the
  map warns that the position is unsaved and explains how to submit it. The
  warning stays visible until dismissed or the edit is applied. Dismissing
  it keeps the draft. Dragging the same marker again reuses the warning or
  reopens it if dismissed.
- **AC-22** — GIVEN a marker draft WHEN the user submits "Edit AO details"
  and the request is pending or rejected THEN the draft and any visible
  warning remain.
- **AC-23** — GIVEN the marker has not moved since the form opened WHEN the
  edit is approved THEN the map clears that location's draft and warning.
  Both the pin and a reopened form show the saved coordinates, including any
  corrections made in the form, even while cached data is stale.
- **AC-24** — GIVEN a user drags the marker again while the request is in
  flight WHEN the earlier edit is approved THEN the newer position and its
  warning remain. Other locations' drafts and warnings are unaffected.
- **AC-25** — GIVEN a submitted move is pending WHEN an admin approves it
  with or without corrections THEN the submitter's open map clears the
  matching draft and warning and uses the current location. Only the
  submitter can check that edit's status through the map. Another person's
  move alone does not count as approval.
- **AC-26** — GIVEN a saved position WHEN the next map refresh skips it
  and shows a later edit THEN the map and editor use the newer position
  once confirmed by the location record. A stale dataset or failed lookup
  must not undo the save.

## 5. Roles & authorization (RBAC)

Tiers from `packages/api/src/shared.ts`; per-org scoping via
`checkHasRoleOnOrg` (role on the org itself or any ancestor org — AO → Region
→ Area → Territory (optional) → Sector → Nation; `admin` satisfies `editor`).

| Action                                                                                    | Allowed                                                                                                                                                                                                                                                                 | Explicitly denied                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Enter map edit mode                                                                       | Any authenticated user                                                                                                                                                                                                                                                  | Anonymous (sign-in modal)                                                                                                                                                                               |
| Submit any request type (`protectedProcedure`)                                            | Any authenticated user                                                                                                                                                                                                                                                  | Anonymous (UNAUTHORIZED); API-key sessions — UNAUTHORIZED (a request must name a person)                                                                                                                |
| Auto-apply on submit                                                                      | Submitter with `editor`/`admin` on **all** affected orgs (event org, locations' orgs, original + new region)                                                                                                                                                            | Any submitter lacking editor on ≥1 affected org → request is recorded `pending` instead                                                                                                                 |
| Load admin portal / Requests page                                                         | Any user with an `editor` or `admin` role                                                                                                                                                                                                                               | Role `user` only → no-access redirect; anonymous → sign-in                                                                                                                                              |
| List requests / view request detail (`editorProcedure`)                                   | Editor/admin, limited to requests whose `regionId`, `aoId`, `meta.originalRegionId` or `meta.originalAoId` is in the caller's editable orgs; Nation-level editor/admin sees all; out-of-scope `byId` returns `null`; API-key sessions are scoped by the key's own roles | Non-editor authenticated users; anonymous                                                                                                                                                               |
| Check the status of your own location edit (`myLocationEditStatus`, `protectedProcedure`) | The signed-in submitter of the matching `edit_ao_and_location` request and location                                                                                                                                                                                     | Other users, including admins, get `null`. Anonymous callers and API keys receive `UNAUTHORIZED`.                                                                                                       |
| Approve (`validateSubmissionByAdmin`, `editorProcedure`)                                  | Editor/admin of **all** orgs the change touches, including the region where the location edit was filed if the reviewer changes the target region                                                                                                                       | Editor lacking scope on ≥1 affected org — UNAUTHORIZED; nothing applied, request stays `pending`, approver told to ask an admin (AC-17); API-key sessions — UNAUTHORIZED (a request must name a person) |
| Reject (`rejectSubmission`, `editorProcedure`)                                            | Editor/admin of the request's region (or ancestor)                                                                                                                                                                                                                      | Editor of an unrelated region (UNAUTHORIZED); request stays `pending`; API-key sessions — UNAUTHORIZED (a request must name a person)                                                                   |

An ordinary submission cannot reuse a location edit's request ID. A conflicting
write returns `CONFLICT` (409) without applying the change. When approving a
pending location edit, the reviewer keeps the original submitter on the record
only if both the AO and location still match. Otherwise the reviewer is recorded
as the submitter.

## 6. Data & migrations

- Schema changes (Drizzle): the `request_type` enum is replaced — old values
  (`create_location`, `create_event`, `edit`, `delete_event`) superseded by the
  specific per-action types plus a retained legacy `edit`; `update_requests.event_name`
  becomes nullable. Migration `packages/db/drizzle/0017_even_thing.sql` drops
  and recreates the Postgres enum and casts the column.
- ⚠️ Human review required: the enum drop/recreate migration and the cast of
  existing `request_type` values must be verified against production data
  before merge (irreversible if old values are lost). Legacy `edit` requests
  are prompted for resubmission in the UI rather than rendered.

## 7. Out of scope / non-goals

- Anonymous (signed-out) submissions — sign-in is required by design.
- Reverting an approved request (no revert endpoint exists).
- Editing region/sector/area org records themselves (only AOs, locations,
  events).
- Rate limiting beyond the existing per-IP limiter; per-user submission caps.
- The admin app's other management surfaces (users, roles, event types).
- Schema-level enforcement of reviewer attribution (`reviewed_by` is stamped
  from the session on both approve and reject, but the column stays nullable
  for pre-existing rows).

## 8. Critical-path test cases

1. Anonymous user cannot enter edit mode (AC-1).
2. Non-editor submit → pending request, no live data change (AC-8).
3. Editor submit → applied immediately, map updated (AC-9).
4. Admin approve applies (possibly edited) values to live tables (AC-12).
5. Admin reject → no live data change (AC-13).
6. Cross-region reject is denied, request stays pending (AC-15).
7. Invalid form values never reach the API (AC-5).
8. Escalation notifies the nearest ancestor with an editor/admin regardless
   of its org type (e.g. a territory ahead of a sector), and reaching the
   root of the hierarchy with nobody eligible sends no email (AC-10).
9. An API key cannot submit or reject a request, even with an editor role
   (AC-18).
10. An applied event edit or move updates the series' future dates, keeps a
    date marked different-time on its own time, and leaves past dates alone
    (AC-19).
11. An applied create request gives the new series its dates (AC-20), and an
    applied delete deactivates only today's and later dates (AC-16).

## 9. Observability

- Today: submission/approval paths log via `@acme/logger`; no dedicated
  metrics.
- To add (with the OTEL baseline work): counter events
  `request.submitted` (tagged pending/auto-applied), `request.approved`,
  `request.rejected`, `request.notification_failed` — enough to alert on
  review backlog and notification failures.
