# Calling the F3 API from the bot

How the Slack bot talks to the F3 API: where to find what the API offers, the
client the bot uses, and how to run the bot against a local API. The rules
for moving a feature onto the API are in [API_MIGRATION.md](API_MIGRATION.md).

## Where the contract lives

The API publishes its own OpenAPI spec, generated from the router's schemas
and descriptions, so its paths, parameters and field shapes match the code.
The spec's overview prose (such as its authentication section) is written by
hand; when it disagrees with a procedure, the router is right:

- **Spec:** `/docs/openapi.json` on any API host, for example
  `https://api.f3nation.com/docs/openapi.json`, or
  `$F3_API_BASE_URL/docs/openapi.json` for the API the bot is configured to
  use.
- **Interactive docs:** `/docs` on the same host.
- **Source:** the routers in [`packages/api/src/router/`](../../../packages/api/src/router/).
  Each procedure's input and output schemas, and its `description`, are what
  the spec is built from.

Read paths, parameters, envelope keys and field names there. This folder
doesn't copy them, because a copy goes stale the next time an endpoint
changes.

## The client

`get_f3_api_client()` in
[`infrastructure/api_client/client.py`](../infrastructure/api_client/client.py)
returns one shared client per process. Ordinary calls share a connection
pool. Home-region suggestions run in isolated processes so a stalled DNS
lookup or response read can be stopped without interrupting other requests.
The client sends the API key and the bot's client name on every request,
and reads its configuration from the environment:

- `F3_API_KEY`: the bot's API key. The client won't start without it, and
  the key's role decides which operations succeed.
- `F3_API_BASE_URL`: which API to call. Unset, it calls production.
- `F3_API_ACT_FOR_USERS`: `true` sends the acting user a caller passes as
  `acting_user_id` in the `acting-user-id` header. The API then checks that
  member's own permissions and records them in history. Any other value
  sends every call under the bot's own key. The API refuses the header from a
  key without the act-for-users role, so turn it on only after the key has
  it. Only endpoints that opt in accept an acting user; the API refuses the
  header elsewhere with `ACTING_USER_NOT_ALLOWED`. The acting user is always the F3 user linked to the Slack user Slack
  authenticated on the request, never an id typed or read from view
  metadata. Personal endpoints such as `/v1/me/profile`, which the profile form
  saves through, and `/v1/me/preferences/{key}` refuse the bot's key on its own: they work only with this on
  and the key's act-for-users grant on F3 Nation. Lookups such as
  `/v1/me/regions` accept the bot's key without an acting user.
  User Settings offers only regions marked `isHomeRegionEligible` because an
  inactive ancestor can disqualify an active region. Unlike a profile save, a suggestion
  request cannot show an error in the form. If the lookup fails or times out,
  the bot logs the failure and offers no new choices. The saved region stays visible.
  Members without a saved region can still submit other edits, including
  a sharing opt-out. A blank picker omits the region from the update so it
  cannot clear an assignment made while the form was open.

Strava connections are
[`POST /v1/strava/connection`](../../../packages/api/src/router/strava.ts) and
`GET /v1/strava/access-token/{userId}` in that same router. The bot calls them
with its own key and no acting user. The key needs `strava_credentials` on F3
Nation. The API holds `STRAVA_CLIENT_ID` and `STRAVA_CLIENT_SECRET` and does
the exchange and refresh. The bot keeps `STRAVA_CLIENT_ID` only to build the
authorize URL. Those two calls pass their own `timeout_seconds` so they
outlast the API's Strava request. A call that passes `timeout_seconds` waits
for the longer of that and `F3_API_TIMEOUT_SECONDS`; other ordinary calls wait
for `F3_API_TIMEOUT_SECONDS`. Home-region suggestions
[bound the whole request](../infrastructure/api_client/client.py)
and [limit how long the handler waits](../utilities/options.py) so the bot can
acknowledge Slack promptly.

The client raises the exceptions in
[`exceptions.py`](../infrastructure/api_client/exceptions.py) instead of
returning error responses. Catch `F3ApiNotFoundError` where a missing record
is an expected outcome. Other errors must reach the user, as
[the bot's reliability rules](../AGENTS.md#reliability-and-data) require,
never a log line followed by a success message.

### Lists

A list request without `pageIndex` or `pageSize` returns only the first page,
not every matching row. When the bot needs every row, use `fetch_all_pages`
in [`pagination.py`](../infrastructure/api_client/pagination.py), whose page
size must stay equal to the API's maximum.

### Writes under the bot's own key

A call without an acting user runs with the bot key's rights, which reach
every region. Before such a write changes a region's record, the bot checks
that the record is active and belongs to the workspace's region, and refuses
the write when the workspace has no region, as the achievement handlers in
[`features/achievements.py`](../features/achievements.py) do. The API still
validates the fields. When it refuses a save with a 400, those handlers show
the user the API's message if it gives one and reports no field issues, and a
general save error otherwise.

The PAXminer mapping form is the exception: its region picker lets an admin
move imported events to an AO in another region, so the bot doesn't compare
the AO with the workspace's region. See
[PAXminer mapping](../../../docs/specs/slack-paxminer-mapping.md).

Awarding an achievement sends the workspace's region as `orgId`, and the API
refuses an achievement that region can't use. The API knows only the bot's key,
so the bot checks that the person is a region admin and that the workspace still
belongs to the region. See
[Achievement awards](../../../docs/specs/achievement-awards.md) and
[Manual achievement access in Slack](../../../docs/specs/slack-manual-achievement-access.md).

Calendar Home uses `POST /v1/event-instance/id/{id}/closure` under the bot's
own key. The bot checks that the member is a region admin or Site Q. The API
checks editor access on the stored host and rejects an inactive workout or a
host or region mismatch. Send the closure state and optional reason, not the
schedule or a copy of metadata: unrelated edits must survive the save.

The scheduled home-region job calls `POST /v1/user/home-region/backfill` with
no acting user. The bot's key needs `entities.manage` on F3 Nation. See
[Home-region backfill](../../../docs/specs/home-region-backfill.md).

The bot finds or creates F3 users with `POST /v1/user/find-or-create` and its
`/bulk` form, with no acting user, even when a member submits `/fng`: the person
being created isn't the caller. The key needs `entities.manage` on F3 Nation.
The API never changes a user who already exists. Outside production the bot
sends a staging sink address, because the API stores whatever email it is given.
See [Finding or creating users by email](../../../docs/specs/user-find-or-create.md).

The FNG reminder and home-region nudge jobs call `/v1/reminder/…` with no acting
user. The bot's key needs `entities.manage` on F3 Nation. See
[Reminder preferences and deliveries](../../../docs/specs/reminders.md).

"Already Posted" on a backblast reminder and "Remove from List" on the Missing
Backblasts list call `POST /v1/event-instance/id/{id}/backblast-dismissal`, also
with no acting user. The bot's key needs `entities.manage` on F3 Nation. Neither
requires the workout to be active. Before "Remove from List" saves, the bot
checks again that the person is a region admin or Site Q and that the workout is
in the workspace's region. "Already Posted" sends the id from its button
unchecked, since only the person reminded gets that button. See
[Missing-backblast dismissals](../../../docs/specs/missing-backblast-dismissals.md).

### Event instance dates, event types and event tag

`POST /v1/event-instance` refuses a `startDate` or `endDate` that isn't a real
`YYYY-MM-DD` date with a 400. `endDate` is optional and can be null, but an
empty string is refused. An event type id that doesn't exist is also refused
with a 400, whether it is sent in `eventTypeIds` or, without that field, as the
legacy `eventTypeId`. A retired event type is accepted. An `eventTypeId` of 0
counts as not sent. When both fields are sent, `eventTypeIds` is used and an
`eventTypeId` that doesn't exist is ignored, but a negative, fractional or
out-of-range one still refuses the request.

An `eventTagId` that doesn't exist, or that no tag can have (0 included), is
refused with a 400. A tag the instance doesn't already have must also be active
and either nation-wide or specific to the org being saved or its parent, or it is
refused with a 400. Null clears the tag, and leaving the field out keeps it.

### Recurring workout end dates

The [series client](../infrastructure/api_client/series_repository.py) reads
the recurrence pattern and interval from the single-workout lookup. A weekday
alone does not tell the bot whether the workout runs every week.

For Add and Edit Series, the bot sends `requireRegionMatch` so the API
checks the active AOs against the workspace region under lock.

The bot omits an unchanged end date when editing a series. To set or clear
one, it also sends the original value, including when the date was blank.
The API checks that value while holding the event row lock. If the dates
differ, reopen the series to review the current date instead of retrying
the stale edit. See [workout end dates](../../../docs/specs/admin-workout-end-dates.md).

### Region settings

Edit Region saves through `PATCH /v1/org/region/{id}` as the submitting member,
in one call for the details and the admin list. The endpoint refuses the bot's
key acting as itself. `admins.managedUserIds` lists the region's admins with a
Slack account in the workspace, read when the form is submitted, plus the
members chosen. The API leaves every other admin alone. See
[Region settings in Slack](../../../docs/specs/slack-region-settings.md).

### Region admins

Approving a workspace's connection makes the requester an admin through the same
endpoint, as the approver, with only the requester in `admins.managedUserIds`.
Opening settings in a region with no admin calls
`POST /v1/org/region/{id}/first-admin` as that member, who needs no role. It
succeeds if that member already is an admin, and returns `CONFLICT` when someone
else is or when another change held the region too long. See
[Connecting a Slack workspace to a region](../../../docs/specs/slack-region-connection.md).

### AOs

Edit AO leaves out the AO's website, phone and social links, which its form
doesn't show, and `POST /v1/org` keeps them. An empty string or null clears
them.

### Backblasts

The bot saves backblasts through `saveBackblast`. For scheduled events, it
requests `captureWeather` before saving and before any Slack post. Both calls
are in [`features/backblast.py`](../features/backblast.py). What each stores is in
[Saving a backblast](../../../docs/specs/backblast-save.md) and
[Backblast weather](../../../docs/specs/slackbot-backblast-weather.md).

- For an existing event, the bot omits `orgId` and `eventTypeId` so the save
  keeps the current AO and all event types. It sends the host it read at
  submission as `expectedOrgId`. After checking editor access to the current
  host, the API returns 409 if the host changed. Slack sends `formMetaKeys`
  to preserve the stored
  date, location and unlisted form fields. A listed form field omitted from
  `meta` is cleared. An empty list makes no form metadata edits. The API retains the
  weather reading and recalculates the Gloom Misery Index independently.
- Weather is best effort: any failed capture call posts the backblast without
  a weather line.
- A save that fails is either refused or of unknown outcome. A 4xx is a
  refusal: nothing was stored, so a new post is taken down and the Q is given
  the API's reason. No answer or a 5xx may have committed, so the post stays
  and the Q is told to check the event before trying again.

## Running against a local API

`pnpm local:setup` creates `apps/slackbot/.env` from
[`.env.example`](../.env.example), which points `F3_API_BASE_URL` at the local
API and sets `F3_API_KEY` to the key the local seed data creates for the bot.
Start the API alongside the bot from the repository root:

```bash
pnpm dev --include-py
```

Check that the API the bot is configured for answers by requesting
`/v1/ping` on the `F3_API_BASE_URL` in `apps/slackbot/.env`; it needs no key.
On the default ports:

```bash
curl http://localhost:3001/v1/ping
```

**Slotted checkouts.** In a second checkout or worktree set up with
`pnpm local:setup --slot N`, every port moves up by 100 × N, and setup
rewrites `F3_API_BASE_URL` in the bot's `.env` to that slot's API port. The
bot then calls its own checkout's API and database rather than the main
checkout's. See
[running several checkouts at once](../../../docs/LOCAL_DEV_DOCKER.md#running-several-checkouts-at-once-git-worktrees).

`local:setup` replaces `apps/slackbot/.env` each time it runs and keeps the
previous file as `.env.bak.<timestamp>`, so copy your Slack credentials back
from the backup afterwards. The Slack app setup itself is in the
[bot's README](../README.md).

## Planned Co-Q edits

An HC through `attendance.createPlanned` does not grant leadership. It sends
`keepExisting: true`, so a member who is already Q or Co-Q keeps that role, and
the response's `attendanceType` is the stored one. To set
`co_q`, the caller must already be a planned Q or Co-Q on that event or
have editor access to its org. A delegated leader can act only within the
key's scope. Only an editor can turn another member's Q into a Co-Q.

Preblast saves send explicit Co-Q additions and removals through
`attendance.adjustCoQs`, relative to the Co-Q baseline stored in the modal's
private metadata; a submission without a baseline uses
`attendance.assignQAndCoQs`. `adjustCoQs` checks editor access on the event's
org and applies the changes transactionally without replacing unrelated
attendance or the primary Q. `assignQAndCoQs` replaces the whole Q and Co-Q
roster, for callers that intend that. Both operations lock the event row before
attendance to serialize roster edits and coordinate with cascading deletion.
They return `CONFLICT` if the locked event is missing or no longer belongs to
the originally authorized org, without partial attendance changes. Behavior
and verification are specified in
[preblast editing](../../../docs/specs/slack-preblast-editing.md).

## Preblast messages and Un-HC

After posting, the bot sends the event instance ID, channel ID and six-decimal
Slack timestamp to `POST /v1/slack/preblast`. The API checks editor access on
the locked event and returns the previous timestamp and channel. Only that
previous message is a candidate for retirement. Ordinary event edits omit
`preblastTs` so an old form cannot move the posted message reference.

For Un-HC, `attendance.removePlanned` receives `expectedType: "pax"` in the
DELETE body. If no row matched, the bot checks attendance again before
announcing a removal: a member promoted to Q or Co-Q keeps their record.
