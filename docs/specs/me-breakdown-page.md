# Beatdown Breakdown page (F3 Me)

> Human designer: Backslash (@Matttaylor8910)

## 1. Summary

A signed-in man opens `/<year>` in F3 Me (for example `/2026`) and is told
the story of his year one animated scene at a time, on a portrait stage he
taps through: how often he posted, the shape of his year, his best month and
weekday, where he roamed, his home AO, the men he posted with and the one
he posted with most, how he led, the trophies he earned, this year against
last, and a closing card. It is the page for the read defined in
[Beatdown Breakdown](me-beatdown-breakdown.md), and shows nothing that read
does not return.

## 2. Context & links

- App(s) affected: me.
- Depends on: `GET /v1/me/breakdown`
  ([spec](me-beatdown-breakdown.md)). This page must ship after that read is
  released.
- Key code: [the page](../../apps/me/src/app/[year]/page.tsx),
  [the layout that turns away a bad year](../../apps/me/src/app/[year]/layout.tsx),
  [the `/breakdown` forward](../../apps/me/src/app/breakdown/page.tsx),
  [the story and its stage](../../apps/me/src/components/breakdown/breakdown-story.tsx),
  [the signed-out invitation](../../apps/me/src/components/breakdown/breakdown-invite.tsx),
  [the proxy rule that lets him reach it](../../apps/me/src/proxy.ts),
  [the scenes and their order](../../apps/me/src/components/breakdown/scenes/index.ts),
  [what a scene is given](../../apps/me/src/components/breakdown/scene.ts),
  [the year laid out for the scenes](../../apps/me/src/lib/breakdown/view.ts),
  [year parsing](../../apps/me/src/lib/breakdown/story.ts).
- Tests: [page](../../apps/me/__tests__/app/breakdown-page.test.tsx),
  [story](../../apps/me/__tests__/components/breakdown-story.test.tsx),
  [invitation](../../apps/me/__tests__/components/breakdown-invite.test.tsx),
  [proxy](../../apps/me/__tests__/proxy.test.ts),
  [layout of the year](../../apps/me/__tests__/lib/breakdown/view.test.ts),
  [year parsing](../../apps/me/__tests__/lib/breakdown/story.test.ts), and
  [one per scene](../../apps/me/__tests__/components/breakdown/).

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
  The year is checked in the route's layout, outside its loading screen, so
  the answer is a 404 and not a 200 that turns into the not-found page.
- **AC-3** — GIVEN a signed-in man WHEN he opens `/breakdown` THEN he is sent
  to `/<default year>`. The redirect is worked out per request, never at
  build time. A visitor who is not signed in is sent to sign in first, as on
  any page but `/<year>`.
- **AC-4** — GIVEN a visitor who is not signed in WHEN he opens `/<year>`
  THEN the auth proxy lets him through and the page shows the title page for
  that year with a "Sign in" link, which signs him in and returns him to the
  same address. The page shows him nothing else and does not call the API:
  `me.breakdown` is only ever called with a session. Every other page still
  sends a signed-out visitor to sign in. GIVEN a session that cannot be
  checked, because the sign-in server's keys cannot be fetched, THEN the page
  shows the "temporarily unavailable" screen and not the invitation: he may
  well be signed in, and signing in again would not work.
- **AC-4a** — GIVEN a link to `/<year>` shared somewhere that previews links
  WHEN the preview is fetched THEN the page answers with a title naming the
  year, a description, and a 1200 by 630 card, as Open Graph and Twitter
  tags with whole addresses. The preview is identical for every session and
  contains no personal data: it is built from the year in the address alone,
  before any session is read. A year listed in
  `BREAKDOWN_CARD_YEARS` uses `public/breakdown-card-<year>.png`; any other
  year uses `public/breakdown-card.png`, which has no year on it. Both are
  drawn from [`apps/me/docs/breakdown-card.html`](../../apps/me/docs/breakdown-card.html).
- **AC-5** — GIVEN a year with posts WHEN the page is opened THEN a title
  page names the year and the man, and "Let's roll" starts the story. Its
  scenes come in this order: post count; the year as a ring of days; the
  months as a ridge, with his best month and weekday; a map of where he
  roamed (only when two or more of his AOs have coordinates); home AO; the
  men he posted with (only with three or more on record); his bestie (only when one
  man stands clear: at least two workouts together and more than anyone
  else); leading; trophies; this year against last; the closing card. Every
  other scene is always shown and has its own telling for a thin year: one
  post, one AO, no Qs, a first year.
- **AC-6** — GIVEN the story WHEN he taps or clicks the stage, swipes left,
  presses the right arrow key or the space bar, or presses the Next button
  THEN it moves on one scene; a tap on the left edge of the stage, a swipe
  right, the left arrow key or the Previous button goes back one; both stop
  at the first and last scene. A tap on a button, link or field inside a
  scene is left to the scene, and so is a swipe that starts on one. A key
  pressed with Alt, Control or Meta held does nothing, nor does a key that
  something else has already handled or that is pressed inside a dialog (the
  changelog, say). Escape, or the close button, leaves for his profile.
  A scene can hold the story: until it lets go, none of these moves on (going
  back still works) and the Next button is disabled. The bestie scene does so
  when it opens with a guess from three men, until he has guessed and the
  answer has been shown.
- **AC-7** — GIVEN the closing card WHEN it is shown THEN it offers Share,
  which opens the device's share sheet with the page's address or, where
  there is none, copies the address and says so, and a link back to his
  profile. No picture of the card is made or uploaded, and the address
  shared is this page's, which shows each man only his own year.
- **AC-8** — GIVEN a year that is not over WHEN the story is shown THEN it
  says so where it matters: days and months still to come are drawn as not
  yet lived, and counts read as "so far", on the closing card and in the
  text it shares too. A week or month that has begun but has no post yet is
  not counted against him while there are days of it to go. GIVEN a year that
  is over WHEN a scene looks ahead ("Rematch in", a Q with his name on it)
  THEN it names the year after, or this year when the story is of a year
  further back: never a year already gone.
- **AC-8a** — GIVEN a man who posted in the year before WHEN the story is
  loaded THEN the page also reads that year for the comparison scene: all of
  it when the year shown is over, and as it stood on the same day (February
  28 for a leap day, and the scene then names both days) when it is not, so
  the two are like for like. A man who posted last year, but not yet by that
  day of it, is compared against zero. If that second read fails the story
  is told without the comparison and the failure is logged; it is never an
  error page. A man in his first year, and a veteran whose last year could
  not be read, each get their own telling of that scene.
- **AC-8b** — GIVEN the trophies scene WHEN it is shown THEN every trophy is
  worked out in the page from the numbers the read returns, and none
  depends on weather, sunrise or who brought whom.
- **AC-9** — GIVEN a valid year with no posts WHEN the page is opened THEN it
  says there are no posts on record for that year, explains that the story is
  built from backblasts that list him as attending, links to the previous
  year only when he has posts in it, and links back to his profile. No story
  is shown.
- **AC-10** — GIVEN another man in the story with no F3 name WHEN he is
  shown THEN he appears as "A PAX". Other men appear only by F3 name, avatar,
  how many workouts were shared and the days they were shared on, as the
  read returns them.
- **AC-11** — GIVEN the API cannot be reached, times out or answers 5xx WHEN
  the page is opened THEN the shared "temporarily unavailable" screen is
  shown. The read's own "user not found" sends him to sign in again with
  `error=user_not_found`. Any other failure is thrown to the error boundary,
  a 404 for the route itself included (an API that does not have the read).
- **AC-12** — GIVEN a screen reader WHEN a scene is shown THEN what a canvas
  or animation draws is also said in text, the story's position is exposed
  as a progress bar, and a scene change is announced politely. The Previous
  and Next buttons are always there for a screen reader: on a screen with no
  room beside the stage they are out of sight, never removed. GIVEN a
  visitor who prefers reduced motion THEN every scene appears in its
  finished state at once, with no confetti, and a row that would have rolled
  by can be scrolled instead, by touch or by keyboard.

## 5. Roles & authorization (RBAC)

| Action                          | Roles allowed     | Org scope      | Enforced where                                |
| ------------------------------- | ----------------- | -------------- | --------------------------------------------- |
| See his year at `/<year>`       | any signed-in man | his own data   | `checkSession` in the page, the API           |
| See the invitation at `/<year>` | anyone            | none           | nothing to guard: it holds no data            |
| Open `/breakdown`               | any signed-in man | none (forward) | the auth proxy; it only forwards to `/<year>` |

The page holds no data of its own. Everything it shows a signed-in man comes
from `me.breakdown`, called with his own access token for the year shown and,
for the comparison, the year before. The API decides whose year it is.
`/<year>` is the one address behind sign-in that the auth proxy lets a
signed-out visitor reach; the page checks the session itself before it asks
the API for anything, so a mistake in the proxy cannot show a year to someone
who is not signed in.

## 6. Out of scope / non-goals

- A picture of the closing card, a preview that differs from man to man, or
  a public link to a man's year.
- Asking search engines to list the page: `robots.txt` still asks every
  crawler to stay off every path.
- Weather, sunrise, goals, lineage, and his standing among other men: the
  read does not return them. The start times it does return are not used
  yet.
- Map tiles or any outside map service: the map is drawn from the AOs'
  coordinates alone, and shows only AOs he posted at.
- Any change to `me.breakdown` itself.
- A link from other F3 Nation apps to this page.

## 7. Critical-path test cases

- A signed-in man opens `/2025`, sees the title page, and "Let's roll" shows
  his post count (AC-1, AC-5).
- `/2099`, `/2010` and `/nope` are not found, with no API call (AC-2).
- A signed-out visitor to `/2025` gets the title page and a "Sign in" link
  back to `/2025`, with no API call; a signed-out visitor to `/profile` is
  still sent to sign in (AC-4).
- The page's metadata names the year and points at that year's card, or the
  card with no year (AC-4a).
- `/breakdown` forwards a signed-in man to last year in June and this year in
  December (AC-3).
- The buttons, arrow keys, space bar, a tap and a swipe each move the story,
  and a scene can hold it (AC-6).
- A year still going is compared with last year through the same day, and a
  failed read of last year still tells the story (AC-8a).
- A year without posts shows the empty state, not the story (AC-9).
- An unreachable API shows the outage screen (AC-11).

## 8. Observability

- `me.breakdown.api_unavailable` (warn; error for a well-formed 500),
  `me.breakdown.user_not_found` (warn), `me.breakdown.load_failed` (error)
  and `me.breakdown.previous_year_failed` (when the year before could not be
  read for the comparison: warn for an outage, error for a well-formed 500
  or anything else), each with the session user id, API base URL and year.
- `me.breakdown.session_check_unavailable` (warn, with the year), when the
  session could not be checked and the outage screen was shown.
- In the browser, a scene's cleanup that throws and a display face that
  fails to load are reported to error tracking; neither stops the story.
- No new analytics events.
