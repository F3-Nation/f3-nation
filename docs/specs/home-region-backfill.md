# Home-region backfill

## 1. Summary

A scheduled Slackbot job gives a home region to every F3 user who has none. The
API chooses the region from the user's attendance. When attendance names no
region, it uses a region of the user's Slack workspaces, which the bot sends.
Members are not notified.

## 2. Context & links

- Apps affected: API and Slackbot.
- API procedure `user.backfillHomeRegions`: [user router](../../packages/api/src/router/user.ts)
  and [the region choice](../../packages/api/src/lib/home-region-backfill.ts).
- Eligible home regions: [the shared rule](../../packages/api/src/lib/lock-home-region.ts),
  which profile saves also apply.
- Bot job: [`update_home_regions`](../../apps/slackbot/scripts/update_slack_users.py).
- Calls with no acting user: [ADR 0006](../adr/0006-first-party-app-acts-for-a-user.md).
- Changing a home region that is already set:
  [administrator corrections](admin-user-home-region.md).

## 3. User stories

- As a member who never chose a home region, I am counted in the region where I
  first signed up or posted.
- As a new member of a region's Slack workspace, I am counted in that region
  before my first workout.

## 4. Acceptance criteria

- **AC-1** — GIVEN a user with no home region WHEN they are backfilled THEN the
  region comes from their earliest event by start date, then start time, then
  event ID. Start times compare as clock times, so "530" is before "0600", and a
  missing or malformed one is last. It is the event's own org when that is a
  region, else the nearest region above it, up to the `ORG_TREE_MAX_DEPTH` parent
  edges every org walk follows.
- **AC-2** — Planned and actual attendance both count, and so do inactive events.
- **AC-3** — An event held above the region level names no region. The next
  earliest event that has one is used.
- **AC-4** — A region chosen from attendance is stored even when it, or an org
  above it, is inactive.
- **AC-5** — GIVEN no region from attendance WHEN the caller sends fallbacks
  (up to 20 per user, in order of preference) THEN the first that is an active
  region whose ancestors are all active is stored. If none is, that user keeps no
  home region and is reported; the other users in the request are unaffected.
- **AC-6** — A user who already has a home region is never changed, including
  one who saves a region while the request is running. An unknown user ID is
  ignored.
- **AC-7** — A request lists each user once and at most 500 users. A longer list
  returns `PAYLOAD_TOO_LARGE` and changes nothing.
- **AC-8** — All of a request's changes commit together or not at all.
  Overlapping requests for the same users never deadlock on those users.
- **AC-9** — Only a region where the caller has `entities.manage` is stored,
  through a role on it or on an org above it. A fallback outside those is passed
  over for the next. A user whose attendance names one keeps no home region, gets
  no fallback and is reported; the other users in the request are unaffected.
  The permission still holds when the region is stored: a region that moves
  first is judged by its new place in the tree, or not given if the request
  can't confirm that place, and a later move waits for the request to finish.
- **AC-10** — The bot sends every user with no home region. The fallbacks
  are the regions served by the workspaces of the user's Slack accounts, ordered
  by the account with the greatest `slack_updated` (NULL last, then lowest
  account ID), then by lowest region ID, and cut to the 20 the API accepts.
- **AC-11** — GIVEN a batch that fails WHEN the job runs THEN the other batches
  still run and the job raises an error at the end. The next run sends
  every user who still has no home region. A batch that timed out may already
  have been saved.

## 5. Roles & authorization (RBAC)

| Action                | Allowed                                                                     | Denied                                                  |
| --------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------- |
| Backfill home regions | A person or API key with the `entities.manage` permission on the nation org | Region-level roles, signed-out callers, delegated calls |

The bot calls with its own key and no acting user, so audit history records no
person.

## 6. Out of scope / non-goals

- Changing or checking a home region that is already set.
- Notifying members.
- Inferring a region from recent activity; that is the
  [home-region nudge](slack-home-region-nudges.md).

## 7. Critical-path test cases

- [API tests](../../packages/api/src/router/user-home-region-backfill.test.ts)
  cover AC-1 to AC-9 and authorization against PostgreSQL.
- [Bot tests](../../apps/slackbot/tests/scripts/test_home_region_backfill_postgres.py)
  cover AC-10 and AC-11 with the API faked.

## 8. Observability

- `slack.home_region.refresh_summary` counts users submitted, assignments
  confirmed by the API, users the API reports had no usable fallback, and users
  whose attendance region was outside the bot key's permissions or whose place
  in the org tree could not be confirmed during a move.
- `slack.home_region.refresh_failed` records each failed batch by error type, API
  status and the batch's first and last user ID, never response text, because
  that can hold request data.
