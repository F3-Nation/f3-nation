# Backblast weather and Gloom Misery Index

> Human designer: Moneyball (@evanpetzoldt)

## 1. Summary

When a Q saves a backblast, the Slack app records the weather at the workout's
location and start time: temperature, a short description of conditions, and
precipitation. It adds a weather line to the backblast. When the "feels like"
temperature is below freezing, it also works out the **Gloom Misery Index
(GMI)**: the whole degrees °F that it felt below 32, plus the number of PAX. The GMI gets its own line. Both are
stored on the event instance so they can be reported on later. Weather is looked
up once per event, so later edits reuse the stored reading.

## 2. Context & links

- App affected: `apps/slackbot`
- Key code:
  - [`apps/slackbot/utilities/weather.py`](../../apps/slackbot/utilities/weather.py):
    the lookup, the GMI and the backblast lines
  - [`apps/slackbot/features/backblast.py`](../../apps/slackbot/features/backblast.py):
    `backblast_weather` and `handle_backblast_post`
  - [`apps/slackbot/features/config.py`](../../apps/slackbot/features/config.py):
    the Backblast & Preblast Settings modal
- Sources:
  - Primary: the [National Weather Service API](https://www.weather.gov/documentation/services-web-api),
    which needs no key and covers the US. It uses the nearest station's
    observation closest to the start time.
  - Fallback: [Open-Meteo](https://open-meteo.com/docs), which needs no key and
    works worldwide. It uses the hourly reading closest to the start time and
    covers roughly the last three months.
- Storage:
  - The reading goes in `event_instances.meta.weather`, and the GMI in
    `event_instances.meta.gloom_misery_index`.
  - The on/off setting is `backblast_weather_enabled` in `slack_spaces.settings`.
    An unset value counts as on.

### Stored reading

`meta.weather` is one of:

- `{"status": "captured", "source": "nws" | "open-meteo", "observed_at": <UTC ISO>, "temperature_f": <number>, "feels_like_f": <number>, ...}`.
  It may also hold `description`, `precipitation_last_hour_in`,
  `relative_humidity_pct`, `wind_speed_mph`, and, from NWS, `station_id`,
  `wind_chill_f` and `heat_index_f`. A field the source left empty is left out.
- `feels_like_f` is NWS's wind chill or heat index, falling back to the air
  temperature (NWS reports neither when they match it), or Open-Meteo's
  apparent temperature. A reading without one counts as feeling like its air
  temperature.
- `{"status": "unavailable"}`: both sources answered and neither had a
  reading. For Open-Meteo that includes rejecting the date as outside its
  range. It is never retried.

When a source fails without answering (a timeout, a server error, a rejected
request that isn't about the date, or an unexpected response), nothing is
stored, so the next save tries again. Rejections a source may keep giving,
such as a blocked or rate-limited client (4xx), are logged as warnings.

## 3. User stories

- As a Q, I want the weather added to my backblast automatically, so the PAX
  can see what conditions we pushed through.
- As a PAX, I want a Gloom Misery Index on the cold mornings, so we get
  bragging rights for showing up.
- As a region admin, I want to hide the weather lines from our backblasts
  without losing the recorded data.
- As a data analyst, I want temperature and conditions stored per event, so I
  can compare attendance with the weather.

## 4. Acceptance criteria

- **AC-1 — Capture on save:** GIVEN a scheduled event whose location has
  coordinates, whose start time has passed, and whose `meta` has no `weather`,
  WHEN its backblast is saved (posted, edited, or saved to send later), THEN
  `meta.weather` holds the reading nearest the start time.
- **AC-2 — NWS first:** GIVEN a US location with an NWS observation within 90
  minutes of the start time, WHEN weather is captured, THEN `source` is `nws`.
- **AC-3 — Open-Meteo fallback:** GIVEN a location outside NWS coverage, no NWS
  observation within 90 minutes, or a failed NWS request, WHEN weather is
  captured, THEN the reading comes from Open-Meteo (`source` is `open-meteo`).
- **AC-4 — Once only:** GIVEN an event whose `meta.weather` exists (captured or
  unavailable), WHEN the backblast is saved again, THEN no weather request is
  made and `meta.weather` is unchanged.
- **AC-5 — Before the start time:** GIVEN a backblast saved before the
  workout's start time, WHEN it is saved, THEN no `meta.weather` is stored, and
  the first save after the start time captures it.
- **AC-6 — Nothing to look up:** GIVEN an event with no start time (an
  unscheduled backblast) or a location without coordinates, WHEN the backblast
  is saved, THEN no weather request is made and no `meta.weather` is stored.
- **AC-7 — Weather line:** GIVEN a captured reading and the setting on, WHEN
  the backblast posts, THEN a line follows `COUNT`, such as
  `WEATHER: 🌨️ 28°F (feels like 19°F), Light Snow, 0.02" precip`. The emoji
  matches the description, temperatures are whole degrees °F, the feels-like
  temperature appears only when it rounds differently from the air
  temperature, and precipitation appears only when it is above zero. The line appears in the Slack post and in the
  plain-text `event_instances.backblast` copy. When the lines would push
  the post past Slack's 3,000-character section limit, the Slack post leaves
  them out; the reading is still stored and in the plain-text copy.
- **AC-8 — GMI:** GIVEN a captured feels-like temperature that rounds to below
  32°F, WHEN the backblast is saved, THEN `meta.gloom_misery_index` is
  `(32 − feels-like temperature) + PAX count`, and with the setting on, a
  `GMI: 🥶 <n> (feels like <d>° below freezing + <count> PAX)` line follows the
  weather line. At a feels-like of 32°F or above, neither is stored or shown,
  even when the air temperature is below freezing.
- **AC-9 — GMI follows the count:** GIVEN a stored reading below freezing, WHEN
  an edit changes the PAX count, THEN the GMI is recomputed from the stored
  feels-like temperature and the new count, without a new weather request.
- **AC-10 — Setting:** GIVEN a region that has never saved the setting, WHEN
  an admin opens Backblast & Preblast Settings, THEN "Add weather to
  backblasts?" shows Yes. Saving No hides the weather and GMI lines, but
  weather and GMI are still captured and stored.
- **AC-11 — Unavailable:** GIVEN both sources answer without a reading, WHEN
  the backblast is saved, THEN it posts without a weather line and
  `meta.weather.status` is `unavailable`.
- **AC-12 — Never blocks a post:** GIVEN slow or failing weather services,
  WHEN the backblast is saved, THEN it waits at most 8 seconds for weather,
  however the services respond, and then posts. At 8 seconds the lookup's
  connections are closed, so it stops too. Within that time no request
  starts and no response is read further after the budget, and NWS stops 3
  seconds early so the Open-Meteo fallback can run, unless a stalled NWS
  connection uses that time.
- **AC-13 — Retry after an outage:** GIVEN the location can't be read, the
  start time isn't a valid time, or a source fails without answering and no
  other source has a reading, WHEN the backblast is saved, THEN no
  `meta.weather` is stored and a later save tries again.
- **AC-14 — Reserved keys:** GIVEN a region custom field named `weather` or
  `gloom_misery_index`, WHEN the backblast is saved, THEN its value does not
  replace or create those `meta` keys, and WHEN the edit form opens, THEN the
  field is empty rather than showing the stored value.

## 5. Roles & authorization (RBAC)

The Slack app has no oRPC procedure tiers. Weather follows whoever may already
save the backblast or the region's settings.

| Action                           | Allowed                                                                               | Explicitly denied                                 |
| -------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Trigger a weather capture        | Anyone allowed to post or edit the backblast (as editing locks and roles allow today) | Anyone the backblast's existing edit rules reject |
| Change the "Add weather" setting | Users who can open Backblast & Preblast Settings                                      | Users without access to the region's settings     |
| Overwrite a stored reading       | Nobody: a stored reading is never replaced                                            | Everyone, including admins, through the Slack app |

## 6. Out of scope / non-goals

- Weather on preblasts (forecasts).
- Weather lines in downrange cross-posts and backblast emails: cross-posts
  leave out the weather and GMI values.
- Readings older than Open-Meteo's recent window; those events are stored as
  unavailable.

## 7. Critical-path test cases

- AC-1 with AC-7 and AC-8: a first post below freezing stores the reading and
  GMI and shows both lines.
- AC-4 with AC-9: an edit makes no request and recomputes the GMI.
- AC-10: the setting turned off stores the data but shows no lines.
- AC-3 and AC-11: the fallback, and the post when both sources fail.
- AC-12 and AC-13: a slow NWS still leaves time for Open-Meteo, and an outage
  stores nothing.
