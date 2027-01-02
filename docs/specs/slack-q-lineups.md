# Weekly Q lineups

> Human designer: Moneyball (@evanpetzoldt)

## 1. Summary

The Slack app posts a weekly **Q lineup**: each upcoming event with its Q, or
a "Sign Up to Lead!" button when nobody has signed up yet. A region posts
either one combined lineup for all its AOs, or one lineup per AO in that AO's
channel. When it posts per AO, each AO can follow the region's settings or its
own: whether to post at all, the day and hour, how many weeks to show (1 or 2),
and whether to post only when a Q slot is open. That lets a single-Q AO turn
the lineup off, and an AO short on Qs show two weeks so PAX sign up earlier.
The same Edit AO form also lets an AO turn off the monthly summary posted to
its channel.

## 2. Context & links

- App affected: `apps/slackbot`
- Key code:
  - [`apps/slackbot/scripts/q_lineups.py`](../../apps/slackbot/scripts/q_lineups.py):
    `send_lineups` (run every hour) and the sign-up button, which calls the F3
    API's `attendance.takeQ`
  - [`apps/slackbot/utilities/q_lineup_settings.py`](../../apps/slackbot/utilities/q_lineup_settings.py):
    how an AO's settings combine with the region's
  - [`apps/slackbot/features/calendar/config.py`](../../apps/slackbot/features/calendar/config.py):
    General Calendar Settings (region)
  - [`apps/slackbot/features/calendar/ao.py`](../../apps/slackbot/features/calendar/ao.py):
    the Edit AO form
  - [`apps/slackbot/scripts/monthly_reporting.py`](../../apps/slackbot/scripts/monthly_reporting.py):
    the monthly summaries
- Storage:
  - Region settings live in `slack_spaces.settings`: `send_q_lineups`,
    `send_q_lineups_method` (`yes_per_ao` or `yes_for_all`),
    `send_q_lineups_channel`, `send_q_lineups_day` (0 = Monday … 6 = Sunday,
    unset = Sunday), `send_q_lineups_hour_cst` (unset = 17),
    `send_q_lineups_unfilled_only` (unset = off) and `send_q_lineups_weeks`
    (1 or 2, unset = 1).
  - An AO's own settings live in its `orgs.meta.q_lineup` as
    `{"send", "day", "hour_cst", "unfilled_only", "weeks"}`. Without
    `q_lineup` the AO follows the region; a key missing inside it takes the
    region's value. The Edit AO form shows the AO's own values and the
    region's value for every other field. On save it stores the fields the AO
    already had, plus any field changed from the region value the form showed;
    the rest keep following the region, even if the region's settings change
    while the form is open. It saves through the F3 API.
  - `orgs.meta.skip_monthly_summary: true` turns off the AO's monthly summary.
  - Each new lineup message is a row in `slackbot.q_lineup_posts`: the AO or
    region it was posted for, the workspace, the channel, the message's Slack
    `ts`, the first and last dates it covers, and the send method. Redrawing a
    message adds no row.

## 3. User stories

- As a region admin, I want lineups posted to each AO's channel on a day and
  time I choose, so PAX see the open Q slots.
- As a region admin, I want lineups posted only for AOs with an open Q slot,
  so the open slots don't get lost among full lineups.
- As a region admin, I want lineups to show the next two weeks, so PAX sign up
  to Q further ahead.
- As a region admin, I want one AO to skip the lineup, or post it on its own
  schedule, without changing the other AOs.
- As a region admin, I want an AO to skip the monthly summary, so its channel
  only gets the posts it wants.

## 4. Acceptance criteria

- **AC-1 — Region schedule:** GIVEN a region posting per AO and an AO without
  its own settings, WHEN the hourly job runs on the region's day and hour,
  THEN the AO's channel gets a lineup for next Monday through Sunday.
- **AC-2 — AO schedule:** GIVEN an AO with its own day and hour, WHEN the
  hourly job runs at the region's day and hour, THEN that AO gets no lineup;
  WHEN it runs at the AO's day and hour, THEN it does.
- **AC-3 — AO opt-out:** GIVEN an AO whose own settings turn lineups off, WHEN
  the job runs, including a run an admin forces, THEN that AO gets no lineup
  and the other AOs do.
- **AC-4 — Region is the main switch:** GIVEN a region with Send Q Lineups off,
  WHEN the job runs, THEN no AO gets a lineup, whatever its own settings.
- **AC-5 — Two weeks:** GIVEN two weeks chosen for an AO (its own or the
  region's), WHEN its lineup posts, THEN it lists the events from next Monday
  through the Sunday after, and its heading says "the next two weeks".
- **AC-6 — Open slots only:** GIVEN open-slots-only for an AO, WHEN every
  event in its lineup has a Q signed up (with or without a name) or is closed,
  THEN it gets no lineup; WHEN one event has neither, THEN it does. A closed
  event never shows a sign-up button.
- **AC-7 — AO overrides open-slots-only and weeks:** GIVEN a region choosing
  open slots only and two weeks, and an AO choosing all lineups and one week,
  WHEN the job runs, THEN that AO's lineup is posted and covers one week.
- **AC-8 — Combined lineups cover one week:** GIVEN a region posting one lineup for
  all AOs, WHEN the job runs, THEN it posts one week for every AO with events,
  and ignores the per-AO options and the AOs' own settings.
- **AC-9 — Edit AO note:** GIVEN a region that isn't posting per AO (Send Q
  Lineups off, or One For All AOs), WHEN an admin opens Edit AO, THEN the Q
  Lineups section says its settings only take effect when the region sends
  them One Per AO.
- **AC-10 — Edit AO saves and clears:** GIVEN Edit AO, WHEN an admin chooses
  the AO's own settings and saves, THEN `meta.q_lineup` holds the fields the
  AO already had and those changed from what the form showed; WHEN they
  choose the region's settings and save, THEN `meta.q_lineup` is removed. In
  both cases every other `meta` key is kept.
- **AC-11 — Every post is saved:** GIVEN a lineup for one AO or for a region,
  WHEN it posts, THEN `slackbot.q_lineup_posts` gains a row with its channel,
  `ts` and dates, earlier lineups' rows stay, and the org's `meta` is unchanged.
- **AC-12 — Posted once:** GIVEN Slack accepted the lineup, WHEN saving its row
  fails, THEN the failure is logged and the lineup is not posted again.
- **AC-13 — Monthly summary opt-out:** GIVEN an AO with
  `meta.skip_monthly_summary`, WHEN the monthly reports run (scheduled or for
  one region), THEN that AO's channel gets nothing and the region and other
  AOs still get theirs.
- **AC-14 — Long lineups fit one message:** GIVEN an AO with more than 46
  event rows in its lineup, WHEN it posts or a sign-up refreshes it, THEN it
  lists the earliest 46 rows and says how many more events are on the
  calendar.
- **AC-15 — Sign up from the lineup:** GIVEN an event with no Q, WHEN a member
  taps its sign-up button, THEN the F3 API makes them the Q, changing the
  sign-up they already had if there is one, and the lineup is redrawn. GIVEN
  someone else became the Q first, THEN the member is told so privately, no
  sign-up changes, and the lineup is redrawn to show that Q. GIVEN the API
  refuses the sign-up for any other reason, THEN the member gets the bot's
  error message and is not told they signed up. GIVEN the API's reply is lost
  or times out, or it returns a server error, THEN the bot reads the event's
  roster: if the member is its Q, the sign-up counts as successful; otherwise
  they get an API error message.
- **AC-16 — The Q's name notifies no one:** GIVEN a Q whose name reads as a
  mention, such as `channel` or a member's Slack handle, WHEN the lineup posts
  or is redrawn, THEN it shows `@` and that name without mentioning anyone. A
  name over 200 characters is cut short with `…`, so that it can't stop the
  lineup from posting.

## 5. Roles & authorization (RBAC)

| Action                                   | Allowed                                                        | Explicitly denied                |
| ---------------------------------------- | -------------------------------------------------------------- | -------------------------------- |
| Change region lineup settings            | Region admins, through the Slack app's settings menu           | Every other workspace member     |
| Change an AO's lineup or summary setting | Region admins, through Edit AO; saved by the F3 API's org edit | Every other workspace member     |
| Sign up from a lineup's button           | Any workspace member                                           | — (the button only signs up a Q) |

## 6. Out of scope / non-goals

- New AOs follow the region until someone edits them; the Add AO form has no
  lineup section.
- A combined lineup always covers one week.

## 7. Critical-path test cases

- AC-3, AC-4, AC-6 and AC-11.

## 8. Observability

- `slack.q_lineups.ao_send_failed` / `slack.q_lineups.region_send_failed`: an
  AO's or region's lineup raised before it was sent (building it, getting a
  Slack client, or joining its channel after Slack refused the first post).
  The job goes on with the next one and reports the run as incomplete.
- `slack.q_lineups.send_failed_retrying` / `slack.q_lineups.send_failed`: a
  post Slack refused, before and after joining the channel.
- `slack.q_lineups.record_ts_failed`: the lineup posted but its row
  wasn't saved. Carries the team and org ids, and the message's channel and
  Slack `ts`.
