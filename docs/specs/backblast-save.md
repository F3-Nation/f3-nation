# Saving a backblast

> Human designer: Moneyball (@evanpetzoldt)

## 1. Summary

When a Q posts, edits or saves a backblast to send later, the F3 API saves the
event instance's details, its event type, and who attended in what role (Q,
Co-Q or PAX) in one transaction that either fully succeeds or changes nothing.
For a workout that wasn't on the calendar (an unscheduled backblast), that
transaction also creates the event. Weather capture is a separate step before
the save: a reading captured before a save that is then refused stays stored.
The API owns this save, so the Slack app and any later app apply the same
rules.

## 2. Context & links

- Apps affected: `packages/api`, `apps/slackbot`
- Key code:
  - [`packages/api/src/lib/backblast.ts`](../../packages/api/src/lib/backblast.ts):
    the save and the weather capture behind `eventInstance.saveBackblast`
    (`POST /v1/event-instance/backblast`) and `eventInstance.captureWeather`
    (`POST /v1/event-instance/id/{id}/weather`)
  - [`apps/slackbot/features/backblast.py`](../../apps/slackbot/features/backblast.py):
    `handle_backblast_post`, which builds the message, posts it and calls the
    API
- Related: [Backblast weather and Gloom Misery Index](slackbot-backblast-weather.md)
  covers the weather reading and the GMI.

### What a save writes

- The save writes the name, backblast text, Slack blocks, posted message
  timestamp (null until posted), PAX and FNG counts, and `is_active = true`.
  For an existing event, Slack omits `orgId` and `eventTypeId` to keep the current
  AO and all event types. It sends the host it read at submission
  as `expectedOrgId`, not as a move request. If the stored org differs,
  the API refuses the save with a conflict after checking editor access.
  On creation it ignores `expectedOrgId`. Slack sends `formMetaKeys` so the save leaves the
  date and location alone, even if the payload carries older values. Without
  that list, the API writes the date and any explicitly supplied location.
- An explicit `orgId` moves the event if it differs from the stored org, even
  with `formMetaKeys`. Omitting it keeps the stored org.
- The event type links are replaced by the one sent, unless the event already
  has that type and stays in its org: then all of its types are kept. With
  none sent they are left alone.
- Actual (not planned) attendance is replaced as a whole. Each attendee gets
  one type, by precedence: the Q is `q`, Co-Qs are `co_q`, everyone else is
  `pax`, so someone listed both as PAX and as Co-Q is saved as Co-Q. Planned
  attendance (preblast sign-ups) is not touched.
- For an existing event with `formMetaKeys`, the API starts with the metadata
  on the locked event. It sets listed keys present in `meta` and clears listed
  keys absent from it. An empty list preserves all unrelated metadata.
  Slack lists only the fields its submitted form showed, so a custom field
  the form didn't show keeps its stored value.
  On creation or without the list, the save uses the supplied `meta` instead.
  In all cases the API keeps the stored weather reading and computes
  `gloom_misery_index` from it and the PAX count.
- An unscheduled backblast also creates the event instance (no start time,
  public, not highlighted) and the Q's planned attendance as `q`.

## 3. User stories

- As a Q, I want my backblast saved completely or not at all, so a failure
  never leaves the event with half its attendance.
- As a Q, I want to be told when my backblast didn't save, so I can try again
  rather than believe it worked.
- As a developer of another F3 app, I want one endpoint that saves a backblast
  with the same rules the Slack app uses.

## 4. Acceptance criteria

- **AC-1 — One transaction:** GIVEN a valid backblast, WHEN it is saved, THEN
  the event instance, its event type and its actual attendance are all written,
  and WHEN any part is refused, THEN none of them changes.
- **AC-2 — Attendance types:** GIVEN a Q, Co-Qs and PAX that overlap, WHEN the
  backblast is saved, THEN each person has one actual attendance record of the
  highest type they were named with.
- **AC-3 — Saving again:** GIVEN a saved backblast, WHEN it is saved again
  (edited, or saved to send later twice), THEN the actual attendance is the new
  list only.
- **AC-4 — Unscheduled:** GIVEN no event instance, WHEN a backblast with a
  host org and event type is saved, THEN an event instance is created with
  the Q's planned attendance, the event type and the actual attendance.
  If either ID is missing, the save is refused and nothing is created.
- **AC-5 — Checked at save:** GIVEN a save, WHEN the event is missing or
  inactive, THEN it is refused as not found; WHEN an attendee isn't an active
  user, or a location or event type the save adds is inactive or outside the
  event's region, or the event moves to an inactive org, THEN it is refused as
  a bad request. A location or event type the event already has, or the org
  it is already under, is not re-checked unless the save moves the event to
  another org.
- **AC-6 — Weather keys:** GIVEN a save that sends `weather` or
  `gloom_misery_index` in `meta`, WHEN it is saved, THEN the stored values are
  the API's, not the caller's.
- **AC-6a — Concurrent edits:** GIVEN an existing event changed after Slack
  read it, WHEN the backblast save succeeds, THEN the current AO, event types,
  date, location and metadata outside the submitted form survive alongside
  the form edits and attendance. If the AO, location, series, date or event
  types differ between the API's first read and its lock, the API returns
  a conflict without saving the backblast or attendance.
- **AC-7 — Slack, unscheduled:** GIVEN an unscheduled backblast posted to a
  channel, WHEN it is posted, THEN the message has no Edit button, and WHEN it
  saves, THEN the message gets an Edit button that carries the new event's id.
- **AC-7a — Slack, no channel:** GIVEN an AO with no Slack channel, WHEN a
  backblast is submitted, THEN nothing is posted, the save stores no message
  timestamp, and the Q is told it was saved only once the save succeeds.
- **AC-8 — Slack, refusal:** GIVEN the API refuses a save (a 4xx answer),
  WHEN a new backblast was just posted, THEN the post is deleted and the Q is
  told it wasn't saved, with the API's reason; WHEN it was an edit, THEN the
  message keeps the edited text and the Q is told the changes weren't saved.
- **AC-8a — Slack, inactive attendee:** GIVEN an attendee whose F3 account is
  inactive, WHEN a backblast is submitted, THEN nothing is posted or saved and
  the Q is told that attendee's name, to remove them or have them reactivate.
  The downrange PAX picker offers only active users.
- **AC-9 — Slack, unknown outcome:** GIVEN the API doesn't answer or answers
  with a server error, WHEN the save may still have committed, THEN the post
  stays and the Q is told to check the event before trying again, so it isn't
  saved twice.
- **AC-10 — Slack, copies notify no channel:** GIVEN a mention such as `@channel`
  or `@here`, picked or typed, in any field of a backblast, WHEN a copy goes to
  another region's downrange channel, THEN it shows there as plain text. A
  typed `@name` does too, except inside or right after a web address. The post
  in the event's own region keeps its mentions, except that AC-13h of
  [the other-regions spec](slack-calendar-home-other-regions.md) makes those in
  the title, untaggable PAX, FNGs and moleskine plain text when the Q wrote it
  from another region's Slack.
- **AC-11 — Slack, Missing Backblasts list:** GIVEN the Missing Backblasts list,
  WHEN a member opens it, THEN each workout offers only the actions the role
  rules allow them, and a workout with none has no menu. WHEN they tap Edit Backblast
  or Remove from List after losing the right to it, THEN nothing changes and the
  list redraws with the reason. WHEN someone who is neither a region admin nor a
  Site Q taps Edit Backblast on a workout whose backblast was saved since the
  list was drawn, THEN no form opens: they are told to use the edit button in
  the post, or that one is already saved when it has no post. The form they get
  otherwise offers "Save and send later" only to the workout's Q and Co-Qs, who
  can reopen a draft from their past Qs, and not to them either once the workout
  was dismissed as already posted, which hides it there.
- **AC-12 — Slack, already posted or saved:** GIVEN a form opened in the event's
  own region for a workout with no saved backblast, WHEN someone else's
  backblast is saved, posted or not, before the form is submitted, THEN nothing
  is posted or saved, the submitter is told why and gets the moleskine they
  wrote in a direct message. WHEN a form opened on a saved, unposted backblast
  is submitted after that backblast was posted, THEN the same happens. AC-13i of
  [the other-regions spec](slack-calendar-home-other-regions.md) says when a
  form opened from another region's Slack is refused.
- **AC-13 — Slack, reminders:** GIVEN the Missing Backblasts list, WHEN someone
  taps Notify Q or Notify Site Q and the backblast is already saved, posted or
  not, or the event is closed, was canceled, was removed from the list or is no
  longer in the region, THEN nobody is reminded and they are told why.
- **AC-14 — Slack, leaders from outside the workspace:** GIVEN a workout whose
  Q or a Co-Q has no account in its region's Slack, WHEN its backblast form
  opens in that Slack, THEN "PAX not in this Slack space" lists them with their
  role, and WHEN the form is submitted with them still listed, THEN they keep
  that role and the post names them. A Q from outside the workspace is listed as
  a Co-Q when the workout already has another Q. Someone removed from that field
  and searched for again is a PAX. Someone listed there whose account in that
  Slack is also picked is saved and counted once, and being listed doesn't add
  their name to the Q line or the PAX line a second time. They get the higher of
  their listed and picked roles, except that a listed Q replaced under AC-15
  gets the role they were picked for.
- **AC-15 — Slack, choosing the Q:** GIVEN a Q listed as in AC-14, WHEN the form
  opens, THEN "The Q" and "The PAX" may be left empty. WHEN someone is picked as
  the Q, THEN they replace the listed Q, who is saved as a PAX. WHEN no one is
  picked and the Q is no longer listed, THEN the form stays open with an error
  and nothing is posted or saved.

## 5. Roles & authorization (RBAC)

Both endpoints are `editorProcedure`s, checked with `checkHasRoleOnOrg` against
the stored event's org (and the destination org when the save moves it). The
Slack app calls as itself with its API key; who among Slack users may post or
edit a backblast stays in the Slack app, as
[ADR 0006](../adr/0006-first-party-app-acts-for-a-user.md) describes.

| Action                                                                                 | Allowed                                                                                                              | Explicitly denied                                                          |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Save a backblast                                                                       | Editors of the event's org or an ancestor (the Slack app's key in its regions)                                       | Editors of other orgs; callers without editor roles                        |
| Move the event to an org                                                               | Editors of both the current and the destination org                                                                  | Editors of only one of them                                                |
| Edit a backblast in Slack                                                              | When the region locks editing: the Q, Co-Qs, the original poster, region admins and Site Qs. When it doesn't: anyone | When the region locks editing: everyone else                               |
| Open the Missing Backblasts list in Slack, and remind a workout's Q or Site Q from it  | Anyone in the region's Slack workspace with an F3 user                                                               | Slack users with no linked F3 user                                         |
| Edit a backblast from the Missing Backblasts list                                      | Region admins and Site Qs. Anyone else only when the region doesn't lock editing and no backblast is saved yet       | When the region locks editing: everyone else, the workout's own Q included |
| Remove a workout from the Missing Backblasts list, which hides it for the whole region | Region admins and Site Qs                                                                                            | Everyone else                                                              |

## 6. Out of scope / non-goals

- Where a backblast was cross-posted to other regions: the Slack app saves that
  itself in `slackbot.backblast_cross_posts` after each copy is posted, and an
  edit updates the copies found there.
- Calling the API on behalf of the member who posts.
- Backblast email, which the Slack app sends after a successful save.

## 7. Critical-path test cases

- AC-1 with AC-5: a refused save leaves the event, event type and attendance
  unchanged.
- AC-2 and AC-3: a second save replaces the actual attendance and keeps planned
  attendance.
- AC-4 with AC-7: an unscheduled backblast creates its event and the posted
  message can be edited.
- AC-14 and AC-15: editing the text of a backblast led by someone from outside
  the workspace changes no one's role.
- AC-8 and AC-9: a refused save takes the new post down, and a save with an
  unknown outcome keeps it.

## 8. Observability

- `api.event_instance.save_backblast_failed` (error): an unexpected database
  failure during the save, with the event and org ids, the Postgres error
  code and constraint, and the error itself, whose bound parameters and
  Postgres detail values the logger redacts.
- `slack.backblast.save_refused` (warning): the API refused the save, with the
  event id (or the org id for a new workout), the HTTP status and the API's reason.
- `slack.backblast.save_outcome_unknown` (error): the API didn't answer or
  answered with a server error, with the event id (or the org id for a new
  workout), HTTP status (0 for no answer) and the cause's type.
- `slack.backblast.unsaved_post_delete_failed` (warning): the post of a failed
  save couldn't be deleted.
- `slack.backblast.refused_text_not_returned` (error): a submission was refused
  and its moleskine couldn't be sent back to the writer. Carries the event id
  and Slack's error code, never the text.
- `slack.backblast.edit_button_update_failed` (error): an unscheduled
  backblast saved but its Edit button couldn't get the new event's id.
- `slack.backblast.record_cross_post_failed` (error): a copy was posted in
  another workspace but not saved, so an edit posts a second copy there. Carries
  the team and event ids, and the copy's channel and Slack `ts`.
