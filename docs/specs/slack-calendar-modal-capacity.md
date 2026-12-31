# Slack calendar modal layout, capacity and failure handling

> Human designer: Michael Potter (@michaeldpotter)

## 1. Summary

The interactive Slack calendar (Calendar Home) shows upcoming events, starting
with the workspace's region, one page at a time. Filter inputs stay hidden behind a Filters button so
the schedule starts near the top; Slack does not allow its collapsible container
block in modals. Each event is one section: a title line, a detail line and
an overflow menu of its actions, Take Q and HC first. A page renders events by
date, latest start first within a day, until the next complete event group would exceed Slack's 100-block
modal limit, less one block kept free for the paging row, and "Show more"
continues from there. Rendering counts fixed
controls, any filter inputs on screen, date headers and every
event, including closed events. A rejected modal update must be observable and
must not leave the user indefinitely on a loading view.

## 2. Context & links

- App affected: `apps/slackbot`
- Issue: [#879](https://github.com/F3-Nation/f3-nation/issues/879)
- Key code:
  - `apps/slackbot/features/calendar/home.py`
  - `apps/slackbot/utilities/slack/orm.py`
  - `apps/slackbot/utilities/database/special_queries.py` (`home_schedule_query`)
  - `apps/slackbot/utilities/builders.py`
  - `apps/slackbot/main.py`

## 3. User stories

- As a Slack workspace member, I want the calendar to display every
  upcoming event that fits so that a dense schedule does not prevent the
  calendar from loading.
- As a Slack workspace member, I want the schedule near the top of the modal
  and each event's main actions first in its menu, so I can HC or take a Q
  quickly.
- As a Slack workspace member, I want to page past the first screen of events
  so that a busy schedule is not cut off.
- As a Slack workspace member, I want a clear failure response if Slack rejects
  the calendar so that I am not left on an indefinite loading view.
- As an operator, I want modal-update failures recorded without sensitive Slack
  data so that calendar failures can be diagnosed.

## 4. Acceptance criteria (testable, non-contradictory)

- **AC-1** — GIVEN calendar controls and future events WHEN the event list is
  rendered THEN the resulting modal contains no more than 100 blocks, counting
  each filter input on screen.
- **AC-2** — GIVEN an event on a date that is not yet rendered WHEN its date
  header and event blocks would exceed the limit THEN none of them is appended.
- **AC-3** — GIVEN an open or closed event WHEN capacity is evaluated THEN it
  consumes one block (title, detail and menu in one section).
- **AC-4** — GIVEN an event group that brings the modal to exactly 99 blocks
  (100 less the block kept for the paging row) WHEN capacity is evaluated THEN
  the complete group is appended, and the paging row still fits.
- **AC-5** — GIVEN additional events after the page reaches
  capacity WHEN rendering continues THEN no later event is appended and a
  "Show more" button continues from the first event not shown.
- **AC-6** — GIVEN Slack rejects `views.update` WHEN a modal is updated THEN the
  failure is logged with a safe operation name and Slack error code, without
  logging payloads, response URLs, trigger IDs, view IDs, user IDs, or tokens.
- **AC-7** — GIVEN Slack rejects the completed calendar update WHEN the calendar
  handler returns to the dispatcher THEN the dispatcher does not record the
  handler as normally completed.
- **AC-8** — GIVEN a loading modal exists WHEN the completed view fails to update
  THEN the application attempts to replace it with a small generic error view;
  if that replacement also fails, it falls back to the existing direct-message
  error response.

- **AC-9** — GIVEN Calendar Home opens WHEN it renders THEN the filter inputs
  are hidden and the top row has a Filters button labelled with the number of
  active filters, followed by a one-line summary of those filters and a legend
  for the event icons. The button shows or hides the inputs, and hidden
  filters keep applying, including across pages.
- **AC-10** — GIVEN the user changes a filter WHEN the calendar re-renders THEN
  the filter inputs stay shown and the first page of results is shown.
- **AC-11** — GIVEN an open event of the workspace's region WHEN its row
  renders THEN its overflow menu lists Take Q first when the Q slot is open,
  then HC (or Un-HC when the user has already HC'd as a PAX), then every other
  action the user may take. A Q or Co-Q gets neither HC nor Un-HC: they step
  down with Edit Preblast then Take myself off Q, and an Un-HC they send from a
  menu drawn before they led the event changes and announces nothing. A closed event's menu holds only Reopen Event for admins,
  or Event Closed for everyone else. Other regions' events follow AC-10 of
  [`slack-calendar-home-other-regions.md`](slack-calendar-home-other-regions.md).
- **AC-12** — GIVEN an event with more than one event type WHEN the schedule is
  queried THEN it is listed once, with all of its types, and an event-type
  filter matches it when any of its types is selected. Events with no event
  type are not listed.
- **AC-13** — GIVEN the user is on a later page WHEN an action taken directly
  on the calendar (HC, Un-HC, Take Q, Reopen) refreshes it THEN the same page is
  shown. A refresh from a modal stacked on top (Assign Q, Close Event) and
  "Back to start" return to the first page. A later page with no events left
  says so and points back to the first page.
- **AC-14** — GIVEN "Special events only" is selected WHEN the schedule is
  queried THEN only highlighted events are listed.
- **AC-15** — GIVEN events on the same date WHEN the schedule is queried THEN
  they are listed latest start time first, events with no start time last, then
  by AO name, with the event id breaking any remaining tie so pages never
  overlap.
- **AC-16** — GIVEN an AO, location, event type or region name longer than 75
  characters WHEN the filter inputs render or a region search matches it THEN its
  option shows the first 74 characters and an ellipsis, a selected option stays
  selected, and the calendar opens. A nearby region's name is cut sooner so its
  distance remains in the option text, although Slack may visually truncate the
  row. Option values are unchanged.

## 5. Roles & authorization (RBAC)

This change does not alter Slack or F3 authorization. The calendar opens on the
invoking workspace's configured region, and existing admin/AO-Q permissions
continue to determine which event actions are available. Other regions' events
follow [`slack-calendar-home-other-regions.md`](slack-calendar-home-other-regions.md).

| Action                           | Allowed                                                                            | Explicitly denied                             |
| -------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------- |
| Open the interactive calendar    | Members of a configured Slack workspace with access to the installed F3 Nation app | Users without access to that workspace or app |
| Use administrative event actions | Existing region admins and AO-Q users under current calendar authorization rules   | Non-admin users for admin-only actions        |

## 6. Out of scope / non-goals

- Saving a user's default filters.
- Establishing a fixed calendar date range shared by every region.
- Increasing Slack's 100-block platform limit.
- Changing authorization.

## 7. Critical-path test cases

1. A page that fills the event area exactly still has room for "Show more", and
   a short page cut by the limit still offers it (AC-1/AC-3/AC-4/AC-5).
2. A new date whose complete group cannot fit leaves no orphan date header
   (AC-2), and a group that reaches the limit exactly is appended (AC-4).
   Closed events take one block each (AC-3).
3. A rejected `views.update` records only sanitized error context and propagates
   to the dispatcher (AC-6/AC-7).
4. A failed completed-view update replaces the loading modal with a generic
   error view, with direct-message fallback if replacement fails (AC-8).
5. Opening the calendar renders hidden filter inputs, the Filters button,
   summary and legend; the button shows and hides the inputs without dropping
   active filters; a filter change keeps them shown and resets to the first
   page; no block type outside those Slack allows in modals is sent
   (AC-9/AC-10).
6. Each row type renders its title, detail line and menu order (AC-11).
7. Against Postgres, a two-type event is listed once, the type filter matches
   it, an untyped event is left out, and offsets page through events without
   gaps or repeats (AC-12), and a day's events come latest start first, then by
   AO name (AC-15).
8. Show more, Back to start, a refresh from the same view and one from a
   stacked modal each land on the right page (AC-13).
9. Every filter shortens a 76-character name and keeps its selection (AC-16).

## 8. Observability

- Emit `slack.modal.update_failed` for rejected modal updates.
- Safe context may include the Slack error code and the block paths (JSON pointers) that Slack's validation messages name; never the message text, which can quote rejected content.
- Do not record Slack payloads, response URLs, trigger IDs, view IDs, user IDs,
  tokens, or other sensitive request data.
