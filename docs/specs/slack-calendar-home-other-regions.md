# Slack Calendar Home: other regions' events

> Human designer: Moneyball (@evanpetzoldt)

## 1. Summary

Calendar Home opens on the Slack workspace's own region, or on the member's
saved view ([`slack-calendar-home-saved-view.md`](slack-calendar-home-saved-view.md)). From its filters a
member can add regions near theirs, or any region found by name, and see those
regions' events in the same list. They can HC, Un-HC and take an open Q on
another region's event without joining that region's Slack, and the event's
preblast post and HC thread in that region's own workspace stay current. The
Q of another region's event writes and posts its preblast, or takes themself
off the Q, from their own workspace too, and once the event has happened writes
and posts its backblast there, with a copy in each visiting PAX's home region.
"Show only my events" lists the member's HCs and Qs in every region. Each
region decides whether PAX from other regions may take its Qs this way.

## 2. Context & links

- App affected: `apps/slackbot`
- Key code:
  - `apps/slackbot/features/calendar/home.py` (rendering, event-menu actions)
  - `apps/slackbot/features/calendar/other_region_preblast.py` (the
    preblast form for another region's event, its save and its Take myself
    off Q button)
  - `apps/slackbot/features/calendar/other_region_backblast.py` (the
    backblast form for another region's event and its save)
  - `apps/slackbot/features/calendar/event_preblast.py` (`send_preblast`, the
    `/preblast` menu)
  - `apps/slackbot/features/backblast.py` (the `/backblast` picker,
    `cross_post_downrange`)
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
- As the Q of another region's event, I want to write its preblast, or take
  myself off the Q, from my own Slack so that I don't have to join that
  region's Slack to lead there.
- As the Q of another region's event, I want to write and post its backblast
  from my own Slack, picking its PAX by F3 name, so that the workout is
  recorded without my joining that region's Slack.
- As a region admin, I want to decide whether PAX from other regions can take
  our open Qs from their own calendars.

## 4. Acceptance criteria (testable, non-contradictory)

- **AC-1** — GIVEN no region is selected and "Show only my events" is not
  selected WHEN Calendar Home renders THEN it lists only events of the
  workspace's region and its AOs.
- **AC-2** — GIVEN the filter inputs are shown WHEN the workspace's region has
  a mapped location THEN a "Nearby regions" multi-select lists the other active
  regions whose centre lies within 25 miles of its centre, nearest first, each
  labelled with its distance, none selected unless the member's current
  filters or saved view select them. A region's centre is the average
  position of the active, mapped locations on the region and its AOs. With no
  region in range the picker is not shown.
- **AC-3** — GIVEN the filter inputs are shown WHEN the member types two or
  more characters in "Other regions" THEN active regions other than the
  workspace's own whose name contains the text are offered.
- **AC-4** — GIVEN regions are selected in either picker WHEN the schedule is
  queried THEN it lists events of the workspace's region and of every selected
  region that is still active, and the summary counts the selected regions. A
  selected region that is no longer active is dropped.
- **AC-4a** — GIVEN an event of another region, or its series, is private WHEN
  the schedule is queried THEN it is not listed, whatever the filters. The
  workspace's own private events are listed as before.
- **AC-5** — GIVEN the filter inputs are hidden WHEN the calendar redraws
  (paging, an event action) THEN the selected regions still apply.
- **AC-6** — GIVEN more than one region is in scope WHEN the AO / location
  filter renders THEN its options are grouped by region, the workspace's region
  first, and each region lists AOs or locations according to that region's own
  `calendar_group_by_option`. The filter offers at most 100 options; earlier
  groups keep theirs.
- **AC-7** — GIVEN AOs and locations are selected, from any regions WHEN the
  schedule is queried THEN it lists only events at one of the selected AOs or
  locations. An AO, location or event-type selection whose region has left the
  scope, or that the filter no longer offers (an inactive AO or location, a
  deleted event type), is dropped.
- **AC-8** — GIVEN regions are in scope WHEN the event-type filter renders
  THEN it offers the active event types of every region in scope and the
  active nation-wide types; a deleted (inactive) type is not offered.
- **AC-9** — GIVEN "Show only my events" is selected WHEN the schedule is
  queried THEN it lists the member's upcoming HCs and Qs in every region,
  whatever regions are selected, except other regions' private events; the
  other filters still apply.
- **AC-10** — GIVEN an event belongs to another region WHEN its row renders
  THEN its detail line starts with that region's name, and its menu offers
  only: Take Q (when the Q is open and that region allows it, see AC-14), HC
  or Un-HC (neither when the member is its Q or a Co-Q, see AC-11 of
  [`slack-calendar-modal-capacity.md`](slack-calendar-modal-capacity.md)),
  and Edit Preblast when the member is its Q or View Preblast otherwise, then
  Edit Backblast when the member is its Q, the event's date has come and its
  backblast isn't posted. A
  closed event in another region offers only Event Closed.
- **AC-11** — GIVEN the member HCs, Un-HCs or takes the Q of another region's
  event WHEN the action completes THEN the attendance is recorded, the
  calendar redraws, and when that region is on Slack and the event has a
  preblast post, the post is updated in that region's workspace through that
  workspace's bot. The redraw uses the host workspace for the
  [preblast HC list and count](slack-preblast-editing.md#4-acceptance-criteria).
  An Un-HC from a member who has become the event's Q or a
  Co-Q since the menu was drawn changes nothing and updates no post; the
  calendar only redraws.
- **AC-12** — GIVEN an HC or Un-HC on another region's event WHEN that region
  announces HCs in its preblast thread THEN the announcement names the member
  by a mention of their account in that workspace, or by their F3 name when
  they have none there, or as "A PAX from another region" when they have no
  F3 name.
- **AC-13** — GIVEN View Preblast on another region's event WHEN chosen THEN
  the preblast opens read-only in the member's workspace with a note that the
  event is in another region. A preblast not yet written shows the event
  region's template. Mentions and channel links written in that region's Slack
  show as F3 names and plain text. Q and HC mentions use the viewer's
  workspace. The [HC list and count](slack-preblast-editing.md#4-acceptance-criteria)
  use the event's workspace to identify the app.
- **AC-13a** — GIVEN Edit Preblast on another region's event, or that event
  chosen from the member's `/preblast` menu, WHEN the member is its Q or Co-Q
  THEN an editable preblast form opens in the member's workspace with its
  title, preblast text, photo, a Take myself off Q button, and the choice to
  send it now or a day before (or, once posted, to update or repost it). A
  day before is offered only when that region's automatic preblasts are on
  and the event isn't opted out of them, since that job sends it. It
  has no location, event tag, start time, Co-Q or channel inputs. A preblast
  not yet written starts from the event region's template. Mentions and
  channel links already in the preblast or template show as F3 names (or "a
  PAX") and plain text, and stay that way once saved. When that region is
  not on Slack or has no channel for the preblast, the form says it will be
  saved but not posted.
- **AC-13b** — GIVEN the form of AC-13a WHEN submitted THEN the title,
  preblast text and photo are saved and nothing else about the event changes.
  User mentions in the text become the mentioned PAX's F3 name (or "a PAX"), channel
  and group mentions become plain text, and `@here`, `@channel` and
  `@everyone` become plain text that notifies no one. Mentions in the title become
  plain text too, those that region wrote in it included, except an `@name` inside
  or right after a web address, and stay plain when that region or its automatic
  preblasts post it later. When it is sent now, or
  was already posted, it is posted or updated in the event region's channel
  through that workspace's bot, named after the Q's account there or else in
  their own workspace, and that region's bot log names the member as AC-12
  does. The result shows in the member's workspace without a link to the post.
- **AC-13c** — GIVEN the form of AC-13a WHEN the member is no longer the
  event's Q or Co-Q, or the event is private, closed, inactive (itself, its
  AO or its region) or deleted, when it opens from `/preblast` or at submit
  THEN nothing is saved or posted and the member is told why. From the
  calendar, AC-16 applies before the form opens. A form Slack can't show says
  the preblast couldn't load.
- **AC-13d** — GIVEN the form of AC-13a WHEN the member chooses Take myself
  off Q THEN their Q is removed, the form gives way to a notice, and the
  event's preblast post is updated as in AC-11 and AC-17, never posting a new
  copy. The checks of AC-13c apply first.
- **AC-13e** — GIVEN the member opens `/preblast` WHEN they are the Q or Co-Q
  of upcoming events with no preblast posted THEN those of other regions are
  listed alongside their own region's, leaving out other regions' private,
  closed and inactive events.
- **AC-13f** — GIVEN the event's region is on Slack but its workspace has no
  bot client WHEN the form of AC-13a is submitted to send THEN the preblast is
  saved and the member is told it couldn't be posted.
- **AC-13g** — GIVEN Edit Backblast on another region's event, or that event
  chosen from the member's `/backblast` picker, WHEN the member is its Q or
  Co-Q, its date has come and its backblast isn't posted THEN a backblast form
  opens in the member's workspace with its title, photo, the event's AO, date,
  event type and Q and Co-Qs as text, a PAX picker that finds active users by
  F3 name, untaggable PAX, FNGs, count, moleskine, the PAX Vault option and the
  choice to send it now or save it to send later. It has no Q, Co-Q, Slack
  user, AO, location, event type, custom field or email inputs. The PAX picker
  starts with the event's planned HCs, or with the saved attendees once a
  backblast is saved. It leaves out the planned leaders and the verified
  F3 Nation app in the event's workspace. The saved count, FNGs and
  untaggable PAX fill their inputs again without adjusting the stored total.
  The moleskine starts from the saved backblast, or else
  the event region's template, with mentions and channel links shown as F3
  names and plain text as AC-13a describes. When that region is not on Slack
  or has no channel for the backblast, the form says it will be saved but not
  posted.
- **AC-13h** — GIVEN the form of AC-13g WHEN submitted THEN the backblast is
  saved with the event's planned Q as its Q (the member when there is none),
  its other planned Qs as Co-Qs and the picked PAX. The participant list and
  count follow [the Slack backblast rule](backblast-save.md#4-acceptance-criteria)
  using the event region's workspace. The event's AO, location,
  event type, stored weather reading and other stored `meta` stay as they
  were, except the PAX Vault option, which follows the form, and the Gloom
  Misery Index, which the API works out again from the new count. Mentions in
  the moleskine are converted as AC-13b describes. Mentions in the title,
  untaggable PAX and FNGs become plain text as AC-13b describes for a title, and
  those stay plain when that region posts or edits the backblast.
  An attendee whose F3 account is inactive is named, and nothing is saved or
  posted; when it is the event's Q or a Co-Q, the member is asked to have that
  region change its Q. When sent now, it is posted in the channel that region saved for
  backblasts, or else the AO's channel, through that workspace's bot, named
  after the member's F3 name; the Q, Co-Qs and PAX are named as AC-12 does,
  and the post keeps its Edit button for that region's members. That region's
  bot log names the member as AC-12 does, and a copy goes to the downrange
  channel of each attendee's home region other than the event's that accepts
  them. A save the API refuses takes the post down there; when it can't be
  taken down, the member is told to ask that region's admins to delete it, and
  its channel and timestamp are logged. Saved to send later,
  or when that region has nowhere to post it or no bot client, it is saved
  and not posted, and the member is told.
- **AC-13i** — GIVEN the form of AC-13g WHEN the member is no longer the
  event's Q or Co-Q, the event is private, closed, inactive or deleted, its
  date hasn't come, or its backblast is already posted, when it opens or at
  submit THEN nothing is saved or posted and the member is told why. An
  already-posted backblast is edited with the Edit button on its post, which
  lets its Q, Co-Qs and poster edit it when they have an account in that
  region's Slack, or by that region's admins.
- **AC-13j** — GIVEN the member opens `/backblast` WHEN they are the Q or
  Co-Q of past events with no backblast posted THEN those of other regions
  are listed alongside their own region's, leaving out other regions'
  private, closed and inactive events.
- **AC-14** — GIVEN a region's Downrange settings WHEN an admin opens them
  THEN "Take Q from other regions' calendars" shows Allowed or Not allowed;
  unset counts as Allowed. Saving stores the choice. A region not on Slack has
  no Downrange settings, so its Qs can always be taken.
- **AC-15** — GIVEN a region does not allow it WHEN a member of another region
  takes the Q of its event (from a calendar drawn while it still allowed it) THEN no
  attendance is written and the member is told the Q is taken in that
  region's own Slack. The check reads the region's saved settings.
- **AC-16** — GIVEN another region's event WHEN an action other than those in
  AC-10 arrives for it, or the event is private, closed, or inactive (itself,
  its AO or its region), THEN nothing is written and nothing is opened; for
  HC, Take Q and the preblast the calendar redraws. Take Q is also refused,
  with a notice, when someone else is already its Q. The event's region, visibility
  and Qs are read from the database when the action arrives.
- **AC-17** — GIVEN an HC, Un-HC or Take Q on another region's event WHEN
  updating that region's preblast post fails THEN the attendance stays
  recorded, the calendar redraws, the failure is logged without an error shown
  to the member, and no new copy of the preblast is posted in that region.

## 5. Roles & authorization (RBAC)

The calendar shows other regions' public events only; writes are the member's
own attendance. Admin and AO-Q rights come from the workspace's region and
apply only to that region's events.

| Action                                        | Allowed                                                                                | Explicitly denied                                                    |
| --------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| See another region's events                   | Members of any configured workspace                                                    | —                                                                    |
| HC / Un-HC another region's event             | Members with a linked F3 identity                                                      | Unlinked members                                                     |
| Take the Q of another region's event          | Linked members, when the event's region allows it                                      | Everyone, when the event's region does not allow it                  |
| Edit Preblast (full form)                     | The event's Q, and admins and AO-Qs of the workspace's region, on that region's events | Everyone, on another region's events                                 |
| Edit Preblast (another region's form)         | The event's Q and Co-Qs, on another region's public, open event                        | Everyone else                                                        |
| Take myself off Q (another region's event)    | The event's Q and Co-Qs, from the form of AC-13a                                       | Everyone else                                                        |
| View Preblast (read-only copy)                | Members of any configured workspace, on another region's event                         | —                                                                    |
| See another region's private events           | —                                                                                      | Everyone outside that region                                         |
| Edit Backblast (another region's form)        | The event's Q and Co-Qs, on another region's public, open, past event not yet posted   | Everyone else                                                        |
| Assign Q, Close, Reopen, Edit Backblast       | Admins and AO-Qs of the workspace's region, on that region's events                    | Everyone, on another region's events, except Edit Backblast as above |
| Change "Take Q from other regions' calendars" | Admins of the region, in its Downrange settings                                        | Non-admins                                                           |

## 6. Out of scope / non-goals

- Editing another region's backblast once it is posted, from the member's
  workspace: its post's Edit button works in that region's Slack.
- Sending another region's backblast email from the member's workspace.
- Editing another region's event location, event tag, start time or Co-Qs from
  the member's workspace.
- Preblast reminders in the member's own workspace: a reminder goes only to
  the Q's account in the event region's workspace.
- Saving a member's selected regions as their default: see
  [`slack-calendar-home-saved-view.md`](slack-calendar-home-saved-view.md).
- The Nearby Special Events view.

## 7. Critical-path test cases

1. Against Postgres, nearby regions are the active regions within range,
   nearest first, with centres averaged from region and AO locations (AC-2).
2. Against Postgres, a scope over several regions lists each region's events,
   AO and location selections from different regions combine, "my events"
   covers every region, other regions' private events are left out, and
   selections outside the scope are dropped (AC-4/AC-4a/AC-7/AC-9).
3. Selected regions join the scope, survive hidden filters, and drop when
   inactive; options are grouped by region and capped (AC-4/AC-5/AC-6/AC-8).
4. Another region's row shows its name and only the allowed actions, with
   Take Q following that region's setting (AC-10/AC-14).
5. HC on another region's event updates its preblast through that workspace's
   bot and names the member there, and survives a failed update there; refused
   actions write nothing (AC-11/AC-12/AC-15/AC-16/AC-17).
6. The Q of another region's event gets the reduced form with that region's
   template; saving converts mentions and posts or updates through that
   workspace's bot and channel; Take myself off Q updates the post without
   reposting; a non-Q or a closed or private event saves nothing; a region not
   on Slack saves without posting (AC-13a–AC-13d, AC-13f).
7. Against Postgres, the `/preblast` menu lists the member's Qs in other
   regions' open events and leaves out private, closed and posted ones
   (AC-13e).
8. The Q of another region's past event gets the backblast form without
   Slack user pickers, starting from the planned HCs and that region's
   template; saving keeps the event's stored `meta`, posts through that
   workspace's bot with names or mentions there, logs and cross-posts
   downrange; a refused save takes the post down there; a non-Q, a closed,
   future or posted event, or an inactive attendee saves nothing; a region
   with nowhere to post saves without posting (AC-13g–AC-13i).
9. Against Postgres, the `/backblast` picker lists the member's past Qs in
   other regions' open events and leaves out private, closed, posted and
   dismissed ones (AC-13j).

## 8. Observability

- A refused action on another region's event (an admin action, a private or
  inactive event, Take Q the region turned off, or a preblast or backblast
  edit or Take myself off Q from someone who is not its Q) logs a warning with
  the event instance id only.
- A failed preblast update in another workspace after an HC, Un-HC, Take Q or
  Take myself off Q logs an error naming the event instance id and region id;
  a failed post or update of a preblast saved from another workspace logs an
  error naming the event instance id.
- A missing bot client for the event's workspace logs an error naming the
  region id.
- A preblast or backblast form for another region's event that fails to
  load, a failed post of that backblast, or a failed Take myself off Q, logs
  an error naming the event instance id. A refused or unconfirmed save of
  that backblast logs a warning or error with the event instance id and the
  API's status.
- Never log member names, Slack IDs or tokens.
