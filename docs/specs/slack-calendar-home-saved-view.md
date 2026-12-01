# Slack Calendar Home: saved view

> Human designer: Moneyball (@evanpetzoldt)

## 1. Summary

A member can save Calendar Home's current filters as their default view, and
Calendar Home then opens with those filters each time. The view is kept per
member per Slack workspace, so a PAX in several workspaces keeps a different
default in each. Reset to default clears it, and the calendar opens unfiltered
again.

## 2. Context & links

- App affected: `apps/slackbot`
- Key code:
  - `apps/slackbot/features/calendar/home.py` (`build_home_form`, the Save view
    and Reset to default buttons)
  - `apps/slackbot/utilities/database/special_queries.py`
    (`get_calendar_home_view`, `save_calendar_home_view`,
    `clear_calendar_home_view`)
- Storage: the `calendar_home_view` key of `slack_users.meta`. A `slack_users`
  row is one member in one workspace (`slack_team_id`).
- Filters, regions and scope rules:
  [`slack-calendar-home-other-regions.md`](slack-calendar-home-other-regions.md)

## 3. User stories

- As a PAX who always looks at the same AOs, event types or "open Q only", I
  want Calendar Home to open with those filters so that I don't set them every
  time.
- As a PAX, I want to go back to the region's default view when my saved view
  no longer suits me.

## 4. Acceptance criteria (testable, non-contradictory)

- **AC-1** — GIVEN Calendar Home is open with at least one of the nearby
  regions, other regions, AO / location, event type or "Other options" filters
  set, and those filters differ from the member's saved view (or they have
  none) WHEN it renders THEN its top row shows a "Save view" button. The
  comparison, and whether Reset to default shows, use the saved view as this
  calendar last read or wrote it; a save or reset made in another open
  calendar shows once Calendar Home is opened again.
- **AC-2** — GIVEN the member presses Save view WHEN the save succeeds THEN
  the nearby regions, other regions, AO / location, event type and "Other
  options" selections are stored for this member in this workspace, replacing
  any earlier saved view; the start date is not stored. The calendar redraws
  with "Saved as your default view." and shows Reset to default instead of
  Save view. With none of those filters set, nothing is stored and the
  calendar redraws with "Set a filter to save a view."
- **AC-3** — GIVEN the member has a saved view WHEN Calendar Home is newly
  opened (slash command, shortcut, or an Open calendar button) THEN it starts
  with the saved filters applied and the filter inputs hidden, the summary and
  the Filters button count them, and the top row shows "Reset to default".
- **AC-4** — GIVEN a saved view names a region that is no longer active, an
  AO, location or event type no longer offered, or an unknown option WHEN
  Calendar Home opens THEN that selection is left out and the rest apply. The
  saved view itself is not changed, and Save view is not offered until the
  member changes a filter. A saved nearby region that is still active but no
  longer listed as nearby shows under other regions when the filter inputs
  open.
- **AC-5** — GIVEN Calendar Home is open WHEN it redraws (a filter change,
  paging, the Filters button, an event action, or a modal opened from it
  closing) THEN the saved view is not applied again: the filters on screen
  stay as they are.
- **AC-6** — GIVEN the member has a saved view WHEN they press Reset to
  default THEN the saved view is removed, the calendar redraws on its first
  page with no filters, the filter inputs hidden and "Your default view is
  cleared.", and neither button shows.
- **AC-7** — GIVEN Save view or Reset to default is pressed WHEN the write
  fails THEN the calendar redraws with "Couldn't save your view. Try again." or
  "Couldn't reset your view. Try again.", the filters on screen and the page
  are unchanged, and the button that failed is offered again.
- **AC-8** — GIVEN the saved view can't be read WHEN Calendar Home opens THEN
  it opens with no filters.
- **AC-9** — GIVEN a member saves or resets their view WHEN the write runs
  THEN only the `calendar_home_view` key of that member's `slack_users.meta`
  in this workspace changes; other keys and the member's rows in other
  workspaces are untouched.

## 5. Roles & authorization (RBAC)

| Action                      | Allowed                                                                                               | Explicitly denied                   |
| --------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Save or reset a saved view  | Any member who can open Calendar Home, linked or not, for their own view in the workspace they act in | Everyone, for another member's view |
| Have the saved view applied | The member who saved it, in the workspace they saved it in                                            | —                                   |

A saved view changes only which events the calendar lists; what a member may
see and do on each event follows
[`slack-calendar-home-other-regions.md`](slack-calendar-home-other-regions.md).

## 6. Out of scope / non-goals

- Saving the start date, or whether the filter inputs are shown.
- Resetting the saved view from the user settings form.
- Rewriting a stored saved view to remove selections that no longer apply
  (AC-4 leaves them out on load without changing the stored view).

## 7. Critical-path test cases

1. Against Postgres, saving keeps the row's other `meta` keys, works on a null
   `meta`, replaces an earlier view and leaves the member's row in another
   workspace alone; reset removes only the view (AC-2/AC-6/AC-9).
2. A newly opened calendar applies the saved view, leaving out the start date,
   unknown options and selections no longer in scope; a redraw does not
   re-apply it (AC-3/AC-4/AC-5).
3. Save view stores the filters without the date and swaps to Reset to
   default; Reset clears the view and the filters, hides the inputs and
   returns to the first page; a failed write says so and keeps the filters
   and the page (AC-1/AC-2/AC-6/AC-7).

## 8. Observability

- A failed read or write of a saved view logs an error naming the
  `slack_users` row id only.
- Never log member names, Slack IDs or the saved filters.
