# Slack preblast editing

> Human designer: Chubbs (@michaeldpotter)

## 1. Summary

Preblast editors preserve location identities, draft text and unrelated live
attendance while respecting Slack's presentation limits.

## 2. Context & links

- Apps affected: Slackbot and API.
- [Selector serialization](../../apps/slackbot/utilities/slack/sdk_orm.py)
- [Preblast handlers](../../apps/slackbot/features/calendar/event_preblast.py)
- [Attendance operations](../../packages/api/src/router/attendance.ts)

## 3. User stories

- As an editor, I want long names to display without blocking the form.
- As an editor, I want failed refreshes and attendance saves to preserve my
  draft and other members' attendance decisions.

## 4. Acceptance criteria

- **AC-1** — GIVEN a selector label longer than 75 characters WHEN the shared
  selector helper serializes it THEN it shows the first 74 characters and an
  ellipsis. This includes location labels. Stored names and option IDs are
  unchanged, and initial selections match by ID.
- **AC-2** — GIVEN an initial form load fails for a reason other than a missing
  target view WHEN recovery runs THEN it shows generic retry guidance, with private-message fallback if the error view
  cannot be delivered. Diagnostics exclude raw exceptions and Slack bodies.
- **AC-3** — GIVEN an active editor refresh fails for a reason other than a
  missing target view WHEN recovery runs THEN it preserves the inputs and attempts private guidance, without replacing the
  editor with an error view.
- **AC-4** — GIVEN Slack reports that the target of `views.update` does not
  exist WHEN the form update fails THEN it logs a sanitized warning without
  attempting a recovery view or private message. Other failures use recovery.
- **AC-5** — GIVEN an editor has an opening Co-Q baseline WHEN it refreshes
  THEN it keeps that baseline for the same event, without copying another
  event's baseline. Building a baseline omits Co-Qs without a workspace
  Slack account.
- **AC-6** — GIVEN a baseline-backed picker is unchanged WHEN submitted THEN
  it writes no attendance. Changed selections send only explicit additions
  and removals, cancelling changes that resolve to the same F3 user.
- **AC-7** — GIVEN explicit Co-Q deltas WHEN the API saves them THEN it changes
  planned attendance transactionally: removals demote current Co-Qs to PAX,
  additions preserve current Q, and unrelated rows are not rewritten,
  including a concurrent unrelated step-down. A successful delta save updates
  the event timestamp for calendar-image regeneration.
- **AC-8** — GIVEN missing or inactive added users, overlapping add/remove IDs,
  or a delta list exceeding 100 IDs WHEN submitted THEN the API rejects the
  request without partial attendance changes.
- **AC-9** — GIVEN concurrent roster edits or cascading event deletion WHEN
  writes overlap THEN both roster operations lock the event row before
  attendance, serializing roster writers and matching deletion's lock order.
- **AC-10** — GIVEN the event moves or disappears after initial authorization
  WHEN a roster operation acquires its event lock THEN it returns `CONFLICT`
  without partial attendance changes. A matching authorized event stays
  locked through the timestamp update and commit.
- **AC-11** — GIVEN a submission carries no Co-Q baseline WHEN saved THEN it
  uses full-roster assignment for the picker selection, keeping the current Q.
- **AC-12** — GIVEN a delta save fails WHEN the editor receives guidance THEN
  it names only attempted additions and removals in bounded member-detail
  sections, separate from the short alert. An added account reported
  missing or inactive gets account-correction guidance rather than a retry
  that cannot fix that condition.
- **AC-13** — GIVEN an existing preblast WHEN its replacement is posted and
  saved THEN the bot verifies the previous message belongs to the event and
  replaces its entire content with a link to its immediate replacement.
  The thread and planned attendance remain intact. A failed post or save
  leaves the previous message untouched. A post already gone from its recorded
  channel needs no edit. If the bot cannot verify or edit the old message,
  the submitter sees a warning and the old roster and buttons may remain visible.
  If Slack denies history access because the bot is not a member, the bot may
  join an active, public, unshared channel and retry verification once. The
  channel must be the workspace's configured preblast channel or, in AO posting
  mode, the workout's mapped AO channel. An unset mode with no configured
  channel defaults to AO posting. For an AO join, the recorded previous
  channel, requested destination and Slack-confirmed replacement channel must
  match the AO mapping at posting and immediately before joining. When Home
  loses a save race, its requested and Slack-confirmed copy channel and the
  winner's recorded channel must match that same mapping. Editors who change
  the AO mapping can therefore influence where the bot joins. A manual
  destination alone is not enough.
  If an edit or attendance refresh races with a repost, Slack must confirm
  the edited timestamp and channel. Both the edited post and the winner
  must have that channel recorded, and it must match the AO mapping.
  Immediately before joining, the bot checks saved workspace settings
  without a cache fallback. The original regional channel or AO posting
  mode must still authorize the join. Missing or invalid settings block it.
  The bot stays in the channel. A successful retry and edit show no warning.
  A failed Home redraw can replace only the post it tried to update. If another
  post won the race, Home retires its redundant copy and refreshes the winner.
  If Home cannot verify where to announce an HC, it warns the member privately.
  Overlapping saves retire consecutive posts. A late attendance refresh checks
  the saved destination after writing and retries once if the post moved.
- **AC-14** — GIVEN a superseded message WHEN someone tries to HC, take Q,
  edit the event or fill the backblast from it THEN the bot redirects them
  privately without acting. If the current post cannot be verified, the bot
  asks them to use the calendar instead.
- **AC-15** — GIVEN an HC/Un-HC tap on the current post WHEN the displayed
  roster is stale THEN planned attendance determines the action. Qs and
  Co-Qs stay on the roster. An editor opened before a repost refreshes the
  saved post rather than restoring controls on the previous message.
- **AC-15a** — GIVEN the host workspace's installed F3 Nation app has a
  linked F3 account in that workspace WHEN a preblast is posted or redrawn,
  including after HC or Un-HC, THEN the HC list, attendee IDs and count
  exclude that account. The app remains selectable and visible as Q or Co-Q
  and keeps its leadership role. Human leaders still count. Four people
  and the app show four HCs, and the app alone shows zero. Calendar Home
  and Nearby Special Events use the same rule for each event's host
  workspace. The app still fills the Q slot. A lookup that finds no
  verified link keeps the attendee.
  If the lookup fails, the bot leaves the Slack post untouched. It tells
  the editor the preblast was saved but could not be posted. For a new
  one-off event, it tells the creator to post from the calendar without
  creating the event again. After an HC, Un-HC or leadership change, the
  change stays saved and the member is told the post could not be updated.
  A failed redraw of another region's post is only logged.
- **AC-16** — GIVEN a request to set `co_q` through `createPlanned` or
  `updateAttendanceTypes` WHEN the caller lacks editor access THEN only an
  existing Q or Co-Q on that event's matching roster (planned or actual)
  may assign the role. They cannot replace another Q. `createPlanned` accepts
  delegated leaders only within scope. `updateAttendanceTypes` rejects delegated
  calls with `ACTING_USER_NOT_ALLOWED`. A missing event returns `NOT_FOUND`.
  For an existing event, callers without assignment rights get `UNAUTHORIZED`
  regardless of event activity. Authorized callers get `NOT_FOUND` for an
  inactive event or a missing or inactive assignee. Rejections leave attendance
  unchanged. The current roster determines leadership regardless of who made
  the assignment.
  HC, Un-HC and taking an open Q remain self-service.
- **AC-17** — GIVEN an upcoming Q whose date, AO name and event types make a
  button label longer than 75 characters WHEN the Q runs `/preblast` THEN the
  picker opens and that button shows the first 74 characters and an ellipsis.
  The button still opens the same event. `/backblast` does the same for past Qs.

## 5. Roles & authorization (RBAC)

| Action                                                      | Allowed                                                              | Explicitly denied                                                                            |
| ----------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Adjust planned Co-Qs (`attendance.adjustCoQs`)              | Editors of the event's owning org, authorized before the transaction | Unauthenticated callers; editors of unrelated orgs                                           |
| Replace Q and Co-Qs (`attendance.assignQAndCoQs`)           | Editors of the event's owning org, authorized before the transaction | Unauthenticated callers; editors of unrelated orgs                                           |
| Set one Co-Q via `createPlanned` or `updateAttendanceTypes` | Event org editors; Qs and Co-Qs on the same event and roster         | Other members, including self-assignments; leaders replacing another Q without editor access |

Under the event lock, the two bulk operations compare the event's current org with
its initially authorized org. They do not re-read the caller's role grants.
Slack membership alone does not grant event-editing rights.

## 6. Out of scope / non-goals

Changing intended full-roster assignments, schema, location names, or label
collision-disambiguation policy.

## 7. Critical-path test cases

- [Repost tests](../../apps/slackbot/tests/features/calendar/test_preblast_leaders.py)
  check successive replacements, attendance and failure handling.
- [View and handler tests](../../apps/slackbot/tests/features/calendar/test_preblast_views.py)
  exercise serialization, failure recovery, metadata, raw picker state and
  save-after-step-down behavior.
- [Attendance API tests](../../packages/api/src/router/attendance.test.ts)
  verify persisted roles and timestamps, cross-org refusal, interleaved
  step-downs, roster serialization and cascading event deletion.
- [Wire tests](../../apps/api/characterization/wire/attendance-type-writes.char.test.ts)
  verify the REST contract.

## 8. Observability

- `slack.preblast.form_build_failed`: form construction or delivery fails for
  a reason other than a missing target view.
- `slack.preblast.recovery_failed`: the error view cannot be delivered.
- `slack.preblast.notification_failed`: private failure guidance cannot be sent.
- `slack.preblast.view_gone`: the target view no longer exists at update time;
  recorded at warning level without recovery notifications.
- `api.attendance.coqs_adjust_failed`: an unexpected delta write failure is
  logged before returning a generic server error.
