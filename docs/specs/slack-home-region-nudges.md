# Slack home-region nudge destinations

The monthly home-region nudge offers a member a region based on their recent
actual attendance. Activity at a region counts toward that region; activity
at an AO is attributed to its parent. Only API-eligible regions can be suggested
as destinations.
Activity at any organization above the region level is excluded because it
cannot identify a home region.

Attendance totals retain activity attributed to an ineligible region, including
an inactive current home. Destination filtering does not reweight the share of
attendance at an eligible region.

The bot obtains destinations from the org API with `orgTypes=region`,
`statuses=active` and `activeAncestorsOnly=true`, paging through every result.
The API owns destination eligibility: an inactive region or a region with an
inactive ancestor is not a destination. An API lookup failure stops the job
before messages are sent rather than falling back to unvalidated destinations.
Eligibility can change after the nudge is sent; the send-time filter does not
guarantee that a later switch will be accepted.

Current-home display names are loaded first through `GET /v1/me/regions`,
using a bot key that meets the [API's key authentication rules](../../packages/api/src/shared.ts).
The unpaginated response includes active and inactive regions regardless of ancestor
status. A rejected credential stops the job before the public destination lookup
or any message delivery. A region having a display name does not make it an
eligible destination.

Right before each message, the bot reads the member's `home_region_nudge`
[preference](reminders.md) from the API. "No, don't ask again" turns it off
through the API as the member who tapped. A member whose preference can't be read
may have opted out, so the job skips them, goes on, and fails at the end so that
the run is recorded as incomplete. Inactive members aren't nudged: the API refuses
calls made as them, so they couldn't turn it off.

## Acceptance checks

- Region activity and AO activity under an eligible region can produce a nudge
  when the existing attendance thresholds are met.
- Activity at any organization above the region level cannot produce a
  destination, even if the organization's parent happens to be a region.
- A destination omitted by the API cannot be offered.
- The API request includes the active-ancestor filter and follows pagination.
- A member who opted out isn't nudged, even if they did so after the job started.
- An inactive member isn't nudged.
- A member whose preference can't be read isn't nudged, the others still are, and
  the run is reported as incomplete.
- If the opt-out can't be saved, the member sees an error and the message keeps
  its buttons.
- If the member who taps either button can't be identified, they see an error and
  nothing is saved.
