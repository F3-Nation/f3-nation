# Beatdown Breakdown (a man's own year in review)

> Human designer: Backslash (@Matttaylor8910)

## 1. Summary

The Beatdown Breakdown tells a signed-in man the story of his own year in F3:
how often he posted, when, where, who with, and how he led. This spec covers
the one read that makes the story possible, `GET /v1/me/breakdown`, which
returns every number the story needs in a single call, worked out from actual
attendance. It exists so a year in review can be shown to any man in the
Nation database.

## 2. Context & links

- App(s) affected: api. The page in me that tells the story has
  [its own spec](me-breakdown-page.md).
- Key code: [the procedure and its reads](../../packages/api/src/router/me/breakdown.ts),
  [the arithmetic](../../packages/api/src/lib/breakdown.ts), wired into the
  [me router](../../packages/api/src/router/me/index.ts).
- Tests: [arithmetic](../../packages/api/src/lib/breakdown.test.ts),
  [reads and access](../../packages/api/src/router/me/breakdown.test.ts),
  [API-key refusal](../../packages/api/src/router/me/me-auth.test.ts).

## 3. User stories

- As a man who posts, I want to see my own year at a glance so that I can
  look back on it and share it.
- As a man who leads, I want my Qs and the biggest workout I led counted so
  that the year shows what I gave, not only what I attended.
- As any member, I want my year visible only to me so that nobody can pull
  another man's attendance history through this endpoint.

## 4. Acceptance criteria (testable, non-contradictory)

Definitions used below. "Today" is the current date in UTC. The **last date
counted** for a year is the earliest of December 31 of that year, today, and
the `through` date when one is given.
A **post** is one attendance record of the caller where the attendance is
actual (not planned), the event instance is active, its `meta` does not set
`exclude_from_pax_vault` to true, and its start date is in the year and no
later than the last date counted.

- **AC-1** — GIVEN a signed-in man WHEN he requests a year THEN the response
  describes his own user id, F3 name and avatar, and every number in it is
  worked out from his posts only. The request has no user id parameter, and
  one added to it is ignored.
- **AC-2** — GIVEN planned attendance (an HC), attendance at an inactive
  event instance, attendance at one excluded from PAX Vault, another man's
  attendance, or attendance dated outside the year or after today WHEN the
  year is requested THEN none of them is counted as a post.
- **AC-3** — GIVEN his posts in the year WHEN the year is requested THEN
  `totals.posts` is their count, `totals.qs` and `totals.coQs` count those
  with attendance type `q` and `co_q`, `months` holds twelve counts with
  January first, `weekdays` holds seven counts with Sunday first, and
  `postDates` lists each date he posted on once, oldest first. Two posts on
  one date are two posts and one date.
- **AC-3a** — GIVEN his posts in the year WHEN the year is requested THEN
  `posts` lists each one oldest first with its date, the id of the org it
  belongs to (the same ids `places` uses), his attendance type and the
  recorded headcount or null, the start time as `HHMM` (null when it is not
  recorded that way) and the event's name with surrounding spaces removed
  (null when blank). Two posts on one date are two rows, the one with the
  lower event instance id coming first. An org id is described in `places`
  unless it falls past that list's cap. The list is capped at 1,000 rows; the totals
  count every post. A row carries nothing about who else was there.
- **AC-3b** — GIVEN his posts in the year WHEN the year is requested THEN
  `totals.minutes` adds up, for each post, the minutes from its start time
  to its end time when both are recorded as `HHMM`, the end is later than the
  start and they are no more than 240 minutes apart, and 60 minutes for any
  other post.
- **AC-4** — GIVEN posts at several orgs WHEN the year is requested THEN
  `places` lists each org with its post count and the count he led, most
  posts first with the lower org id first on a tie, capped at 50; `home` is
  the first of them, or null in a year with no posts; `totals.aos` counts all
  of them even past the cap. A place carries the latitude and longitude of
  the location most of his posts there met at, the lower location id on a
  tie, or nulls when none of them had a location with coordinates.
- **AC-5** — GIVEN an org at any depth below a region, or an event instance
  that belongs to a region itself WHEN the year is requested THEN that place
  carries the id and name of the region, and `totals.regions` counts the
  different regions. An org with no region above it carries null and adds
  none.
- **AC-6** — GIVEN his posts WHEN the year is requested THEN
  `streak.longestWeeks` is the longest run of consecutive Monday-to-Sunday
  weeks holding at least one post, and `streak.bestWeekPosts` is the most
  posts in one such week.
- **AC-7** — GIVEN his whole history WHEN the year is requested THEN
  `lifetime.postsThroughYear` counts every post up to the last date counted,
  `lifetime.firstPostDate` and `firstPostAoName` describe his first post
  (null if he had none by the last date counted), and `previousYear.posts`
  counts the calendar year before. His **start** is the start date on his
  own profile (`users.meta.start_date_override`) when that is a real ISO
  date, and otherwise his first post, as the Slack F3versary announcement
  has it; a missing, blank or invalid override is ignored. An override
  later than the last date counted is ignored too, until that date arrives.
  `lifetime.yearsIn` is 1 in the year of his start and rises by one each
  year (0 in a year before it, or if he had neither by the last date
  counted), and `lifetime.isFirstYear` is true only in the year of his
  start. The override changes nothing else and is not returned.
- **AC-8** — GIVEN posts where he was Q or co-Q WHEN the year is requested
  THEN `leading.count` is their count in the year, `leading.firstEverDate`
  is the first date he led, or null if he had not led by the last date
  counted, `leading.firstThisYear` is true only when
  that date falls in the year, and `leading.biggestPaxCount` is the largest
  recorded headcount among the workouts he led in the year, or null when none
  recorded one.
- **AC-9** — GIVEN other men with actual attendance at the same event
  instances as his posts in the year, private event instances and those of
  a private series left out WHEN the year is requested THEN `crew` lists up
  to 16 of them by how many such workouts they shared, most first with the
  lower user id first on a tie, and `totals.paxMet` counts all of them. A
  crew entry holds a user id, F3 name, avatar, the shared count and the date
  of each shared workout oldest first (one entry per workout, so as many
  dates as the count, up to 1,000), and nothing else: no email, phone or
  other contact detail of any man appears anywhere in the response. The
  dates are of workouts the caller attended himself.
- **AC-10** — GIVEN no `through` date and a year that has not ended WHEN it is
  requested THEN `complete` is false and `throughDate` is today; GIVEN no
  `through` date and a year that has ended THEN `complete` is true and
  `throughDate` is its December 31. `complete` says the whole year was
  counted, not that it can no longer change: a backblast saved or edited
  later still changes the numbers.
- **AC-10a** — GIVEN a `through` date inside the year and before today WHEN
  the year is requested THEN every number is as it stood at the end of that
  date: `complete` is false, `throughDate` is that date and nothing dated
  after it is counted, the lifetime numbers included. A `through` date of
  today or later is treated as today, and so is December 31 of a year that
  has ended: that is the whole year, so `complete` is true. A `through` that is not a real
  `YYYY-MM-DD` date in the year asked for is `BAD_REQUEST`.
- **AC-11** — GIVEN a year after the current one, a year before 2011, or a
  missing or non-integer year WHEN it is requested THEN the response is
  `BAD_REQUEST` and nothing is read.
- **AC-12** — GIVEN a man with no posts in the year WHEN it is requested
  THEN the response succeeds with zero counts, empty lists and a null `home`.
- **AC-13** — GIVEN a session whose user no longer exists WHEN a year is
  requested THEN the response is `NOT_FOUND`.
- **AC-14** — The request writes nothing.

## 5. Roles & authorization (RBAC)

The procedure is a `personalUserProcedure`: it acts on `ctx.session.id` and
on nothing the caller supplies.

| Action                    | Allowed                                                                                                                                                                                                                        | Explicitly denied                                                                                                                                                                                                                                                             |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read a year in review     | Any signed-in user (a user session or an Auth access token), for himself only, whatever his roles.                                                                                                                             | Anonymous callers (`UNAUTHORIZED`). API keys acting as themselves, with or without roles, including a key whose owner is the man in question (`UNAUTHORIZED`). An API key acting for a user: the procedure has not opted in to delegated calls. The development mock session. |
| Read another man's year   | Nobody. Admins, nation admins and editors included: there is no parameter that names another user.                                                                                                                             | Everyone.                                                                                                                                                                                                                                                                     |
| See who a man posted with | The man himself, as part of his own year, limited to the user id, F3 name and avatar of men at workouts he attended that are neither private nor of a private series, how many of those workouts they shared, and their dates. | Any view of who attended a private workout; any contact detail.                                                                                                                                                                                                               |

## 6. Out of scope / non-goals

- The page in the me app that tells the story, and its copy and artwork.
- A shareable image or public link to a man's year.
- Goals for the year ahead.
- Weather, sunrise, miles, or anything else not held in the database. The
  coordinates and start times returned let a client work those out itself.
- Reading from the PAX Vault Parquet datasets. The numbers here come from
  the operational database at request time; a precomputed source can replace
  the reads later without changing the response.
- Sending anyone a message that his year is ready.

## 7. Critical-path test cases

- A signed-in man gets his own year, and a second man asking gets his own
  and not the first man's (AC-1).
- An HC, a cancelled workout, an excluded workout and a future-dated workout
  are not counted (AC-2).
- An anonymous caller and an API key are refused (section 5).
- A private workout, or one whose series is private, counts as a post and
  reveals no one who was there (AC-9).
- A year asked for through an earlier date holds only what had happened by
  then (AC-10a).

## 8. Observability

- Events/metrics emitted via `@acme/logger`: none of its own. The request is
  covered by the API's existing request logging, and an API key refused by
  the personal tier logs `api.auth.personal_endpoint_api_key_denied` as it
  does for the other personal endpoints.
