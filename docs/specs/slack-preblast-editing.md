# Slack preblast editing

> Human designer: Chubbs (@michaeldpotter)

## Summary

Preblast editors preserve location identities, draft text and unrelated live
attendance while respecting Slack's presentation limits.

## Acceptance criteria

- Location labels fit within 75 characters. Stored names and option IDs remain
  unchanged; initial selections match by ID.
- A failed initial load shows generic retry guidance, with private-message
  fallback if the error view cannot be delivered. Diagnostics exclude raw
  exception text and Slack response bodies.
- A failed refresh of an active editor preserves its inputs and attempts private
  guidance instead of replacing them with an error view.
- The editor retains its opening Co-Q baseline across refreshes. An unchanged
  picker does not write attendance. For forms with a baseline, only explicit
  additions and removals are sent to the API.
- The API applies those deltas transactionally to planned attendance only.
  Removing a current Co-Q demotes them to PAX; adding a current Q leaves Q
  unchanged. Unrelated rows are never rewritten, including when another Co-Q
  steps down while the save is in flight.
- Missing or inactive added users and overlapping add/remove IDs are rejected
  without partial attendance changes. Each delta list is bounded to 100 IDs.
- Delta and full-roster edits acquire the same per-event transaction lock before
  attendance row locks, so differing row orders cannot deadlock the two paths.
- Both roster-edit operations lock the event before attendance, matching
  cascading event deletion. They verify its authorized org under the event
  lock and retain that lock through the timestamp update and commit. A moved
  or missing event returns `CONFLICT` without partial attendance changes.
- Forms without a baseline retain full-roster assignment behavior.

## Authorization

The delta operation requires editor access on the event's owning org, using the
same event-scoped check as full-roster assignment. Unauthenticated callers and
editors of unrelated orgs cannot change attendance. This does not grant Slack
members additional editing rights.

## Verification

[View and handler tests](../../apps/slackbot/tests/features/calendar/test_preblast_views.py)
exercise serialization, failure recovery, raw picker state and save-after-step-down.
[Attendance API tests](../../packages/api/src/router/attendance.test.ts) verify
persisted roles, cross-org refusal and an interleaved step-down using PostgreSQL
row locks. [Wire tests](../../apps/api/characterization/wire/attendance-type-writes.char.test.ts)
verify the REST contract.

## Non-goals

Changing intended full-roster assignments, schema, location names, or label
collision-disambiguation policy.
