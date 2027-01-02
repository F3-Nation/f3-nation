# Connecting a Slack workspace to a region

> Human designer: Moneyball (@evanpetzoldt)

## 1. Summary

Someone in a Slack workspace asks to connect it to their F3 region. An F3 admin
approves the request in the admin workspace, which connects the two and makes
the requester an admin of the region. If a connected region has no admin, the
next member to open the bot's settings becomes one, so a region is never left
with nobody who can manage it.

## 2. Context & links

- Apps affected: slackbot, api
- Key code: the request and approval handlers in
  [`connect.py`](../../apps/slackbot/features/connect.py), `build_config_form`
  in [`config.py`](../../apps/slackbot/features/config.py), and
  `saveRegionDetails` and `claimFirstAdmin` in
  [`region-details.ts`](../../packages/api/src/lib/region-details.ts)
- Why someone with no role may take one:
  [ADR 0012](../adr/0012-first-admin-of-a-region.md). Why every other grant needs
  an admin: [ADR 0008](../adr/0008-positions-grant-permissions.md)
- Editing a region's admins afterwards:
  [Region settings in Slack](slack-region-settings.md)

## 3. User stories

- As the person setting up my region's Slack, I become its admin once my request
  is approved.
- As an F3 admin, I'm told when an approval didn't go through, and why.
- As a member of a region whose last admin left, I can take over without asking
  someone outside the region.

## 4. Acceptance criteria (testable, non-contradictory)

- **AC-1** — GIVEN an approver who isn't an admin of the region or of an org
  above it WHEN they approve a request THEN they are told why it was refused, the
  requester gets no role and the workspace isn't connected.
- **AC-2** — GIVEN an approver who is WHEN they approve THEN the requester is an
  admin of the region and the workspace is connected. A requester who already was
  an admin counts as success, and other admins stay as they are.
- **AC-3** — GIVEN a requester who isn't an admin yet and whose F3 account isn't
  active WHEN the request is approved THEN the approver is told, and nothing is
  connected.
- **AC-4** — GIVEN an approval that failed for any reason WHEN it is approved
  again THEN it can succeed.
- **AC-5** — GIVEN a connected region with no admin of its own WHEN a member of
  that workspace opens settings THEN they become its admin and see the admin
  settings. Admins of an org above the region, and people with another role on it,
  don't count.
- **AC-6** — GIVEN two members who do that at the same moment THEN one becomes
  the admin and the other sees the settings for members, naming the admin.
- **AC-7** — Neither path gives any role but `admin`, or a role on any other org.
- **AC-8** — History names the approver, or the member who took the role, as the
  one who made the change.
- **AC-9** — GIVEN a region with no admin of its own WHEN a member who may not take
  the role opens settings THEN they get no role, still see the settings for
  members, and are told the region has no admin. If their F3 account isn't
  active, they are told to reactivate it.
- **AC-10** — In local development a request is approved automatically. The
  workspace is connected, and the requester becomes an admin if the region has
  none.

## 5. Roles & authorization (RBAC)

| Action                               | Allowed                                                                                      | Explicitly denied                                                                                                                                                                      |
| ------------------------------------ | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Approve a connection                 | Admins of the region or of an org above it.                                                  | Anyone else who can see the request in the admin channel.                                                                                                                              |
| Take the role on a region without it | A person with an active F3 account linked to a Slack account in a workspace connected to it. | Members of any other workspace, people with no linked Slack account, an API key acting as itself, a person signed in on their own, and a region outside the key's act-for-users scope. |

Both need `F3_API_ACT_FOR_USERS` on and a key with the act-for-users role.
Without either, both fail and no role is given.

## 6. Out of scope / non-goals

- Creating a region from Slack.
- Checking who may deny a request.

## 7. Critical-path test cases

- [API tests](../../packages/api/src/router/org-first-admin.test.ts) cover who
  may take the role, two people at once and history. Grants made by an approver
  are covered with [region settings](../../packages/api/src/router/org-region-details.test.ts).
- [Approval tests](../../apps/slackbot/tests/features/test_connect.py) and
  [settings tests](../../apps/slackbot/tests/features/test_config.py) drive the
  handlers with raw Slack payloads.

## 8. Observability

- `slackbot.region_connection.approval_refused` (warning) and
  `slackbot.region_settings.first_admin_refused` record the region id, the status
  and the API's error code. The second is a warning for an inactive account and an
  error otherwise, since the workspace's link or the bot's setup is then at fault.
- `api.org.claim_first_admin_failed` and `api.org.save_region_details_failed`
  (error) record the region id and the database error code.
- Any other failure reaches the bot's shared error log.
