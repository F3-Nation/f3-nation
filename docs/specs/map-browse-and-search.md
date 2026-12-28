# Map browse, search & location detail

> Human designer: Declan Nishiyama (@dnishiyama)

## 1. Summary

Anyone — no account required — can open the F3 map, see every active public
workout location as pins/clusters, search by place, region, AO, or workout
name, filter by day/time/type, and open a location's detail panel to find out
what, where, and when a workout happens (with directions and contact links).
This is the core discovery experience: a visitor should get from "I'm in
city X" to "this workout, this address, this time" in a few interactions.

## 2. Context & links

- App(s) affected: **map** (UI), **api** (`packages/api` map/event routers).
- Key code: `apps/map/src/app/page.tsx` (SSG + ISR),
  `apps/map/src/app/_components/map/` (Google map, search, panels, filters),
  `apps/map/src/app/_components/marker-clusters/`,
  `apps/map/src/app/_components/api-outage-banner.tsx` and
  `apps/map/src/orpc/client.ts` (API outage handling),
  `packages/api/src/router/map/location.ts`,
  `apps/map/src/app/api/orpc/[[...rest]]/route.ts` (allowlist proxy),
  `apps/map/src/app/api/revalidate/route.ts`.

## 3. User stories

- As a **visitor (no account)**, I want to see workouts near a place I search
  so that I can find my first F3 workout.
- As a **traveling PAX**, I want to filter by day and time so that I can find
  a workout that fits my schedule this week.
- As a **PAX sharing a workout**, I want a copyable link to a specific event
  so that the recipient lands on the right location.

## 4. Acceptance criteria (testable, non-contradictory)

### Load & render

- **AC-1** — GIVEN an anonymous visitor WHEN the map app loads THEN the map
  renders (`data-testid="map"`) with workout pins/clusters visible at the
  default view, with no sign-in prompt or auth redirect.
- **AC-2** — GIVEN the map is loaded at 768px wide and up THEN the search
  box's placeholder reads "City, zip, or AO name" and its accessible name
  carries the live workout count ("Search N free, peer-led workouts", falling
  back to "5000+" until loaded).
- **AC-3** — GIVEN a zoomed-out view with a cluster bubble showing a count
  WHEN the user clicks the cluster THEN the map zooms toward its contents and
  the cluster splits into smaller clusters or individual pins.

- **AC-26** — GIVEN no workout panel is open WHEN a visitor pans or
  changes zoom (even with the same center) THEN the URL reflects the latest
  center and zoom without a page navigation. Reloading the link restores
  that view. The first set of pins uses the linked zoom even when the
  browser remembers a different zoom.

- **AC-28** — GIVEN the browser's saved map position is damaged (a center
  coordinate or the zoom is missing or not a number) WHEN the map loads
  without a position in the URL THEN it ignores the saved position and opens
  at the default view.

- **AC-24** — GIVEN the map is zoomed out below zoom 12 (`DAY_LABEL_ZOOM`)
  THEN each unclustered location is a plain F3-red pin (its status color when
  a workout there has an upcoming change); from zoom 12 up each pin whose
  label fits without covering another shows its workout days once each in
  week order ("Tu Th Sa"), a day in its status color when it has one, and the
  location open in the panel is outlined and raised. The open location (or
  the hovered one if none is open) always shows its label, even when it
  covers a nearby pin. Other labels must leave room for placed labels and
  plain pins at distinct pixels. Pins sharing a pixel can show one label,
  preferring more workout days, then the lower location ID when none is
  selected. For example, a
  [short Friday label can fit beside a plain pin](images/map-nearby-pins.png)
  where the other location’s five-day label would cover Friday.
  Clustering runs through zoom 11, so locations come apart into their own
  pins at zoom 12, the same zoom their day labels appear.

- **AC-25** — GIVEN a desktop preview of a workout with a weekday, WHEN
  other workouts at that location on that weekday match the active filters,
  THEN the card keeps the selected workout and shows the additional count
  (for example, “+1 more workout on Friday”) and “Click to see all”. The
  count includes matching one-offs. Both hints stay hidden if the previewed
  workout is outside the filtered results or no other workout qualifies.
  Clicking still opens the full location details.

### Search

- **AC-4** — GIVEN the user types 3+ characters in the search box THEN a
  results popover (`data-testid="map-searchbox-popover-content-desktop"`)
  shows matches grouped by the toggleable kinds **F3 Workouts**, **F3
  Regions**, and **Places**; unchecking a kind removes its rows.
- **AC-5** — GIVEN search results WHEN the user selects an F3 workout result
  THEN the map pans/zooms to that location and it becomes the selected item
  (`data-testid="selected-item-desktop"` on desktop).
- **AC-6** — GIVEN search results WHEN the user selects a Places (geocoded)
  result THEN the map pans/zooms to that area and no location panel opens.
- **AC-7** — GIVEN search results are navigable by keyboard THEN ArrowUp/Down
  move focus and Enter activates the focused result.
- **AC-27** — GIVEN the desktop search box is focused WHEN the user types 3+
  characters THEN a spinner shows until the Places lookup for that text
  finishes, including when it finds nothing or fails. A lookup still
  unanswered after 10 seconds counts as failed. Repeating an earlier
  search shows the spinner again. Picking a result with Enter hides it.
- **AC-20** — GIVEN AO or workout (event) search results THEN each result
  uses that result's own AO logo; a missing or empty logo uses the pin's
  logo only when the AO names match. Otherwise, or when neither has a
  logo, the default F3 image is shown. Unlike nearby-list rows (AC-12), a
  workout with no AO name is not given the pin's AO name, so it doesn't
  borrow the pin's logo.

### Location detail

- **AC-8** — GIVEN a visible pin WHEN the user clicks it (768px wide and up)
  THEN the workout's details open in the left panel in place of the nearby
  list (`data-testid="panel"`), showing the AO and workout name, event
  type(s), schedule (day/time), address with a Google Maps directions link, an
  "Add to calendar" (.ics) control, and the region section; the "Nearby
  workouts" back link returns to the list. Below
  768px the details open in a dialog.
- **AC-8a** — GIVEN a monthly workout or one that skips weeks WHEN the map
  loads THEN only its next public, active date at an active, mapped venue
  appears, even beyond 30 days, with its cadence and any closure clearly
  marked. A closure without a venue uses the home venue. The selected venue
  keeps its pin, AO and region even if this is its only workout. Weekly
  schedules, including an unset pattern with no skipped weeks, still appear
  by weekday. A moved date appears only at its destination. For a non-weekly
  date, the venue owner and its ancestors must be active. An ordinary date at
  home shares and exports the repeating series. The panel and repeating
  download include public changes through 30 days out, including cancellations,
  moves and time changes, without adding pins. AO search previews the earliest
  date when the AO has only dated workouts. Moved or exceptional dates
  export one meeting; closed dates offer no calendar download.
- **AC-9** — GIVEN a location with multiple workouts WHEN its panel is open
  THEN all of that location's workouts are listed, one entry per workout with
  its days folded together ("Tuesday / Thursday · 5:15–6:00 AM"), the one on
  view is marked, and picking another shows it.
- **AC-10** — GIVEN an open location panel WHEN the user clicks "Copy Link to
  Event" THEN a URL containing `locationId` and `eventId` is copied, and
  opening that URL loads the map centered on that location.
- **AC-11** — GIVEN a location whose data is missing/removed WHEN its detail
  is requested THEN the panel shows a not-available message rather than an
  error page.

### Filters

- **AC-12** — GIVEN pins are visible WHEN the user opens the one Filters
  button and picks a day (a quick pick — "Today", "Tomorrow", "This weekend"
  for Saturday and Sunday — or days of the week) THEN only locations with at
  least one matching event remain on the map; when nothing matches, the
  nearby list shows a "No locations found matching your filters" message.
  The button shows how many filter groups (day, time, type) are active, and
  "Show N workouts" closes the filters. When filtering leaves only one AO at a
  shared location, its nearby-list row uses the remaining workouts' AO name.
  A missing name falls back to the AO name assigned to the pin. Every
  nearby-list row at a shared location, filtered or not, uses its own AO's
  logo; a missing or empty logo uses the pin's logo only when the AO names
  match. Otherwise, or when neither has a logo, the default F3 image is shown.
- **AC-13** — GIVEN the Morning time filter is active WHEN the user picks
  Evening THEN Morning deactivates (one time-of-day choice, "Any time"
  clears it), and Reset restores the unfiltered pin set.

### Geolocation

- **AC-14** — GIVEN the user grants location permission WHEN they press the
  "My Location" control THEN the map centers on their position at street-level
  zoom and a location marker (`data-testid="geolocation-marker"`) renders;
  denied permission leaves the map view unchanged and shows the control in a
  muted/disabled visual state rather than erroring.

### API outage

- **AC-15** — GIVEN the F3 Nation API is down or does not start answering in
  time WHEN the map loads or a query runs THEN the map stays mounted, data
  already on screen keeps showing, and a banner (`role="alert"`) says data may
  be missing and is being retried, instead of the error page.
- **AC-16** — GIVEN the outage banner is showing THEN the failed queries are
  retried on their own while the tab is visible, and "Try again" retries them
  at once; when they succeed the banner disappears and the data fills in
  without a page reload.
- **AC-17** — GIVEN the outage banner is showing WHEN the user dismisses it
  THEN it stays hidden while retrying continues, and the next outage shows it
  again.

### Event edits and cached map data

- **AC-18** — GIVEN someone creates, updates or deletes an event, including a
  one-off event with no weekday, WHEN the change is saved THEN the API instance
  that handled it clears its cached public map data and asks the Map app to
  revalidate, and it attempts a `map.created`, `map.updated` or `map.deleted`
  webhook carrying the event ID. Webhook destinations are optional; delivery
  failures are logged, with no retries or durable delivery. A rejected write
  clears no cache and notifies no one. Deleting an event deactivates it and
  its instances dated on or after the current UTC date in one transaction: if
  either write fails, neither is kept. Cache clearing, Map revalidation and
  webhook notifications start only after the transaction commits.

This does not synchronously refresh every API instance or open browser:
other instances serve cached data until it expires, and browsers refetch on
their own query schedule.

### Google Maps unavailable

- **AC-19** — GIVEN Google Maps rejects the API key (invalid key, disallowed
  referrer, billing or quota) WHEN the map loads THEN the map is replaced by a
  message (`role="alert"`) saying Google Maps isn't available, instead of the
  error page. Google disables its markers when it rejects a key, so the map is
  not kept on screen without them.

### Notes for one date

- **AC-20** — GIVEN a weekly change within 30 days or the next non-weekly
  date regardless of distance, whose
  description differs from the series' description WHEN its workout's panel is
  open THEN that description shows under the date's row in the upcoming-changes
  box, with URLs as links. When the parent series' panel is open, its Notes
  continue to show the series description.
- **AC-21** — GIVEN a series date whose description is blank or matches the
  series' description, ignoring surrounding whitespace and line-ending style,
  THEN no note shows under its row. (Generated dates carry a copy of the
  series description.)
- **AC-22** — GIVEN a one-off instance with a description WHEN its pin's
  panel or hover card is open THEN the description shows as its Notes, and the
  upcoming-changes box doesn't repeat it.

### Nearby list

- **AC-23** — GIVEN the nearby list THEN it shows one row per AO at a
  location: logo (AO, then region, then F3), name and type(s), address, an
  S M T W T F S strip with the meeting days filled, and the most common start
  time. Days at another time get one line under the strip ("Saturday starts at
  6:30 AM"; "Tue and Thu also 6:00 PM") and a dot; when no time repeats the
  time reads "Times vary" and the line lists each day's time. A workout with
  an upcoming change in the next 30 days colors its day in the pin's status
  color and adds a tag ("Closed Sat Nov 22", "Thu Nov 26: 7:00 AM",
  "Special: Fri Nov 27, 7:00 AM Convergence"); a fully closed row strikes
  its time. Non-weekly dates do not fill weekday slots. Their next date can
  appear beyond 30 days, with cadence and start time unless closed. A special
  event takes priority over a routine date.

## 5. Roles & authorization (RBAC)

Browsing is anonymous by design, and (as of #378) that includes the API
layer: the browse/search/detail endpoints listed below sit on
`publicReadProcedure` (`packages/api/src/shared.ts`), which resolves a
session if one happens to be present but never requires one. There is no
shared map credential anymore — `F3_MAP_API_KEY` was removed from both the
SSG client (`apps/map/src/orpc/client.server.ts`) and the browser-facing
proxy (`apps/map/src/app/api/orpc/[[...rest]]/route.ts`). A direct,
unauthenticated call to one of these endpoints is expected to succeed; that
used to require a credential meant for a different purpose (see #378 for
the history), which is exactly what this re-tiering removed.

The proxy's `PUBLIC_PATHS`/`SIGNED_IN_ONLY_PATHS` allowlists are
defense-in-depth (they stop the map's own proxy from being used to reach
endpoints the map doesn't call), not the authorization boundary — the API's
procedure tier is. `request.submit*` and the edit-mode reads it depends on
stay `protectedProcedure`/cookie-forwarded; see
`docs/specs/map-update-request-flow.md` §5 for that half.

Public read endpoints: `map.location.eventsAndLocations`, `getAOsInRegion`,
`locationIdToRegionNameLookup`, `locationWorkout`, `regionsWithLocation`,
`upcomingInstances`, `workoutCount`, `regionCount`, `map.submitFeedback`,
`event.all`, `event.byId`, `event.eventIdToRegionNameLookup`, `eventType.all`,
`location.all`, `org.all`, `org.byId`, plus `ping`.

| Action                                                     | Allowed                      | Explicitly denied |
| ---------------------------------------------------------- | ---------------------------- | ----------------- |
| Browse map, search, view location detail (via the map app) | Everyone, anonymous included | —                 |
| Call a public read procedure directly (no credential)      | Everyone, anonymous included | —                 |

All callers are subject to an in-memory per-IP rate limit (~500 req/min per
instance in production; requests without a forwarded client IP fall into a
shared "anonymous" bucket) — a per-instance limit, not a global cap.

## 6. Out of scope / non-goals

- Edit mode and update requests.
- Mobile-app-specific behavior beyond the responsive mobile web layout.

## 7. Critical-path test cases

1. Anonymous map load renders pins/clusters, no auth wall (AC-1).
2. Search for a known AO/workout → select → map navigates to it (AC-5).
3. Pin click opens the detail panel with name, address/directions, and
   schedule (AC-8).
4. Morning/Evening filter visibly changes the pin/nearby set; reset restores it
   (AC-12/13).
5. Copied event link reopens centered on that location (AC-10).
6. With the API stopped, the map still renders and shows the outage banner;
   restarting the API clears the banner and fills in the data (AC-15/16).

## 8. Observability

- Events/metrics emitted via `@acme/logger`:
  - **Warn**: one middleware warning can occur on map API calls if bearer
    token API-key lookup fails (`api.auth.api_key_not_found` in `packages/api`
    shared auth middleware).
- Browser exceptions captured in PostHog as `$exception` events, told apart by
  their `event` property:
  - `map.google_maps.auth_failure` — Google Maps rejected the API key on a
    visitor's page (AC-19); captured once per page load. Google's own scripts
    keep throwing after the map is removed, and PostHog's exception autocapture
    records those as separate, untagged `$exception` events.
  - `map.places_lookup.failed` — a Places lookup for the search box couldn't
    reach Google, got an error back or got an answer that isn't valid JSON, or
    the browser has no `AbortSignal.timeout`. The report never quotes Google's
    answer, which can hold an address. `map.places_lookup.timed_out` is the
    same for a lookup unanswered after 10 seconds (AC-27). Each page sends at
    most one per cause per minute, and none while it is hidden or offline.
    `places_lookup_suppressed` on each report counts the failures of its cause
    since the last one that the limit dropped or that PostHog didn't capture.
