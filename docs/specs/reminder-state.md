# Reminder opt-outs and FNG reminder counts

> Human designer: Crash (BigGillyStyle)

## 1. Summary

F3 sends members two kinds of reminder: a monthly suggestion to change their
home region, and follow-ups to an FNG's contacts while he hasn't joined Slack.
The API keeps who opted out of the first and how many of the second each
contact has had, so any app that sends them follows the same rules.

The Slack bot keeps its own copy of both values in `users.meta`, and the API
doesn't read it. An app must not send reminders from these endpoints until those
values are in `user_reminder_state`: it would nudge people who opted out in
Slack and repeat reminders the bot already sent.

## 2. Context & links

- App affected: API.
- Key code: [endpoints](../../packages/api/src/router/reminder.ts), the
  [opt-out](../../packages/api/src/router/me/index.ts) and the
  [rules](../../packages/api/src/lib/reminder-state.ts).
- Store: `user_reminder_state` in the
  [database schema](../../packages/db/drizzle/schema.ts), one row per user.
- Who acts on a call: [ADR 0006](../adr/0006-first-party-app-acts-for-a-user.md).

## 3. User stories

- As a member, I want "don't ask again" to stick, whichever app asks me.
- As an FNG's battle buddy, I want each reminder about him once, and I want it
  again if it couldn't be delivered.

## 4. Acceptance criteria (testable, non-contradictory)

- **AC-1** — GIVEN a member who opted out through the API WHEN a job reads the
  opt-out THEN it is true, including when that happened after the job started.
- **AC-2** — GIVEN an FNG with a battle buddy WHEN a reminder is claimed THEN
  the battle buddy and whoever brought him are returned if they have had fewer
  reminders than are due, and their new counts are already saved.
- **AC-3** — GIVEN a reminder interval of N days THEN reminders fall due N, 2N
  and 3N Central calendar days after the FNG was added. The last can be claimed
  until 7 days after it falls due. When several were missed, only the latest is
  returned.
- **AC-4** — GIVEN two overlapping claims for one FNG THEN only one returns the
  reminder.
- **AC-5** — GIVEN a claimed contact who wasn't reached WHEN the claim is
  released for that contact THEN a later claim returns that contact again and
  nobody else. A count that differs from the claimed one is left alone. A
  release is sent again only after a CONFLICT, since repeating one that went
  through can undo a newer claim.
- **AC-6** — GIVEN an FNG with no battle buddy, or nobody due a reminder, WHEN
  a reminder is claimed THEN nothing is returned or stored.
- **AC-7** — Saving an opt-out leaves the counts unchanged, and the reverse.
- **AC-8** — WHEN a user is deleted THEN their reminder state is deleted too.

## 5. Roles & authorization (RBAC)

| Action                                               | Allowed                                                                                                         | Explicitly denied                                                                   |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Opt out                                              | The member, or an API key acting for them under a grant on F3 Nation                                            | An API key acting as itself, and anyone else                                        |
| Read an opt-out, claim a reminder or release a claim | An API key with `entities.manage` on the person's home region, or on F3 Nation for a person with no home region | Signed-in people, calls on behalf of a user, and keys without that permission there |

## 6. Out of scope / non-goals

- Opting back in.
- Choosing whom to nudge, checking whether an FNG has joined Slack, the region's
  reminder interval and sending the messages. The calling app does these.

## 7. Critical-path test cases

- Two overlapping claims return one reminder.
- An opt-out saved between two reads is seen by the second.

## 8. Observability

- `api.reminder.claim_failed`, `api.reminder.release_failed` and
  `api.reminder.opt_out_failed`: an unexpected database error, with the user id.
