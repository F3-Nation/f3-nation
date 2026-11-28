# Slack Calendar Home: other regions' events

> Human designer: Moneyball (@evanpetzoldt)

## 1. Summary

Calendar Home opens on the Slack workspace's own region. From its filters a
member can add regions near theirs, or any region found by name, and see those
regions' events in the same list. They can HC, Un-HC and take an open Q on
another region's event without joining that region's Slack, and the event's
preblast post and HC thread in that region's own workspace stay current.
"Show only my events" lists the member's HCs and Qs in every region. Each
region decides whether PAX from other regions may take its Qs this way.

## 2. Context & links

- App affected: `apps/slackbot`
- Key code:
  - `apps/slackbot/features/calendar/home.py` (rendering, event-menu actions)
  - `apps/slackbot/features/calendar/nearby_events.py` (`get_nearby_regions`,
    `get_target_settings`)
  - `apps/slackbot/utilities/database/special_queries.py`
    (`calendar_scope_filter`, `region_midpoints`, `get_event_region_id`)
  - `apps/slackbot/features/downrange.py` (the region's Take Q setting)
  - `apps/slackbot/utilities/options.py` (region search type-ahead)
- Layout, paging and the 100-block limit:
  [`slack-calendar-modal-capacity.md`](slack-calendar-modal-capacity.md)

## 3. User stories

- As a PAX who posts downrange, I want a neighbor region's schedule in my own
  Calendar Home so that I don't have to open that region's Slack to see it.
- As a PAX, I want "Show only my events" to include my HCs and Qs in other
  regions so that I see everything I've signed up for.
- As a PAX, I want to HC or take a Q on another region's event from my own
  calendar, and have that region see it in its preblast post.
- As a region admin, I want to decide whether PAX from other regions can take
  our open Qs from their own calendars.

## 4. Acceptance criteria (testable, non-contradictory)

- **AC-1** — GIVEN no region is selected WHEN Calendar Home renders THEN it
  lists only events of the workspace's region and its AOs.
- **AC-2** — GIVEN the filter inputs are shown WHEN the workspace's region has
  a mapped location THEN a "Nearby regions" multi-select lists the other active
  regions whose centre lies within 25 miles of its centre, nearest first, each
  labelled with its distance, none selected. A region's centre is the average
  position of the active, mapped locations on the region and its AOs. With no
  region in range the picker is not shown.
- **AC-3** — GIVEN the filter inputs are shown WHEN the member types two or
  more characters in "Other regions" THEN regions whose name contains the text
  are offered.
- **AC-4** — GIVEN regions are selected in either picker WHEN the schedule is
  queried THEN it lists events of the workspace's region and of every selected
  region that is still active, and the summary counts the selected regions. A
  selected region that is no longer active is dropped.
- **AC-5** — GIVEN the filter inputs are hidden WHEN the calendar redraws
  (paging, an event action) THEN the selected regions still apply.
- **AC-6** — GIVEN more than one region is in scope WHEN the AO / location
  filter renders THEN its options are grouped by region, the workspace's region
  first, and each region lists AOs or locations according to that region's own
  `calendar_group_by_option`. The filter offers at most 100 options; earlier
  groups keep theirs.
- **AC-7** — GIVEN AOs and locations are selected, from any regions WHEN the
  schedule is queried THEN it lists only events at one of the selected AOs or
  locations.
- **AC-8** — GIVEN regions are in scope WHEN the event-type filter renders
  THEN it offers the event types of every region in scope and the
  nation-wide types.
- **AC-9** — GIVEN "Show only my events" is selected WHEN the schedule is
  queried THEN it lists the member's upcoming HCs and Qs in every region,
  whatever regions are selected; the other filters still apply.
- **AC-10** — GIVEN an event belongs to another region WHEN its row renders
  THEN its detail line starts with that region's name, and its menu offers
  only: Take Q (when the Q is open and that region allows it, see AC-14), HC
  or Un-HC, and Edit Preblast when the member is its Q or View Preblast
  otherwise. A closed event in another region offers only Event Closed.
- **AC-11** — GIVEN the member HCs, Un-HCs or takes the Q of another region's
  event WHEN the action completes THEN the attendance is recorded, the
  calendar redraws, and when that region is on Slack and the event has a
  preblast post, the post is updated in that region's workspace through that
  workspace's bot.
- **AC-12** — GIVEN an HC or Un-HC on another region's event WHEN that region
  announces HCs in its preblast thread THEN the announcement names the member
  by a mention of their account in that workspace, or by their F3 name when
  they have none there.
- **AC-13** — GIVEN View Preblast or Edit Preblast on another region's event
  WHEN chosen THEN the preblast opens read-only in the member's workspace with
  a note that the event is in another region; Edit Preblast adds that the
  preblast is edited in that region's Slack.
- **AC-14** — GIVEN a region's Downrange settings WHEN an admin opens them
  THEN "Take Q from other regions' calendars" shows Allowed or Not allowed;
  unset counts as Allowed. Saving stores the choice.
- **AC-15** — GIVEN a region does not allow it WHEN a member of another region
  takes the Q of its event (from a calendar drawn before the change) THEN no
  attendance is written and the member is told the Q is taken in that
  region's own Slack.
- **AC-16** — GIVEN another region's event WHEN an action other than those in
  AC-10 arrives for it THEN nothing is written and nothing is opened. The
  event's region is read from the database when the action arrives.

## 5. Roles & authorization (RBAC)

The calendar reads public schedule data; writes are the member's own
attendance. Admin and AO-Q rights come from the workspace's region and apply
only to that region's events.

| Action                                                 | Allowed                                                             | Explicitly denied                                   |
| ------------------------------------------------------ | ------------------------------------------------------------------- | --------------------------------------------------- |
| See another region's events                            | Members of any configured workspace                                 | —                                                   |
| HC / Un-HC another region's event                      | Members with a linked F3 identity                                   | Unlinked members                                    |
| Take the Q of another region's event                   | Linked members, when the event's region allows it                   | Everyone, when the event's region does not allow it |
| Edit Preblast, Assign Q, Close, Reopen, Edit Backblast | Admins and AO-Qs of the workspace's region, on that region's events | Everyone, on another region's events                |
| Change "Take Q from other regions' calendars"          | Admins of the region, in its Downrange settings                     | Non-admins                                          |

## 6. Out of scope / non-goals

- Editing another region's preblast from the member's workspace.
- Saving a member's selected regions as their default.
- The Nearby Special Events view.

## 7. Critical-path test cases

1. Against Postgres, nearby regions are the active regions within range,
   nearest first, with centres averaged from region and AO locations (AC-2).
2. Against Postgres, a scope over several regions lists each region's events,
   AO and location selections from different regions combine, and "my events"
   covers every region (AC-4/AC-7/AC-9).
3. Selected regions join the scope, survive hidden filters, and drop when
   inactive; options are grouped by region and capped (AC-4/AC-5/AC-6/AC-8).
4. Another region's row shows its name and only the allowed actions, with
   Take Q following that region's setting (AC-10/AC-14).
5. HC on another region's event updates its preblast through that workspace's
   bot and names the member there; refused actions write nothing
   (AC-11/AC-12/AC-15/AC-16).

## 8. Observability

- A refused action on another region's event logs a warning with the event
  instance id only.
- A missing bot client for the event's workspace logs an error naming the
  region id.
- Never log member names, Slack IDs or tokens.
