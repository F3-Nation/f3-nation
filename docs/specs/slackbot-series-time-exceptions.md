# Slackbot series time exceptions

> Human designer: Human-approved request

## 1. Summary

When Slackbot edits an event instance generated from a series, it preserves an
explicit per-instance time override as `different-time`, and removes that
exception when the time is returned to the series schedule. Closed instances
remain closed until reopened.

## 2. Context & links

- App(s) affected: slackbot, api
- Key code: `apps/slackbot/application/event_instance/`, calendar features; for
  Calendar Home, `_save_home_state` in `apps/slackbot/features/calendar/home.py`
  and `setClosure` in `packages/api/src/router/event-instance.ts`

## 3. User stories

- As an authorized Slackbot calendar editor, I want edited series instances to
  retain their time exception so that the calendar reflects intentional overrides.
- As an authorized Slackbot calendar editor, I want reopening to restore the
  correct series relationship so that closed events are represented accurately.

## 4. Acceptance criteria (testable, non-contradictory)

- **AC-1** — GIVEN an existing series instance and an explicit submitted start
  time different from the fetched series start time WHEN it is edited THEN the
  full event-instance payload contains `seriesException: "different-time"`.
- **AC-2** — GIVEN a `different-time` series instance WHEN it is edited with an
  explicit start time matching the series time THEN the payload contains
  `seriesException: null`.
- **AC-3** — GIVEN a non-series instance or an update without an explicit start
  time WHEN it is edited THEN its current exception is preserved.
- **AC-4** — GIVEN a closed instance WHEN it is edited to another time THEN the
  payload still contains `seriesException: "closed"`.
- **AC-5** — GIVEN a closed series instance WHEN the calendar editor reopens it THEN its
  exception is `different-time` when its time differs from the parent, and
  `null` when it matches.
- **AC-6** — GIVEN the parent series cannot be fetched or has no start time
  WHEN the calendar editor edits or reopens it THEN the current exception is preserved.
- **AC-7** — GIVEN any full event-instance crupdate used by calendar editing,
  preblast-safe updates, or posted-preblast persistence THEN the payload sends
  `seriesException`, including a `null` value.
- **AC-8** — Calendar Home reopens a workout by clearing its exception without
  changing its start time or consulting the series. Closing from Home stores
  the optional reason and preserves unrelated metadata. A refused write
  shows an error without refreshing Home or the preblast. If the reply is lost,
  Home reads the workout once without repeating the write. It resumes the usual
  refresh only if the host, region and requested state still match. Otherwise
  it tells the member to reload Home to check the outcome.
- **AC-9** — Calendar Home changes only the exception and, on close, the reason.
  A change to the date or unrelated metadata between lookup and save survives
  both actions. The API rejects inactive workouts and changes of host or region.

## 5. Roles & authorization (RBAC)

Calendar Home requires a workspace region. Unless `ALL_USERS_ARE_ADMINS` is
true, Home rechecks the member's region admin or Site Q access at save time.
The override does not bypass the workout's region check or the API's check
for editor access on the stored host using the bot key.

| Action                                                   | Allowed                                                               | Explicitly denied                                        |
| -------------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------- |
| Close or reopen from Home                                | Region admins and Site Qs, or all members with `ALL_USERS_ARE_ADMINS` | Other regions always; other members without the override |
| Edit, reopen in the editor, or persist an event instance | Existing authorized Slackbot users                                    | Users denied by existing Slackbot authorization          |

## 6. Out of scope / non-goals

- Changing who can manage a workout in Slackbot.
- Changing the parent series itself.

## 7. Critical-path test cases

- Edit a series instance to a different time, then revert it.
- Reopen a closed series instance at matching and differing times.
- Save preblast fields and posted-preblast metadata without losing the exception.

## 8. Observability

- Calendar Home logs `slack.calendar.state_change_failed` for failed lookups
  and refused writes, `slack.calendar.state_change_unconfirmed` for an uncertain
  write, and `slack.calendar.state_check_failed` if the follow-up lookup fails.
  These events include the workout ID and API status when available (zero for
  network failures), never the response body or closure reason.
- If the workout is missing, inactive, has the wrong ID or belongs to another
  region at save time, Home warns with `slack.calendar.state_change_refused`,
  the requested workout and region IDs, whether the lookup found a workout
  and its active flag when present.
