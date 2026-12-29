# Reminder preferences and deliveries

> Human designer: Crash (BigGillyStyle)

## 1. Summary

The API keeps what each member chose about being contacted, such as whether to
get the monthly suggestion to change their home region. It also keeps which
follow-ups about an FNG who hasn't joined Slack were already sent to his
contacts. Any app that sends these messages then follows the same rules.

The Slack bot sends both. `users.meta` can still hold
`home_region_nudge_opt_out` and `fng_reminders_sent`, but the bot and the API
don't read them. They use only the tables below.

## 2. Context & links

- Apps affected: API and Slack bot.
- Key code: [reminder endpoints](../../packages/api/src/router/reminder.ts),
  [a member's own preferences](../../packages/api/src/router/me/index.ts), the
  [list of preferences](../../packages/api/src/lib/preferences.ts) and the
  [list of reminders and their rules](../../packages/api/src/lib/reminders.ts).
  In the bot, the [FNG reminder job](../../apps/slackbot/scripts/fng_reminders.py)
  and the [home-region nudge](../../apps/slackbot/scripts/home_region_nudge.py),
  whose own rules are in [its spec](slack-home-region-nudges.md).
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

- **AC-9** — GIVEN the Slack bot claimed a reminder for two contacts WHEN one
  message definitely isn't delivered THEN the bot releases only that claim. A
  claim whose message may have arrived is kept, so a reminder can be lost but
  isn't repeated.
- **AC-10** — GIVEN a claim the Slack bot can't make THEN it sends nothing about
  that FNG, goes on to the next one, and reports the run as incomplete at the
  end. It reports the same when it can't release a claim. A message Slack
  refuses doesn't make the run incomplete, because the next run retries it.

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
- `fng.reminder_failed` (Slack bot): a claim or a send failed for one FNG, with
  his user id and, for an API error, the HTTP status.
- `fng.reminder_hand_back_failed` (Slack bot): a release couldn't be confirmed,
  so those contacts may not be retried, with the claim ids, the FNG's user
  id and the HTTP status. After a 4xx the release wasn't saved; after a server
  error or no response (0) it may have been.
- `slack.home_region_nudge.preference_failed` (Slack bot): a member's preferences
  couldn't be read, so they weren't nudged, with their user id
  and the HTTP status.
