# Reminder preferences and deliveries

> Human designer: Crash (BigGillyStyle)

## 1. Summary

F3 sends members two kinds of reminder: a monthly suggestion to change their
home region, and follow-ups to an FNG's contacts while he hasn't joined Slack.
The API keeps what each member chose about being contacted, and which reminders
were already sent to whom, so any app that sends them follows the same rules.

The Slack bot keeps its own copy of both in `users.meta`, and the API doesn't
read it. An app must not send reminders from these endpoints until those values
are in the tables below: it would nudge people who opted out in Slack and repeat
reminders the bot already sent.

## 2. Context & links

- App affected: API.
- Key code: [reminder endpoints](../../packages/api/src/router/reminder.ts),
  [a member's own preferences](../../packages/api/src/router/me/index.ts), the
  [list of preferences](../../packages/api/src/lib/preferences.ts) and the
  [list of reminders and their rules](../../packages/api/src/lib/reminders.ts).
- Store: `user_preferences` and `reminder_deliveries` in the
  [database schema](../../packages/db/drizzle/schema.ts).
- Who acts on a call: [ADR 0006](../adr/0006-first-party-app-acts-for-a-user.md).

A new preference or reminder is a new entry in its list, not a new table or
endpoint.

## 3. User stories

- As a member, I want "don't ask again" to stick, whichever app asks me.
- As an FNG's battle buddy, I want each reminder about him once, and I want it
  again if it couldn't be delivered.

## 4. Acceptance criteria (testable, non-contradictory)

- **AC-1** — GIVEN a member who turned off the home-region nudge through the API
  WHEN a job reads their preferences THEN it is off, including when that
  happened after the job started.
- **AC-2** — GIVEN a preference that was never set, or whose saved value no
  longer fits, THEN its default is returned. A value of the wrong shape can't
  be saved.
- **AC-3** — GIVEN an FNG with a battle buddy WHEN a reminder is claimed THEN
  the battle buddy and whoever brought him are returned if they haven't had that
  reminder or a later one, and their claims are already saved.
- **AC-4** — GIVEN a reminder interval of N days THEN reminders fall due N, 2N
  and 3N Central calendar days after the FNG was added. The last can be claimed
  until 7 days after it falls due. When several were missed, only the latest is
  returned.
- **AC-5** — GIVEN two overlapping claims for one FNG THEN only one returns the
  reminder.
- **AC-6** — GIVEN a claim that wasn't delivered WHEN it is released THEN a later
  claim returns that contact again, under a new id, and nobody else. Repeating
  the release doesn't affect the newer claim.
- **AC-7** — GIVEN an FNG with no battle buddy, or nobody due a reminder, WHEN
  a reminder is claimed THEN nothing is returned or stored.
- **AC-8** — WHEN a user is deleted THEN their preferences and the reminders
  sent to them are deleted too. Reminders sent about them, like all others, are
  deleted by a later claim that finds something to send, once they are too old
  to affect one.

## 5. Roles & authorization (RBAC)

| Action                                                           | Allowed                                                                                                                            | Explicitly denied                                                                   |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Read or set your own preferences                                 | The member, or an API key acting for them under a grant on F3 Nation                                                               | An API key acting as itself, and anyone else                                        |
| Read a member's preferences, claim a reminder or release a claim | An API key with `entities.manage` on the person's home region or an org above it, or on F3 Nation for a person with no home region | Signed-in people, calls on behalf of a user, and keys without that permission there |

## 6. Out of scope / non-goals

- Choosing whom to nudge, checking whether an FNG has joined Slack, the region's
  reminder interval and sending the messages. The calling app does these.
- Recording that a message arrived. A claim counts as sent unless it is released.

## 7. Critical-path test cases

- Two overlapping claims return one reminder.
- A repeated release leaves a newer claim alone.
- A preference saved between two reads is seen by the second.

## 8. Observability

- `api.reminder.claim_failed` and `api.reminder.release_failed`: an unexpected
  database error, with the reminder and the user id it is about.
- `api.reminder.cleanup_failed`: old deliveries weren't deleted. The claim itself
  went through, and a later claim tries again.
- `api.preference.save_failed`: an unexpected database error, with the user id and
  the preference.
- `api.preference.invalid_saved_value`: a saved preference didn't fit its schema,
  so its default was used, with the user id and the preference.
