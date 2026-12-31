# Missing-backblast dismissals

> Human designer: Moneyball (@evanpetzoldt)

## 1. Summary

A workout with no backblast is chased in two ways: its Q gets a reminder, and it
shows on its region's Missing Backblasts list. Each can be stopped for one
workout. The API keeps those dismissals, so that every app that chases missing
backblasts can respect them.

## 2. Context & links

- Apps affected: API and Slack bot.
- Key code: `eventInstance.dismissBackblast`
  (`POST /v1/event-instance/id/{id}/backblast-dismissal`) in the
  [event instance router](../../packages/api/src/router/event-instance.ts). In
  the bot, the [reminder job](../../apps/slackbot/scripts/backblast_reminders.py),
  the [Missing Backblasts list](../../apps/slackbot/features/backblast.py) and
  `backblast_dismissed` in the
  [shared queries](../../apps/slackbot/utilities/database/special_queries.py).
- Store: `backblast_dismissals` in the
  [database schema](../../packages/db/drizzle/schema.ts), one row per workout and
  kind.

| Kind                | Slack action                                      | What it stops                                                                           |
| ------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `already_posted`    | "Already Posted" on the reminder                  | The scheduled reminders, and the workout showing in its Q's and Co-Qs' lists of past Qs |
| `removed_from_list` | "Remove from List" on the Missing Backblasts list | The workout showing on that list, for the whole region                                  |

`event_instances.meta` can still hold `backblast_reminder_dismissed` and
`backblast_admin_dismissed`. Neither the bot nor the API reads them.

## 3. User stories

- As a Q who already posted my backblast, I want the reminders to stop.
- As a region admin, I want to clear workouts that will never get a backblast
  off the list, so I can see the ones that still need one.

## 4. Acceptance criteria (testable, non-contradictory)

- **AC-1** — GIVEN a workout dismissed as `already_posted` THEN its Q gets no
  more scheduled reminders and neither its Q nor its Co-Qs are offered it in
  their lists of past Qs, but it stays on the Missing Backblasts list, where
  "Notify Q" can still message them.
- **AC-2** — GIVEN a workout dismissed as `removed_from_list` THEN it isn't on
  the Missing Backblasts list, but its Q is still reminded and still offered it.
- **AC-3** — WHEN a dismissal is repeated THEN the call succeeds and the first
  record is kept.
- **AC-4** — GIVEN a workout that is inactive THEN it can be dismissed. GIVEN one
  that doesn't exist THEN the call is refused as not found.
- **AC-5** — GIVEN a dismissal the Slack bot can't save THEN the person who tapped
  sees an error, and the button or list entry stays so they can try again.
- **AC-6** — WHEN a workout is deleted from the database THEN its dismissals are
  deleted too.

## 5. Roles & authorization (RBAC)

| Action                             | Allowed                                                                                              | Explicitly denied                                                                                |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Record a dismissal through the API | A person or API key with `entities.manage` on the workout's org or an org above it                   | Everyone else, including editors of another region, and calls made on behalf of a user           |
| "Already Posted" in Slack          | Whoever got the reminder                                                                             | Anyone else, since only they get the button                                                      |
| "Remove from List" in Slack        | Region admins and Site Qs of the region's AOs, the only people the Missing Backblasts list opens for | Anyone else, and anyone once the workout is in another region. Both are checked again on the tap |

The bot calls the API with its own key and no acting user, and decides itself who
in Slack may dismiss.

## 6. Out of scope / non-goals

- Undoing a dismissal, or recording who made it.
- The analytics `missing_backblasts` dataset and the API's `/v1/event-instance/past-qs`
  list, which don't leave out dismissed workouts.

## 7. Critical-path test cases

- Each kind hides a workout only where AC-1 and AC-2 say.
- An editor of another region is refused, and nothing is saved.
- A failed save in Slack shows an error and keeps the button.
