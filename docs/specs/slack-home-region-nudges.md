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

Once a member's "No, don't ask again" is saved, every later check skips them; a
nudge the job is already sending can still arrive. The bot keeps that choice in
`user_reminder_state`, not in the member's profile. "No, keep current" records
nothing, so the member can be nudged again the next month.

## Acceptance checks

- Region activity and AO activity under an eligible region can produce a nudge
  when the existing attendance thresholds are met.
- Activity at any organization above the region level cannot produce a
  destination, even if the organization's parent happens to be a region.
- A destination omitted by the API cannot be offered.
- The API request includes the active-ancestor filter and follows pagination.
- A member who opted out receives no nudge while another qualifying member still
  does. Opting out changes nothing in the member's profile.
