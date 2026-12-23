# Beatdown Breakdown page (F3 Me)

> Human designer: Backslash (@Matttaylor8910)

## 1. Summary

A signed-in man opens `/<year>` in F3 Me (for example `/2026`) and is told
the story of his year one scene at a time: how often he posted, his busiest
month and weekday, his longest run of weeks, where he went, his home AO, the
men he posted with most, and how he led. It is the page for the read defined
in [Beatdown Breakdown](me-beatdown-breakdown.md), and shows nothing that read
does not return.

## 2. Context & links

- App(s) affected: me.
- Depends on: `GET /v1/me/breakdown`
  ([spec](me-beatdown-breakdown.md)). This page must ship after that read is
  released.
- Key code: [the page](../../apps/me/src/app/[year]/page.tsx),
  [the `/breakdown` forward](../../apps/me/src/app/breakdown/page.tsx),
  [the story](../../apps/me/src/components/breakdown/breakdown-story.tsx),
  [its scenes](../../apps/me/src/components/breakdown/breakdown-scenes.tsx),
  [which scenes apply and the wording](../../apps/me/src/lib/breakdown/story.ts).
- Tests: [page](../../apps/me/__tests__/app/breakdown-page.test.tsx),
  [story](../../apps/me/__tests__/components/breakdown-story.test.tsx),
  [scene choice and wording](../../apps/me/__tests__/lib/breakdown/story.test.ts).

## 3. User stories

- As a man who posts, I want one short address for my year so that I can open
  it from a link in Slack and get straight to my own story after signing in.
- As a man on a phone, I want to tap through the story so that I can read it
  with one thumb.
- As a man whose region does not record attendance in F3 Nation tools, I want
  to be told plainly why my year is empty so that I do not think it is broken.

## 4. Acceptance criteria (testable, non-contradictory)

Definitions used below. "Today" is the current date in UTC. The **default
year** is this year when today is in December, and last year otherwise. A
**valid year** is a four-digit year from 2011 through this year.

- **AC-1** — GIVEN a signed-in man WHEN he opens `/<year>` with a valid year
  THEN the page asks `me.breakdown` for that year and shows his story. The
  page takes no user id, so it can only ever show the caller's own year.
- **AC-2** — GIVEN an address whose first segment is not a valid year (a
  future year, a year before 2011, or anything that is not four digits) WHEN
  it is opened THEN the not-found page is shown and the API is not called.
- **AC-3** — GIVEN any visitor WHEN he opens `/breakdown` THEN he is sent to
  `/<default year>`. The redirect is worked out per request, never at build
  time.
- **AC-4** — GIVEN a visitor who is not signed in WHEN he opens `/<year>`
  THEN the existing auth proxy sends him to sign in and returns him to the
  same address afterwards. This page adds no public route.
- **AC-5** — GIVEN a year with posts WHEN the story is shown THEN its scenes
  appear in this order, each only when it has something to show: post count
  (always); months (always); weekdays (always); longest run (two weeks or
  more); places (two or more); home AO (when there is one); crew (at least
  one man); leading (at least one Q or co-Q); the year's numbers (always).
- **AC-6** — GIVEN the story WHEN he presses Next or Back, presses the right
  or left arrow key, or taps the card away from its buttons and links THEN
  the story moves one scene, and stops at the first and last scene. A key
  pressed with Alt, Control or Meta held does nothing.
- **AC-7** — GIVEN the last scene WHEN it is shown THEN "Start over" returns
  to the first scene, and a link to the previous year is offered only when he
  has posts in that year and it is 2011 or later.
- **AC-8** — GIVEN a year that is not over WHEN the first scene is shown THEN
  it says the year is "so far".
- **AC-9** — GIVEN a valid year with no posts WHEN the page is opened THEN it
  says there are no posts on record for that year, explains that the story is
  built from backblasts that list him as attending, links to the previous
  year only when he has posts in it, and links back to his profile. No story
  is shown.
- **AC-10** — GIVEN a man in the crew scene with no F3 name WHEN the scene is
  shown THEN he appears as "A PAX". Other men appear only by F3 name, avatar
  and how many workouts were shared, as the read returns them.
- **AC-11** — GIVEN the API cannot be reached, times out or answers 5xx WHEN
  the page is opened THEN the shared "temporarily unavailable" screen is
  shown. A 404 for the caller sends him to sign in again with
  `error=user_not_found`. Any other failure is thrown to the error boundary.
- **AC-12** — GIVEN a screen reader WHEN a scene is shown THEN each chart is
  read as a list of labelled values, the story's position is exposed as a
  progress bar, and a scene change is announced politely. GIVEN a visitor who
  prefers reduced motion THEN scenes appear without animation.

## 5. Roles & authorization (RBAC)

| Action            | Roles allowed     | Org scope      | Enforced where                     |
| ----------------- | ----------------- | -------------- | ---------------------------------- |
| Open `/<year>`    | any signed-in man | his own data   | auth proxy, `requireAuth`, the API |
| Open `/breakdown` | anyone            | none (forward) | forwards to a guarded address      |

The page holds no data of its own. Everything it shows comes from one call
made with the caller's own access token, and the API decides whose year it is.

## 6. Out of scope / non-goals

- A share image or public link to a man's year.
- Weather, goals, lineage, trophies, and comparison with other men: the read
  does not return them.
- Any change to `me.breakdown` itself.
- A link from other F3 Nation apps to this page.

## 7. Critical-path test cases

- A signed-in man opens `/2025` and sees his post count first (AC-1, AC-5).
- `/2099`, `/2010` and `/nope` are not found, with no API call (AC-2).
- `/breakdown` forwards to last year in June and this year in December (AC-3).
- Next, Back, arrow keys and a tap move through all nine scenes (AC-6).
- A thin year skips the scenes it has nothing for (AC-5).
- A year without posts shows the empty state, not the story (AC-9).
- An unreachable API shows the outage screen (AC-11).

## 8. Observability

- `me.breakdown.api_unavailable` (warn; error for a well-formed 500),
  `me.breakdown.user_not_found` (warn) and `me.breakdown.load_failed`
  (error), each with the session user id, API base URL and year.
- No new analytics events.
