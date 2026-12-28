# Awarding an achievement by hand

> Human designer: Crash (Andy Pickler, @BigGillyStyle)

## 1. Summary

A region admin can give an achievement to one or more PAX in Slack with
`/tag-achievement`. They pick the achievement, the PAX and the date it
was earned. The F3 API works out which week, month, quarter or year the award
counts toward, saves an award for every PAX or for none, and says who already
had it. The Slack app then announces the new awards the way the region's
achievement settings choose: one channel post per PAX, one channel summary, or a
direct message to each PAX. It announces nothing when the region has
announcements off, or when a channel option is chosen and no channel is saved.

Achievements are not live: the screens open only for the regions listed in
`ACHIEVEMENTS_ALPHA_TESTING_ORG_IDS`.

## 2. Context & links

- Apps affected: `apps/api`, `apps/slackbot`
- Key code:
  - [`packages/api/src/router/achievement.ts`](../../packages/api/src/router/achievement.ts):
    `achievement.award`
  - [`packages/api/src/lib/achievement-period.ts`](../../packages/api/src/lib/achievement-period.ts):
    the period rule
  - [`apps/slackbot/scripts/award_achievements.py`](../../apps/slackbot/scripts/award_achievements.py):
    the same rule for automatic awards
  - [`apps/slackbot/features/achievements.py`](../../apps/slackbot/features/achievements.py):
    `handle_tag_achievement`
- Who may open and submit the form:
  [Manual achievement access in Slack](slack-manual-achievement-access.md)
- Storage: one `achievements_x_users` row per award, keyed by achievement, user,
  `award_year` and `award_period`. For an award given by hand, `date_awarded`
  is the day it was given, in US Central time, not the day it was earned.

### Award periods

The date earned and the achievement's cadence set the period:

| Cadence   | `award_year`  | `award_period`  |
| --------- | ------------- | --------------- |
| Weekly    | ISO year      | ISO week number |
| Monthly   | calendar year | month, 1–12     |
| Quarterly | calendar year | quarter, 1–4    |
| Yearly    | calendar year | 1               |
| Lifetime  | -1            | -1              |
| None      | calendar year | -1              |

Awards given by hand and automatic ones are saved under the same table, so an
award saved one way blocks the other for the same period.

- A week that crosses New Year is one period. December 29, 2025 and January 4,
  2026 are both 2026 week 1, and January 1, 2027 is 2026 week 53.
- A lifetime award is saved under one key whatever the date, so a second one is
  reported as already awarded.

## 3. User stories

- As a region leader, I want to award an achievement to several PAX at once, so
  I don't repeat the form for each of them.
- As a region leader, I want to know who already had the award, so I can tell
  that apart from a failure.

## 4. Acceptance criteria (testable, non-contradictory)

- **AC-1** — GIVEN an active achievement the region can use WHEN it is awarded
  to several PAX THEN each gets one award for the period in the table above.
- **AC-2** — GIVEN one PAX already holds the award for that period WHEN it is
  awarded to them and others THEN the others get it, the existing award is
  unchanged, and any announcement covers only the new awards.
- **AC-3** — GIVEN at least one PAX already held the award WHEN the form is
  submitted THEN the person who submitted it gets a direct message naming them.
- **AC-4** — GIVEN one of the users doesn't exist or is inactive WHEN the award is requested
  THEN nobody is awarded. In Slack, the person sees the names of the inactive PAX.
- **AC-5** — GIVEN the achievement is deleted or belongs to another region WHEN
  the award is requested THEN it is refused, nobody is awarded or announced,
  and the person sees the reason.
- **AC-6** — GIVEN two people award the same achievement to the same PAX at the
  same moment THEN each PAX gets it once, and only one of the two requests
  reports it as new.

- **AC-7** — GIVEN the awards are saved WHEN a Slack announcement fails THEN the
  other announcements still go out, and the person who submitted is told the
  awards were saved and which PAX weren't announced.

- **AC-8** — GIVEN the API's answer to an award is lost, unreadable or a server
  error THEN the person who submitted is told the awards may have been saved, that
  submitting again with the same date is safe, and that awards already saved
  won't be announced.

## 5. Roles & authorization (RBAC)

| Action                             | Allowed                                                                                                    | Explicitly denied                                     |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Call `achievement.award`           | Callers with the Manage entities permission on the awarding region                                         | Callers with it only on another region; signed-in PAX |
| Award a region's own achievement   | That region, while active                                                                                  | Every other region; that region while inactive        |
| Award a nation-wide achievement    | Any active region                                                                                          | Inactive regions and orgs that aren't regions         |
| Submit `/tag-achievement` in Slack | Active admins of the workspace's region, while it is in the alpha list; the bot calls the API with its key | Everyone else; workspaces without a region            |

The PAX must be active but can be from any region, so a region can award a visitor.

## 6. Out of scope / non-goals

- Automatic awards, which the award job decides and stores.
- Removing an award.
- Announcing awards saved by other API callers. The API announces nothing, so a
  caller that wants an announcement sends its own.

## 7. Critical-path test cases

- `packages/api/src/router/achievement.test.ts`: stored rows for each cadence,
  repeat and simultaneous awards, and every refusal.
- `apps/slackbot/tests/features/test_achievements.py`: what the form sends, who
  is announced in each announcement mode, and what a refusal shows.

## 8. Observability

- `slackbot.achievement.award_refused` (warning): the API rejected an award with
  a 400; carries the error code, org id and achievement id. Any other 4xx except
  a 408 timeout, such as a missing permission, goes to the bot's shared error
  handler instead and doesn't log this event.
- `slackbot.achievement.award_unconfirmed` (error): the API's answer was lost,
  unreadable, a timeout or a server error, so the awards may or may not be saved; carries the status,
  the class name of the network error if there was one, org id and achievement id.
- `slackbot.achievement.workspace_release_failed` (error): the API had
  already answered or failed when the bot's lock on the workspace row wasn't
  released cleanly. The award is handled as if the release had worked: saved
  awards are still announced, and a failed call still shows its message. Carries
  the org id and achievement id.
- `slackbot.achievement.announce_failed` (error): an award was saved but one of
  its announcements wasn't sent; carries the user ids it covered, org id and
  achievement id.
- `slackbot.achievement.notice_failed` (error): the message telling the person
  who submitted about failed announcements or repeat awards wasn't sent. They
  see no error, because the awards were saved. Carries the org id and
  achievement id.
