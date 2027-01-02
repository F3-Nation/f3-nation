# Slack calendar post special events

> Human designer: Chubbs (@michaeldpotter)

## 1. Summary

Slack calendar posts include highlighted upcoming events when the workspace's
Special Days Out setting permits them. The Calendar Images view opened from
Calendar Home shows the same images, special events and Nearby Special Events
button as the post, without its Open Full Calendar button. Nearby Special
Events lists highlighted events within the chosen distance from every region,
the reader's own included. An empty special-event list must not
produce an invalid Slack section or prevent the regular calendar post and the
job's refreshed image references and posting timestamp from being saved.

## 2. Context & links

- App affected: `apps/slackbot`
- Block construction and calendar refresh: [calendar_images.py](../../apps/slackbot/scripts/calendar_images.py)
- Calendar Images view: [home.py](../../apps/slackbot/features/calendar/home.py)
- Nearby Special Events view: [nearby_events.py](../../apps/slackbot/features/calendar/nearby_events.py)
- Settings form and persistence: [config.py](../../apps/slackbot/features/calendar/config.py)
- Settings menu access: [config.py](../../apps/slackbot/features/config.py)
- Regression tests: [test_calendar_images.py](../../apps/slackbot/tests/scripts/test_calendar_images.py),
  [test_home.py](../../apps/slackbot/tests/features/calendar/test_home.py),
  [test_target_settings.py](../../apps/slackbot/tests/features/calendar/test_target_settings.py) and
  [test_nearby_regions_postgres.py](../../apps/slackbot/tests/features/calendar/test_nearby_regions_postgres.py)

## 3. User stories

- As a calendar reader, I want regular calendar posts to remain available when
  no highlighted events fall inside the display window.
- As a region administrator, I want an inclusive upcoming-event window, an
  unlimited date window, or no special-event section.
- As a calendar reader using Calendar Home, I want the Calendar Images view to
  show what the calendar channel shows, so I don't have to visit the channel.
- As a calendar reader, I want one list of every special event near me, my own
  region's included, so I don't have to search region by region.

## 4. Acceptance criteria (testable, non-contradictory)

- **AC-1** — GIVEN a positive Special Days Out value N WHEN a calendar post is
  built THEN highlighted events dated from today through N days ahead
  (inclusive) are eligible and later events are excluded, with today taken as
  the current Central date. Closed events are left out; events with any other
  series exception, or none, are listed.
- **AC-2** — GIVEN a blank or absent setting WHEN a calendar post is built THEN
  the setting applies no upper date cutoff.
- **AC-3** — GIVEN a zero setting WHEN a calendar post is built THEN neither
  the Special Events header nor its section is included, even for today's events.
- **AC-4** — GIVEN no events remain after filtering WHEN a calendar post is
  built THEN neither the Special Events header nor its section is included.
- **AC-5** — GIVEN more than ten eligible events WHEN a calendar post is built
  THEN it lists only the earliest ten, ordered by start date and time.
- **AC-6** — GIVEN the special-event window excludes every highlighted event
  WHEN calendar generation succeeds and Slack accepts the regular calendar
  post THEN the refreshed image references and posting timestamp are committed.
- **AC-7** — GIVEN a reader opens Calendar Images from Calendar Home WHEN the
  view is built THEN it shows the week images, a Nearby Special Events button
  and the same Special Events header and list a calendar post would carry
  (AC-1 through AC-5), and no Open Full Calendar button. The view opens with
  its images before the special events are read and gains the list once they
  are; a list longer than one Slack section allows is split between whole
  lines, and links and mentions in event and org names show as text.
- **AC-8** — GIVEN no week image is available yet WHEN Calendar Images is built
  THEN it still shows the Nearby Special Events button and applies the same
  Special Events rules as when images are available: the header and list
  appear only when an event qualifies.
- **AC-9** — GIVEN highlighted events within the chosen distance of the
  reader's region WHEN Nearby Special Events is built THEN it lists events of
  the reader's own region as well as other regions', each labelled with the
  org it is listed under: an AO event's parent region, any other event's own
  org (a region, or an area above it). Closed events are left out. A private
  event, one in a private series, or one whose AO or region is inactive is
  listed only to its own region. Event, region, AO and location names are
  escaped like the list's, and each is cut short after 100 characters. Nearby
  opens as a loading view before its lookups run, stacked on the view it was
  opened from, and fills in once they return.
- **AC-10** — GIVEN a reader HCs or Un-HCs an event from Nearby Special Events
  WHEN the attendance is saved THEN the event's posted preblast is redrawn with
  its new HC count and roster, and the change is announced once in the
  preblast's thread, in the channel the preblast was posted in, using the
  settings and Slack bot of the region the event is listed under. An
  area-level event whose area has no Slack workspace uses the reader's, and is
  never posted again there; if that preblast was posted by another
  workspace's bot, the update fails and is only logged, so its roster can
  stay stale. A region- or area-level event with no other channel
  uses its own org's channel. An event with no posted preblast gets none, and
  another region's preblast is never posted again when it can't be updated. A
  Q's or Co-Q's Un-HC, an Un-HC by someone with no sign-up, an HC by someone
  already signed up, or an HC or Un-HC that fails to save, changes and
  announces nothing. After a failed save the reader gets the bot's error
  message.
- **AC-11** — GIVEN the special-event lookup fails WHEN Calendar Images is
  built THEN the view still opens with its images and the Nearby Special
  Events button, and the failure is logged.
- **AC-12** — GIVEN a calendar post or Calendar Images is built WHEN its
  special-event list is written THEN links and mentions in event and org names
  show as text (Slack may still apply bold or italic marks), and a name over
  200 characters is cut short with an ellipsis;
  an event with no start time shows `TBD` and is listed after that day's timed
  events; a list longer than one Slack section allows is split between whole
  lines; and a workspace with no region gets no Special Events header or list.
- **AC-13** — GIVEN an eligible event has a preblast timestamp but its configured
  destination has no Slack channel ID WHEN the calendar post or Calendar Images
  lists the event THEN the event remains visible without a preblast thread link.

## 5. Roles & authorization (RBAC)

The calendar post uses Slackbot workspace settings and scheduled-job access.
Calendar Images and Nearby Special Events are Slack views. None of them is an
oRPC procedure tier.

| Action                                                   | Allowed                                                                                                                                                                                                       | Explicitly denied                                                                                |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Open General Calendar Settings through the settings menu | Region administrators; a member who becomes the region's first admin by opening the menu ([who may](slack-region-connection.md#5-roles--authorization-rbac)); every user when all-users-admin mode is enabled | Ordinary non-admin members when a region already has admins and all-users-admin mode is disabled |
| Read a posted calendar                                   | Users with access to the destination Slack channel                                                                                                                                                            | Users without channel access                                                                     |
| Open Calendar Images or Nearby Special Events            | Any workspace member who can open Calendar Home                                                                                                                                                               | Nobody else; neither view changes region settings                                                |
| Run the scheduled calendar refresh                       | The job runtime with its configured database and Slack access                                                                                                                                                 | Users without access to run that job                                                             |

The menu-access row describes the settings-menu UI gate; the General Calendar
Settings submit callback does not check admin status itself. The calendar post,
Calendar Images and the region canvas's Special Events section select
highlighted, not-closed events of the configured region and its immediate child
organizations; the scheduled post to the special-events channel also leaves out
closed events. Nearby Special Events selects highlighted, not-closed events of
any org within the chosen distance, leaving out other regions' private events
and events of their inactive AOs or regions (AC-9).

## 6. Out of scope / non-goals

- Changing calendar schedules, image storage, or transaction ordering.
- Changing the calendar post's access controls or how the preblast destination channel is selected.
- Changing Calendar Home's own schedule or standalone special-event posts.

## 7. Critical-path test cases

- Exercise empty, excluded, inclusive-boundary, blank, missing, zero, and
  over-cap inputs through both block-builder query paths (AC-1 through AC-5).
- Run the region's special-event filters (calendar post, canvas and scheduled
  special-events post) against closed, different-time and no-exception events;
  assert only the closed ones are left out (AC-1).
- Place an earlier same-day event after enough later events to fill the cap;
  assert date takes precedence over time and earlier same-day events are included
  before later ones (AC-5).
- Run calendar generation with synthetic data and a Slack transport mock that
  rejects empty sections; assert the regular post succeeds and the refreshed image references and posting
  timestamp are committed when all special events are excluded (AC-4 and AC-6).

- Build Calendar Images with and without week images; assert the Nearby
  Special Events button, the list when an event qualifies, neither header nor
  list when none does, and the absence of Open Full Calendar (AC-7, AC-8); make the special-event lookup
  fail and assert the view still opens (AC-11).
- Build the special-event list from escaped, untimed, empty-start-time,
  overlong and many-event inputs and from a workspace with no region; assert
  the text, order and section sizes (AC-12).
- Against Postgres, place highlighted AO, region- and area-level events around the home
  region, its own and other regions', in and out of range; assert which are listed,
  the org each carries and the region its HC button names (AC-9, AC-10).
- HC from Nearby on an event of the reader's own region and of another region;
  assert the preblast is updated through that region's bot, in the channel it
  was posted in, with one thread reply. Repeat for an event with no posted
  preblast, a leader's Un-HC and an HC whose attendance fails to save; assert
  nothing is posted or updated. HC on a region-level event whose channel is
  only in its own org's meta; assert that channel's preblast is updated and
  replied to, from both regions. HC on an area-level event whose area has no
  Slack workspace; assert its preblast is updated and replied to in the
  reader's workspace, and not posted again when the update fails (AC-10).

These are Python tests of the posting and view paths, not browser Playwright tests. Live
Slack delivery requires a separately configured test workspace.

## 8. Observability

A failed special-event lookup while building Calendar Images logs
`slack.calendar_images.view_special_events_failed` with the region id, and the
view keeps its images. No metrics cover special-event selection. A per-region
calendar job failure is printed and the job continues with the next region. A
failed post raises before the job saves the refreshed image references and
posting timestamp, and that region's transaction is rolled back. External image
writes are not rolled back by that database transaction.

## Calendar image reposting

General Calendar Settings exposes **Repost Calendar Image on Changes** directly
below **Post Calendar Image**, followed by **Calendar Image Channel**. Reposting
is opt-in and defaults to **No** for both existing and new workspaces. The
channel picker remains enabled and optional. The setting uses the existing
settings-menu access rules and is saved for the current workspace only.

The setting's help text is: “Only applies when Post Calendar Image is set to Yes.
Setting this to Yes creates a new post with the updated image, at most once an
hour. Setting this to No updates the image in the original post.”

With reposting disabled, normal refreshes update the existing message; initial
posting, the first Sunday run and failed-update replacement keep their existing
behavior. With reposting enabled, changed calendar content creates a replacement
message no more than once per hour. The previous message is deleted only after
Slack accepts the replacement. Unchanged content does not trigger another post,
even when images are force-rendered with a different timestamp footer. Changes
inside the hourly window update the existing message and remain pending for a
repost on the next eligible refresh.

A failed replacement leaves the previous message intact. A failed deletion is
logged and retried on later calendar refreshes without reposting unchanged
content. Images referenced by messages awaiting deletion are retained until the
messages are deleted. An already-missing message counts as successfully deleted.

Regression tests exercise saved preferences through raw modal submissions and
calendar posting through mocked Slack transport, including hourly boundaries,
unchanged refreshes, failed replacements and deferred message/image cleanup.

A replacement attempt is saved before sending and carries an opaque identifier
in Slack message metadata. While reposting is enabled, an unresolved attempt is
reconciled against channel history before rendering more files or sending another replacement. If its
acceptance cannot be established, replacement delivery remains paused and the
job logs the failure rather than risking another post. Opting out resumes
rendering and in-place updates to the last confirmed message while preserving
the uncertain attempt and its referenced files. Recovered ownership is committed
before predecessor cleanup. Recovery uses the bot's existing channel-history
access; inaccessible history requires operator investigation.

Channel changes schedule replacement independently of visible content changes.
During cooldown, updates target the channel containing the tracked message. A
confirmed missing message queues recovery for the next eligible refresh.
Disabling reposting cancels pending work, including work from a concurrent older
refresh. The hourly gate uses elapsed time without an early-post tolerance.

The delivery signature represents the rendered table and styling without the
generation footer, plus visible message blocks; unused render inputs do not
trigger reposts. Each predecessor records its referenced images so an inaccessible
old channel does not indefinitely retain unrelated newer images. Legacy cleanup
entries without image references retain files conservatively. A message deletion
is attempted at most once per refresh, and storage deletion retries remain
independent of Slack deletion retries.

Replacement sends disable the SDK's automatic transport retries so an ambiguous
disconnect reaches delivery reconciliation without replaying the write. Only
known no-write errors clear the attempt; server errors and unknown outcomes
retain recovery state and files. An intent claim checks the current preference,
posting enablement, destination, and previous message identity atomically.
Ordinary opted-in refreshes compare visible Slack blocks even when no image
requires rendering; identical content needs no Slack write.

### Operator delivery recovery

The [delivery recovery command](../../apps/slackbot/scripts/calendar_delivery_recovery.py)
previews changes by default. Run it from the Slackbot directory using the
repository's documented environment setup and the intended authorized database:

```sh
uv run python scripts/calendar_delivery_recovery.py inspect --team TEAM_ID
uv run python scripts/calendar_delivery_recovery.py adopt --team TEAM_ID --attempt ATTEMPT_ID --message-ts MESSAGE_TS
uv run python scripts/calendar_delivery_recovery.py clear --team TEAM_ID --attempt ATTEMPT_ID --confirm-unsent
```

Append `--apply` to an adopt or clear command only after inspecting its preview.
Adoption verifies the message's channel, timestamp, and delivery metadata.
Clearing requires independent confirmation that the attempt was not sent;
empty history alone does not establish rejection. Mutations acquire the same
region advisory lock as refreshes, require the exact current attempt ID, and
refuse to overwrite concurrently changed settings. Clearing retains the last
confirmed message and queues the unused attempt images for safe cleanup.
