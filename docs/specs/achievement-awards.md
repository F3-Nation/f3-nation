# Achievement awards

> Human designer: Crash (Andy Pickler, @BigGillyStyle)

## 1. Summary

The F3 API saves achievement awards in two ways: given by hand, or in bulk for a
job that works out who met an automatic achievement's rule. The same period rule
applies to both.

### By hand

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

### Automatic

An automatic achievement carries a rule: a metric, a threshold, a cadence and
event filters. The API has two endpoints for a job that awards them:
`achievement.auto` lists the rules, and `achievement.awardBulk` saves awards for
the users the job sends. The job decides who earned what, and the API trusts it
([ADR 0011](../adr/0011-award-job-decides-who-earned-what.md)). Only nation-wide
achievements are covered; a region's own are left out.

In this spec, "the award job" means the `analytics-etl award-achievements`
command, described in [How the award job counts](#how-the-award-job-counts).
[`award_achievements.py`](../../apps/slackbot/scripts/award_achievements.py) is a
separate script, run only by hand: it writes awards straight to the database,
includes regions' own achievements, and stores no source.

## 2. Context & links

- Apps affected: `apps/api`, `apps/analytics`, `apps/slackbot`
- Key code:
  - [`packages/api/src/router/achievement.ts`](../../packages/api/src/router/achievement.ts):
    `achievement.award`, `achievement.auto` and `achievement.awardBulk`
  - [`packages/api/src/lib/achievement-period.ts`](../../packages/api/src/lib/achievement-period.ts):
    the period rule
  - [`apps/analytics/analytics/award_achievements.py`](../../apps/analytics/analytics/award_achievements.py)
    and [`achievements.py`](../../apps/analytics/analytics/achievements.py): the award
    job, and how it reads a rule and counts
  - [`apps/slackbot/scripts/award_achievements.py`](../../apps/slackbot/scripts/award_achievements.py):
    the same rule for automatic awards
  - [`apps/slackbot/features/achievements.py`](../../apps/slackbot/features/achievements.py):
    `handle_tag_achievement`
- Who may open and submit the form:
  [Manual achievement access in Slack](slack-manual-achievement-access.md)
- Storage: one `achievements_x_users` row per award, keyed by achievement, user,
  `award_year` and `award_period`. For an award saved through the API,
  `date_awarded` is the day it was saved, in US Central time, not the day it was
  earned.
- `meta.source` on an award from `achievement.awardBulk` is `auto`, or `backfill`
  for past periods filled in later, so that whatever announces awards can leave
  them out. The API only stores it. An
  award given by hand has no `meta`, and neither does one from
  `award_achievements.py`, which writes to the database directly.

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

Awards given by hand and automatic ones are saved in the same table, so an
award saved one way blocks the other for the same period.

- A week that crosses New Year is one period. December 29, 2025 and January 4,
  2026 are both 2026 week 1, and January 1, 2027 is 2026 week 53.
- A lifetime award is saved under one key whatever the date, so a second one is
  reported as already awarded.

### How the award job counts

It reads the `event_info` and `attendance_info` datasets of the current
Analytics release, so it needs no database access.

- **What counts:** actual (not planned) attendance at an active event dated today
  or earlier in US Central time. The event doesn't need a saved backblast.
- **Metrics:** `posts` counts events attended. `qs` counts events where the PAX
  was the Q, not a Co-Q. `unique_aos` counts different AOs, and leaves out events
  held at the region itself. `posts_at_ao` is `posts` with the AO named in an
  `ao_org_id` filter.
- **Filters:** an event counts when it matches every `include` clause and no
  `exclude` clause. Within a clause every key must match, and a key with a list
  matches any of its values. An empty clause or list sets no condition.
- **Periods:** each run recomputes the current period, lifetime, and every period
  that ended in the last 35 days, because backblasts are often saved late.
  `--from DATE` recomputes every period that ended on or after that date instead.
- **Old data:** the run fails and awards nobody when the current release was
  created more than 36 hours ago. A rollback to an old release counts as old.
- **Rules it can't read:** an achievement with a missing or unknown cadence,
  metric, threshold or filter, or `posts_at_ao` without an AO to include, awards nobody
  and fails the run. Ignoring the problem would count too many events, and awards aren't
  taken back.
- **Source:** new awards are saved as `auto` unless `--source backfill` is given.
  Saving awards with `--from` requires `--source`, so a long backfill is never
  saved as `auto` by mistake. The source covers the whole run, including current periods
  and lifetime.
- **Dry run:** `--dry-run` logs how many users met each rule and saves nothing. The
  count includes users who already hold the award, because the API doesn't tell
  the job who they are.

## 3. User stories

- As a region leader, I want to award an achievement to several PAX at once, so
  I don't repeat the form for each of them.
- As a region leader, I want to know who already had the award, so I can tell
  that apart from a failure.
- As the award job, I want to send users who may already hold an award, so I can
  recheck past periods after late backblasts without awarding anyone twice.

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
- **AC-9** — GIVEN active, deleted, manual and region achievements WHEN the job
  lists the automatic rules THEN it gets only active, automatic, nation-wide
  ones, each with its stored rule, even one with no cadence.
- **AC-10** — GIVEN users who hold the award, users who don't, and users who are
  missing or inactive WHEN the job awards them in bulk THEN those who don't hold
  it get it with the `source` sent, existing awards are unchanged, and the
  response lists each group.
- **AC-11** — GIVEN a bulk award was saved WHEN the same call is made again THEN
  nothing changes and every active user is reported as already awarded.
- **AC-12** — GIVEN the achievement is deleted, not automatic, a region's own or
  has no cadence, or the date is after today in US Central time WHEN it is
  awarded in bulk THEN the call is refused with `BAD_REQUEST` and nothing is saved.
- **AC-13** — GIVEN an API key whose only role is `achievement_awards` WHEN it
  calls anything that needs a permission or a signed-in caller, other than the
  two automatic award endpoints, THEN it is refused.
- **AC-14** — GIVEN an F3 Nation admin WHEN they create an API key with
  `achievement_awards` as its only role THEN the key holds that role on F3 Nation
  and no editor or admin role.
- **AC-15** — GIVEN a current release created more than 36 hours ago WHEN the job
  runs THEN it fails without reading the rules or awarding anyone.
- **AC-16** — GIVEN attendance recorded at an active event without a saved
  backblast WHEN the job runs THEN it counts like any other.
- **AC-17** — GIVEN posts on both sides of New Year in one ISO week, saved late,
  WHEN the job runs within 35 days of the week's end THEN they count together in
  one weekly award.
- **AC-18** — GIVEN one achievement whose rule can't be read or whose awards the
  API refuses WHEN the job runs THEN the others are still awarded and the run
  exits non-zero.
- **AC-19** — GIVEN `--dry-run` WHEN the job runs THEN it logs counts for each
  achievement and sends no awards.

## 5. Roles & authorization (RBAC)

| Action                             | Allowed                                                                                                    | Explicitly denied                                     |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Call `achievement.award`           | Callers with the Manage entities permission on the awarding region                                         | Callers with it only on another region; signed-in PAX |
| Award a region's own achievement   | That region, while active                                                                                  | Every other region; that region while inactive        |
| Award a nation-wide achievement    | Any active region                                                                                          | Inactive regions and orgs that aren't regions         |
| Submit `/tag-achievement` in Slack | Active admins of the workspace's region, while it is in the alpha list; the bot calls the API with its key | Everyone else; workspaces without a region            |

A PAX awarded by hand must be active but can be from any region, so a region
can award a visitor.

| Action                                                        | Allowed                                              | Explicitly denied                                                                                |
| ------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Call `achievement.auto` or `achievement.awardBulk`            | An API key holding `achievement_awards` on F3 Nation | Everyone else: signed-in people, admin keys without the role, and calls made on behalf of a user |
| Create a key with `achievement_awards`, or grant or revoke it | An F3 Nation admin signed in with their own account  | API keys and other admins; giving it to a person, or on any org but F3 Nation                    |

## 6. Out of scope / non-goals

- Checking in the API that the users the job sends met the rule.
- Automatic awards for a region's own achievements.
- Removing an award.
- Announcing awards saved by other API callers. The API announces nothing, so a
  caller that wants an announcement sends its own.

## 7. Critical-path test cases

- `packages/api/src/router/achievement.test.ts`: stored rows for each cadence,
  repeat and simultaneous awards, and every refusal.
- `packages/api/src/router/achievement-award-bulk.test.ts`: which rules are
  listed, stored rows and sources, skipped users, every refusal, and what a key
  with only the role can reach.
- `packages/api/src/router/achievement-awards-role.test.ts`: who can grant and
  revoke the role, and to whom.
- `apps/analytics/tests/test_achievements.py`: every metric, filter and cadence,
  counted from files made with the datasets' own SQL, and every rule it refuses.
- `apps/analytics/tests/test_award_command.py`: the command from a published
  release to the API calls: which periods are sent, old releases, dry runs,
  batches, and one achievement failing.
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

The award job logs counts, achievement ids, dates and the release id, never user ids
or names:

- `analytics.achievements.started` and `analytics.achievements.finished`: the
  release, dates and options of the run, and how many achievements failed.
- `analytics.achievements.achievement_completed`: how many users met the rule, in
  total and per period, and, unless it's a dry run, how many were awarded, already
  had it or were skipped.
- `analytics.achievements.achievement_failed` (error): the reason, the API's status
  if there was one, the period being sent, and how many users the API confirmed as
  awarded, already awarded or skipped before it failed. When the API's last answer was
  lost, more awards may have been saved.
- `analytics.achievements.api_retried` (warning): an API call failed for a reason that may
  pass and will be sent again; carries the reason, status and wait. If the lost call had
  saved awards, the retry counts them as already awarded.
- `analytics.achievements.release_refused`, `analytics.achievements.rules_unavailable`
  and `analytics.achievements.achievement_not_listed` (errors): the run stopped
  before awarding anyone.
