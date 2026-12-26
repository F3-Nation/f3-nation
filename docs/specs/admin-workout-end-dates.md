# Recurring workout end dates

> Human designer: Chubbs (@michaeldpotter)

## 1. Summary

A recurring workout stops appearing on the national map after its end date.
Native date pickers can supply a date on dismissal, so Admin and Slackbot
require confirmation before saving a new or changed end date.

## 2. Context & links

- Admin: [Events form](../../apps/admin/src/app/_components/modal/admin-workouts-modal.tsx)
- Slackbot: [Add and Edit Series](../../apps/slackbot/features/calendar/series.py)
- API: [event router](../../packages/api/src/router/event.ts)

## 3. User stories

- As an editor, I can change workout details without accidentally ending the series.
- As an editor, I can verify the last day before committing a schedule change.

## 4. Acceptance criteria

- **AC-1** — New and open-ended workouts show an unchecked **Set an end date**
  checkbox and no end date input. Checking it reveals a blank native date input.
- **AC-2** — With the checkbox checked, saving requires a valid calendar date
  on or after the start date.
- **AC-3** — In Admin, saving a new or changed end date shows the exact date and its
  effect on map visibility. Only **Confirm end date** saves the form.
  **Keep editing** preserves the draft without saving.
- **AC-4** — A stored end date appears checked and populated. Unrelated edits
  preserve it without confirmation.
- **AC-5** — Unchecking hides the input. Saving clears the date without
  confirmation. Cancelling the form leaves the stored date unchanged.
- **AC-6** — In Slack, Add and Edit Series show a confirmation checkbox for
  a new or changed end date and explain when the workout leaves the map. Changing
  the date requires fresh confirmation. An unchecked duration option ignores
  any stale picker value.
- **AC-7** — Admin edits and Slack end date changes include the date the
  editor saw. The event API compares `expectedEndDate` with the locked row
  before writing. A mismatch returns `CONFLICT` without changing the series.
  A null expectation requires an ongoing series. Callers that omit the field
  keep their existing behavior. Slack omits unchanged end dates on edit.

## 5. Roles & authorization (RBAC)

The event editor procedure requires editor or admin access to the workout's
AO, including both AOs for a move. Anonymous users and users without that
access cannot save. Confirmation grants no additional permissions.
Slackbot checks the current workspace identity against the region’s admins
when saving Add or Edit Series, not just when opening settings. The existing
all-users-as-admins setting applies to both checks.
At submission, Slackbot also verifies that the selected AO and, for edits,
the original AO are active in the workspace’s region. Slackbot sets
`requireRegionMatch` so the API repeats this check with both AO rows locked.
Forms without the duration control must be reopened before saving.

## 6. Out of scope

Single occurrences, start date controls and automatic corrections to stored dates.

## 7. Critical-path test cases

On iPhone Safari, Android and desktop, dismiss the picker without selecting
a day. Save must either require a date or ask for confirmation if the browser
supplied one. Cancel and verify nothing was saved. Reopen after setting,
changing and clearing a date to verify each saved value.

In Slack, create an open-ended series. Edit it to set a date, then change
the date after confirming. Verify the new date needs its own confirmation.
Save, reopen, clear the date and verify the series is open-ended in Admin.

Open a series in two sessions. Save a new end date in one, then try to clear
the old date in the other. Verify the first save remains intact. Remove a
test admin’s role while a Slack form is open and verify submission cannot
write the series.

## 8. Observability

The confirmation is local to the form. Cancelling it sends no event mutation.
